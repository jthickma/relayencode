import { randomUUID } from 'node:crypto'
import { createReadStream, openSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import type { FastifyBaseLogger } from 'fastify'
import type { Capabilities, Job, JobStatus, MediaInfo, Settings, Source } from '../shared/media.js'
import { settingsProblem, sourceProblem } from '../shared/media.js'
import { config } from './config.js'
import { db, mediaDir, transaction } from './db.js'
import { ApiError, conflict, missing } from './errors.js'
import { assertOutput, encodingArgs, probe, processMedia } from './ffmpeg.js'

type SourceRow = Omit<Source, 'info'> & { info: string; owner: string }
type JobRow = {
  id: string; owner: string; source_id: string | null; source_name: string; output_name: string;
  settings: string; status: JobStatus; progress: number | null; eta: number | null;
  error: string | null; output_bytes: number; created: number; expires: number | null
}
const activeStates = ['queued', 'running', 'cancelling'] as const
const sourceFile = (id: string) => join(mediaDir, `${id}.source`)
const outputFile = (id: string) => join(mediaDir, `${id}.output`)
const partFile = (id: string) => join(mediaDir, `${id}.part`)
const remove = (file: string) => rmSync(file, { force: true })
const asSource = (row: SourceRow): Source => ({
  id: row.id, name: row.name, bytes: row.bytes, info: JSON.parse(row.info), created: row.created, expires: row.expires,
})

function readSource(owner: string, id: string) {
  return db.prepare('SELECT * FROM sources WHERE owner=? AND id=?').get(owner, id) as SourceRow | undefined
}

function readJob(owner: string, id: string) {
  const job = db.prepare('SELECT * FROM jobs WHERE owner=? AND id=?').get(owner, id) as JobRow | undefined
  if (!job) throw missing()
  return job
}

const asJob = (row: JobRow & { source_expires?: number }): Job => ({
  id: row.id, sourceName: row.source_name, outputName: row.output_name, status: row.status,
  progress: row.progress, eta: row.eta, error: row.error, bytes: row.output_bytes,
  created: row.created, expires: row.expires,
  canRetry: (row.status === 'failed' || row.status === 'cancelled') && (row.source_expires ?? 0) > Date.now(),
})

const quota = () => new ApiError(413, 'STORAGE_LIMIT', 'There is not enough available storage for this file.')
const tooLarge = () => new ApiError(413, 'UPLOAD_LIMIT', 'This file exceeds the maximum upload size.')
function cleanName(name: string) {
  const normalized = name.normalize('NFC').split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return Array.from(normalized || 'media').slice(0, 180).join('')
}

export class Library {
  private uploads = new Map<string, { owner: string; bytes: number }>()
  private runs = new Map<string, { owner: string; bytes: number; abort: AbortController; done: Promise<void> }>()
  private downloads = new Map<string, number>()
  private timer: NodeJS.Timeout
  private stopping = false

  constructor(private capabilities: Capabilities, private log: FastifyBaseLogger) {
    db.prepare(`
      UPDATE jobs SET status='failed', error='Encoding was interrupted by a restart. Retry to start again.',
      finished=?, expires=?, eta=NULL WHERE status IN ('running','cancelling')
    `).run(Date.now(), Date.now() + config.retention)
    this.removeOrphans()
    this.cleanup()
    this.timer = setInterval(() => {
      try {
        this.cleanup()
      } catch (error) {
        this.log.error({ err: error }, 'Media cleanup failed')
      }
    }, 60_000).unref()
    this.pump()
  }

  private removeOrphans() {
    const sourceNames = (db.prepare('SELECT id FROM sources').all() as { id: string }[]).map(row => `${row.id}.source`)
    const outputNames = (db.prepare("SELECT id FROM jobs WHERE status='completed'").all() as { id: string }[]).map(row => `${row.id}.output`)
    const keep = new Set([...sourceNames, ...outputNames])
    for (const file of readdirSync(mediaDir)) {
      if (!keep.has(file) && /^[a-f0-9-]{36}\.(source|part|output)$/.test(file)) remove(join(mediaDir, file))
    }
  }

  private persisted(owner?: string) {
    const where = owner ? ' WHERE owner=?' : ''
    const query = `SELECT (SELECT COALESCE(SUM(bytes),0) FROM sources${where}) +
      (SELECT COALESCE(SUM(output_bytes),0) FROM jobs${where}) AS used`
    return (db.prepare(query).get(...(owner ? [owner, owner] : [])) as { used: number }).used
  }

  private available(owner: string) {
    let personal = config.accountBytes - this.persisted(owner)
    let total = config.totalBytes - this.persisted()
    for (const item of [...this.uploads.values(), ...this.runs.values()]) {
      total -= item.bytes
      if (item.owner === owner) personal -= item.bytes
    }
    return Math.min(personal, total)
  }

  async upload(owner: string, name: string, payload: Readable, signal: AbortSignal, length?: number) {
    if (length !== undefined && length > config.maxUpload) throw tooLarge()
    if (this.uploads.size >= 8 || [...this.uploads.values()].filter(item => item.owner === owner).length >= 2) {
      throw new ApiError(429, 'UPLOAD_BUSY', 'Too many uploads are in progress. Try again shortly.')
    }
    const id = randomUUID()
    const reservation = { owner, bytes: length ?? 0 }
    if (reservation.bytes > this.available(owner)) throw quota()
    this.uploads.set(id, reservation)
    let stored = false
    try {
      const handle = await open(partFile(id), 'wx', 0o600)
      let bytes = 0
      try {
        for await (const chunk of payload.iterator({ destroyOnReturn: false })) {
          signal.throwIfAborted()
          const data = chunk as Buffer
          bytes += data.length
          if (bytes > config.maxUpload) throw tooLarge()
          if (bytes > reservation.bytes) {
            if (bytes - reservation.bytes > this.available(owner)) throw quota()
            reservation.bytes = bytes
          }
          await handle.writeFile(data)
        }
      } finally {
        await handle.close()
      }
      signal.throwIfAborted()
      if (!bytes) throw new ApiError(400, 'EMPTY_UPLOAD', 'Choose a nonempty media file.')
      const info = await probe(partFile(id), signal)
      const created = Date.now()
      const row = { id, owner, name: cleanName(name), bytes, info: JSON.stringify(info), created, expires: created + config.retention }
      renameSync(partFile(id), sourceFile(id))
      db.prepare('INSERT INTO sources VALUES (?,?,?,?,?,?,?)').run(id, owner, row.name, bytes, row.info, created, row.expires)
      stored = true
      return asSource(row)
    } finally {
      this.uploads.delete(id)
      remove(partFile(id))
      if (!stored) remove(sourceFile(id))
    }
  }

  sources(owner: string) {
    return (db.prepare(`
      SELECT * FROM sources s WHERE owner=? AND expires>?
      AND NOT EXISTS (SELECT 1 FROM jobs WHERE source_id=s.id)
      ORDER BY created DESC LIMIT 100
    `).all(owner, Date.now()) as SourceRow[]).map(asSource)
  }

  private sourceBusy(id: string) {
    return db.prepare("SELECT 1 FROM jobs WHERE source_id=? AND status IN ('queued','running','cancelling') LIMIT 1").get(id)
  }

  deleteSource(owner: string, id: string) {
    if (!readSource(owner, id)) throw missing()
    if (this.sourceBusy(id)) throw conflict('This source is in use by an active job.')
    this.eraseSource(id)
  }

  private eraseSource(id: string) {
    remove(sourceFile(id))
    db.prepare('DELETE FROM sources WHERE id=?').run(id)
  }

  list(owner: string, offset: number, limit: number) {
    const rows = db.prepare(`
      SELECT j.*, s.expires AS source_expires FROM jobs j LEFT JOIN sources s ON j.source_id=s.id
      WHERE j.owner=? AND (j.expires IS NULL OR j.expires>?) ORDER BY j.created DESC, j.id DESC LIMIT ? OFFSET ?
    `).all(owner, Date.now(), limit + 1, offset) as (JobRow & { source_expires?: number })[]
    const active = !!db.prepare("SELECT 1 FROM jobs WHERE owner=? AND status IN ('queued','running','cancelling') LIMIT 1").get(owner)
    return { jobs: rows.slice(0, limit).map(asJob), more: rows.length > limit, active }
  }

  enqueue(owner: string, ids: string[], settings: Settings) {
    const problem = settingsProblem(settings, this.capabilities.encoders)
    if (problem) throw new ApiError(422, 'INVALID_SETTINGS', problem)
    const jobs = transaction(() => {
      this.checkQueue(owner, ids.length)
      return ids.map(id => {
        const source = readSource(owner, id)
        if (!source || source.expires <= Date.now()) throw missing()
        const problem = sourceProblem(settings, JSON.parse(source.info))
        if (problem) throw new ApiError(422, 'INCOMPATIBLE_SOURCE', `${source.name}: ${problem}`)
        const job = randomUUID()
        const stem = source.name.replace(/\.[^.]+$/, '') || 'media'
        db.prepare(`
          INSERT INTO jobs (id,owner,source_id,source_name,output_name,settings,status,created)
          VALUES (?,?,?,?,?,?,'queued',?)
        `).run(job, owner, id, source.name, `${stem}.${settings.format}`, JSON.stringify(settings), Date.now())
        return asJob(readJob(owner, job))
      })
    })
    this.pump()
    return jobs
  }

  private checkQueue(owner: string, added: number) {
    const count = db.prepare(`
      SELECT COUNT(*) AS total, COUNT(CASE WHEN owner=? THEN 1 END) AS personal
      FROM jobs WHERE status IN ('queued','running','cancelling')
    `).get(owner) as { total: number; personal: number }
    if (count.total + added > 500 || count.personal + added > Math.max(50, config.maxBatch)) {
      throw new ApiError(429, 'QUEUE_FULL', 'Wait for active jobs to finish before adding more.')
    }
  }

  cancel(owner: string, id: string) {
    const job = readJob(owner, id)
    if (job.status === 'queued') this.finish(id, 'cancelled')
    else if (job.status === 'running') {
      db.prepare("UPDATE jobs SET status='cancelling' WHERE id=?").run(id)
      this.runs.get(id)?.abort.abort(new Error('Cancelled by the user.'))
    } else if (job.status !== 'cancelling') throw conflict('This job is no longer active.')
    return asJob(readJob(owner, id))
  }

  retry(owner: string, id: string) {
    const job = readJob(owner, id)
    if (!['failed', 'cancelled'].includes(job.status)) throw conflict('Only failed or cancelled jobs can be retried.')
    const source = job.source_id && readSource(owner, job.source_id)
    if (!source || source.expires <= Date.now()) throw conflict('The upload has expired. Upload the original file again.')
    const problem = settingsProblem(JSON.parse(job.settings), this.capabilities.encoders)
    if (problem) throw conflict(problem)
    this.checkQueue(owner, 1)
    db.prepare(`
      UPDATE jobs SET status='queued', progress=NULL, eta=NULL, error=NULL, finished=NULL, expires=NULL, created=?
      WHERE id=?
    `).run(Date.now(), id)
    this.pump()
    return asJob(readJob(owner, id))
  }

  deleteJob(owner: string, id: string) {
    const job = readJob(owner, id)
    if (activeStates.some(state => state === job.status)) throw conflict('Cancel this job before deleting it.')
    if (this.downloads.has(id)) throw conflict('Wait for the current download to finish before deleting this file.')
    this.eraseJob(id)
  }

  private eraseJob(id: string) {
    remove(outputFile(id))
    db.prepare('DELETE FROM jobs WHERE id=?').run(id)
  }

  getDownload(owner: string, id: string) {
    const job = readJob(owner, id)
    if (job.status !== 'completed' || job.expires === null || job.expires <= Date.now()) throw missing()
    return { name: job.output_name, bytes: job.output_bytes, settings: JSON.parse(job.settings) as Settings }
  }

  openDownload(id: string, start: number, end: number) {
    let fd: number
    try { fd = openSync(outputFile(id), 'r') } catch { throw missing() }
    this.downloads.set(id, (this.downloads.get(id) ?? 0) + 1)
    const stream = createReadStream(outputFile(id), { fd, start, end })
    stream.once('close', () => {
      const remaining = (this.downloads.get(id) ?? 1) - 1
      if (remaining) this.downloads.set(id, remaining)
      else this.downloads.delete(id)
    })
    return stream
  }

  private cleanup() {
    const now = Date.now()
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(now)
    const expiredJobs = db.prepare('SELECT id FROM jobs WHERE expires<=?').all(now) as { id: string }[]
    for (const { id } of expiredJobs) if (!this.downloads.has(id)) this.eraseJob(id)
    const expiredSources = db.prepare('SELECT id FROM sources WHERE expires<=?').all(now) as { id: string }[]
    for (const { id } of expiredSources) if (!this.sourceBusy(id)) this.eraseSource(id)
  }

  private finish(id: string, status: JobStatus, error: string | null = null, bytes = 0) {
    const now = Date.now()
    db.prepare(`
      UPDATE jobs SET status=?,error=?,output_bytes=?,finished=?,expires=?,eta=NULL,
      progress=CASE WHEN ?='completed' THEN 1 ELSE progress END WHERE id=?
    `).run(status, error, bytes, now, now + config.retention, status, id)
  }

  private pump() {
    while (!this.stopping && this.runs.size < config.concurrency) {
      const job = db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created,rowid LIMIT 1").get() as JobRow | undefined
      if (!job) break
      const source = job.source_id && readSource(job.owner, job.source_id)
      if (!source) {
        this.finish(job.id, 'failed', 'The source file is unavailable.')
        continue
      }
      const limit = Math.min(config.maxOutput, this.available(job.owner))
      if (limit < 65536) {
        if (this.runs.size) break
        this.finish(job.id, 'failed', 'There is not enough available storage for an output.')
        continue
      }
      db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(job.id)
      const abort = new AbortController()
      const done = this.encode(job, source, limit, abort.signal)
        .catch(error => this.log.error({ err: error, jobId: job.id }, 'Could not finalize job'))
        .finally(() => {
          this.runs.delete(job.id)
          this.pump()
        })
      this.runs.set(job.id, { owner: job.owner, bytes: limit, abort, done })
    }
  }

  private async encode(job: JobRow, source: SourceRow, limit: number, signal: AbortSignal) {
    const id = job.id
    try {
      const settings = JSON.parse(job.settings) as Settings
      const info = JSON.parse(source.info) as MediaInfo
      const issue = settingsProblem(settings, this.capabilities.encoders)
      if (issue) throw new Error(issue)
      const duration = (settings.end ?? info.duration ?? 0) - (settings.start ?? 0)
      const since = Date.now()
      let lastUpdate = 0
      const args = encodingArgs(sourceFile(source.id), partFile(id), settings, info, limit)
      await processMedia('ffmpeg', args, {
        timeout: config.wallTimeout, signal,
        progress: line => {
          if (!line.startsWith('out_time_us=') || duration <= 0) return
          const fraction = Number(line.slice('out_time_us='.length)) / 1_000_000 / duration
          const now = Date.now()
          if (!Number.isFinite(fraction) || now - lastUpdate < 450) return
          lastUpdate = now
          const progress = Math.min(.99, Math.max(0, fraction))
          const eta = progress > .005 && now - since >= 1000 ? Math.round((now - since) / 1000 * (1 - progress) / progress) : null
          db.prepare('UPDATE jobs SET progress=MAX(COALESCE(progress,0),?),eta=? WHERE id=?').run(progress, eta, id)
        },
      })
      const bytes = await assertOutput(partFile(id), limit)
      signal.throwIfAborted()
      renameSync(partFile(id), outputFile(id))
      this.finish(id, 'completed', null, bytes)
    } catch (error) {
      remove(outputFile(id))
      const status = readJob(job.owner, id).status
      if (status === 'cancelling') this.finish(id, 'cancelled')
      else {
        const message = (error instanceof Error ? error.message : 'Encoding failed.')
          .replaceAll(sourceFile(source.id), 'input').replaceAll(partFile(id), 'output').slice(0, 2000)
        this.log.warn({ jobId: id, diagnostic: message }, 'Encoding failed')
        this.finish(id, 'failed', this.stopping ? 'Encoding was interrupted by shutdown. Retry to start again.' : message)
      }
    } finally {
      remove(partFile(id))
    }
  }

  async close() {
    this.stopping = true
    clearInterval(this.timer)
    for (const run of this.runs.values()) run.abort.abort(new Error('Application shutting down.'))
    await Promise.allSettled([...this.runs.values()].map(run => run.done))
  }
}

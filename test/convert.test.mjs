import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { defaults, presets } from '../dist/server/shared/media.js'

function ffmpeg(...args) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args])
}
function inspect(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]))
}
async function availablePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}
async function until(fn, timeout = 15_000) {
  const deadline = Date.now() + timeout
  do {
    const value = await fn()
    if (value) return value
    await delay(90)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for Relay Encode.')
}

test('accounts, media conversion, security boundaries, and job recovery', { timeout: 90_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'relay-encode-test-'))
  const data = join(scratch, 'data')
  const port = await availablePort()
  const external = process.env.RELAY_TEST_URL
  const base = external ?? `http://127.0.0.1:${port}`
  let child
  let logs = ''
  async function start() {
    if (!external) {
      child = spawn(process.execPath, ['dist/server/server/main.js'], {
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: base, DATA_DIR: data,
          MAX_UPLOAD_MIB: '2', ACCOUNT_STORAGE_MIB: '4', TOTAL_STORAGE_MIB: '12', MAX_OUTPUT_MIB: '2',
          FFMPEG_THREADS: '2', ENABLE_NVENC: '0', LOG_LEVEL: 'warn' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', data => { logs = (logs + data).slice(-5000) })
      }
    }
    await until(async () => {
      if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(logs)
      return fetch(`${base}/ready`).then(res => res.ok).catch(() => false)
    })
  }
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      await once(child, 'exit')
    }
  }
  t.after(async () => { await stop(); await rm(scratch, { recursive: true, force: true }) })
  await start()

  async function request(path, { method = 'GET', cookie, json, body, headers = {} } = {}) {
    return fetch(`${base}/api${path}`, {
      method,
      headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
    })
  }
  const suffix = Date.now().toString(36)
  const password = 'correct-horse-staple'
  async function register(username) {
    const res = await request('/auth/register', { method: 'POST', json: { username, password } })
    assert.equal(res.status, 201, await res.clone().text())
    const header = res.headers.get('set-cookie')
    assert.match(header, /HttpOnly/i)
    assert.match(header, /SameSite=Strict/i)
    return header.split(';')[0]
  }
  const alice = await register(`alice-${suffix}`)
  const bob = await register(`bob-${suffix}`)
  const video = join(scratch, 'sample.mp4')
  const audio = join(scratch, 'audio.wav')
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '2', '-threads', '2', '-c:v', 'libx264', '-c:a', 'aac', video)
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000', '-t', '2', audio)
  const videoBytes = await readFile(video)
  const audioBytes = await readFile(audio)
  async function upload(name, body, cookie = alice) {
    return request('/sources', { method: 'POST', cookie, body,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Name': encodeURIComponent(name) } })
  }
  async function source(name, file, cookie) {
    const res = await upload(name, file, cookie)
    assert.equal(res.status, 201, await res.clone().text())
    return (await res.json()).source
  }
  async function enqueue(ids, settings, cookie = alice) {
    return request('/jobs', { method: 'POST', cookie, json: { ids, settings } })
  }
  async function jobs(cookie = alice) {
    return (await (await request('/jobs', { cookie })).json()).jobs
  }
  async function result(id) {
    return until(async () => (await jobs()).find(job => job.id === id && ['failed', 'completed', 'cancelled'].includes(job.status)))
  }

  await t.test('rejects unauthenticated, cross-origin, and unreadable requests', async () => {
    assert.equal((await request('/jobs')).status, 401)
    assert.equal((await request('/auth/logout', { method: 'POST', cookie: alice, headers: { Origin: 'http://example.invalid' } })).status, 403)
    assert.equal((await upload('not-a-video.mp4', Buffer.from('not a media file'))).status, 422)
    assert.equal((await upload('playlist.m3u8', Buffer.from('#EXTM3U\nhttps://example.invalid/video.ts\n'))).status, 422)
    if (!external) {
      assert.equal((await upload('oversized.wav', Buffer.alloc(2 * 1024 ** 2 + 1))).status, 413)
      assert.deepEqual((await readdir(join(data, 'media'))).filter(name => name.endsWith('.part')), [])
    }
  })

  const source1 = await source('sample.mp4', videoBytes)
  const source2 = await source('trail ü.mov', videoBytes)
  const source3 = await source('voice.wav', audioBytes)

  await t.test('checks tracked media and ownership before inserting any jobs', async () => {
    assert.equal(source1.info.video[0].width, 640)
    assert.equal(source3.info.audio[0].sampleRate, 48000)
    assert.equal((await enqueue([source1.id, source3.id], defaults)).status, 422)
    assert.equal((await enqueue([source1.id], defaults, bob)).status, 404)
    assert.equal((await request(`/sources/${source1.id}`, { method: 'DELETE', cookie: bob })).status, 404)
    assert.deepEqual(await jobs(), [])
    assert.deepEqual((await (await request('/sources', { cookie: bob })).json()).sources, [])
  })

  await t.test('encodes a batch, trims and resizes, serves ranges, and isolates downloads', async () => {
    const res = await enqueue([source1.id, source2.id], { ...defaults, start: 0.25, end: 1.25, height: 360, fps: '30' })
    assert.equal(res.status, 201, await res.clone().text())
    const batch = (await res.json()).jobs
    assert.equal(batch.length, 2)
    for (const { id } of batch) {
      const complete = await result(id)
      assert.equal(complete.status, 'completed', complete.error)
      assert.equal(complete.progress, 1)
      const path = `/jobs/${id}/download`
      assert.equal((await request(path, { cookie: bob })).status, 404)
      assert.equal((await request(`/jobs/${id}/cancel`, { method: 'POST', cookie: bob })).status, 404)
      assert.equal((await request(`/jobs/${id}`, { method: 'DELETE', cookie: bob })).status, 404)
      const head = await request(path, { cookie: alice, method: 'HEAD' })
      assert.equal(Number(head.headers.get('content-length')), complete.bytes)
      const range = await request(path, { cookie: alice, headers: { Range: 'bytes=0-15' } })
      assert.equal(range.status, 206)
      assert.equal((await range.arrayBuffer()).byteLength, 16)
      const invalidRange = await request(path, { cookie: alice, headers: { Range: 'bytes=999999999-' } })
      assert.equal(invalidRange.status, 416)
      const file = await request(path, { cookie: alice })
      assert.equal(file.headers.get('content-type'), 'video/mp4')
      assert.match(file.headers.get('content-disposition'), /filename\*=UTF-8''/)
      const target = join(scratch, 'converted.mp4')
      await writeFile(target, Buffer.from(await file.arrayBuffer()))
      const media = inspect(target)
      assert.equal(media.streams[0].codec_name, 'h264')
      assert.equal(media.streams[0].width, 640)
      assert.equal(media.streams[0].avg_frame_rate, '30/1')
      assert.equal(media.streams[1].codec_name, 'aac')
      assert.ok(Math.abs(Number(media.format.duration) - 1) < 0.1)
    }
  })

  await t.test('encodes audio and copies compatible streams', async () => {
    const samples = [
      [source3, presets[3].settings, 'flac'],
      [source1, presets[2].settings, 'mp3'],
      [source1, { ...defaults, video: 'copy', audio: 'copy' }, 'h264'],
    ]
    for (const [input, settings, codec] of samples) {
      const response = await enqueue([input.id], settings)
      assert.equal(response.status, 201, await response.clone().text())
      const [{ id }] = (await response.json()).jobs
      const job = await result(id)
      assert.equal(job.status, 'completed', job.error)
      const file = await request(`/jobs/${id}/download`, { cookie: alice })
      const target = join(scratch, `converted.${settings.format}`)
      await writeFile(target, Buffer.from(await file.arrayBuffer()))
      assert.equal(inspect(target).streams[0].codec_name, codec)
    }
  })

  await t.test('expires files, cleans interrupted work, and resumes queued jobs on startup', { skip: !!external }, async () => {
    const completed = (await jobs()).filter(job => job.status === 'completed')
    const interrupted = completed[0]
    const queued = completed[1]
    const expired = completed[2]
    await stop()
    const database = new DatabaseSync(join(data, 'relay.sqlite'))
    database.prepare("UPDATE jobs SET status='running',output_bytes=0,expires=NULL WHERE id=?").run(interrupted.id)
    database.prepare("UPDATE jobs SET status='queued',output_bytes=0,expires=NULL WHERE id=?").run(queued.id)
    database.prepare('UPDATE jobs SET expires=? WHERE id=?').run(Date.now() - 5, expired.id)
    database.close()
    await writeFile(join(data, 'media', `${interrupted.id}.part`), 'unfinished')
    await start()
    assert.equal((await result(interrupted.id)).status, 'failed')
    const queuedResult = await result(queued.id)
    assert.equal(queuedResult.status, 'completed', queuedResult.error)
    assert.equal((await request(`/jobs/${expired.id}/download`, { cookie: alice })).status, 404)
    assert.ok(!(await readdir(join(data, 'media'))).includes(`${interrupted.id}.part`))
    const retry = await request(`/jobs/${interrupted.id}/retry`, { method: 'POST', cookie: alice })
    assert.equal(retry.status, 200, await retry.clone().text())
    const retried = await result(interrupted.id)
    assert.equal(retried.status, 'completed', retried.error)
  })

  await t.test('revokes signed-out sessions', async () => {
    assert.equal((await request('/auth/logout', { method: 'POST', cookie: bob })).status, 204)
    assert.equal((await request('/jobs', { cookie: bob })).status, 401)
  })
})

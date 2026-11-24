import { AudioLines, CircleCheck, Download, Film, RotateCcw, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import type { Job, JobStatus } from '../shared/media.js'
import { api, post } from './api.js'
import { bytes, date, duration, errorText } from './display.js'

const states: Record<JobStatus, string> = {
  queued: 'Queued', running: 'Encoding', cancelling: 'Cancelling…',
  completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
}

export type Page = { jobs: Job[]; active: boolean; more: boolean }

export function JobsTable({ title, jobs, refreshing, more, offset, pageSize, onPage, onRefresh }: {
  title: string; jobs: Job[]; refreshing: boolean; more?: boolean; offset?: number; pageSize?: number
  onPage?: (offset: number) => void; onRefresh: () => void
}) {
  const [pending, setPending] = useState<string[]>([])
  const [problem, setProblem] = useState<string | null>(null)

  async function mutate(id: string, action: 'cancel' | 'retry' | 'delete') {
    if (action === 'delete' && !window.confirm('Delete this job and its processed file?')) return
    setPending(items => [...items, id])
    setProblem(null)
    try {
      const path = `/jobs/${id}`
      await (action === 'delete' ? api(path, { method: 'DELETE' }) : api(`${path}/${action}`, post()))
      onRefresh()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setPending(items => items.filter(item => item !== id))
    }
  }

  return <section className="panel jobs" aria-labelledby="jobs-title">
    <h2 id="jobs-title">{title}</h2>
    {problem && <p className="notice error-text" role="alert">{problem}</p>}
    {!jobs.length
      ? <p className="empty-jobs muted">{refreshing ? 'Loading jobs…' : 'Jobs will appear here once you queue a conversion.'}</p>
      : <table className="job-table">
        <thead><tr><th scope="col">File</th><th scope="col">Output</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
        <tbody>{jobs.map(job => {
          const running = job.status === 'running'
          const terminal = ['completed', 'failed', 'cancelled'].includes(job.status)
          const disabled = pending.includes(job.id)
          const SourceIcon = /\.(mp3|wav|flac|m4a|opus|aac)$/i.test(job.sourceName) ? AudioLines : Film
          return <tr key={job.id}>
            <td><div className="job-filename"><SourceIcon aria-hidden="true" /><strong title={job.sourceName}>{job.sourceName}</strong></div></td>
            <td><span className="job-output" title={job.outputName}>{job.outputName}</span>
              {job.bytes > 0 && <small className="muted">{bytes(job.bytes)}</small>}
            </td>
            <td><div className={`status ${job.status}`}>
              {job.status === 'completed' && <CircleCheck aria-hidden="true" />}
              <span>{states[job.status]}{running && job.progress !== null ? ` · ${Math.floor(job.progress * 100)}%` : ''}</span>
            </div>
              {running && <progress value={job.progress ?? undefined} max={1} aria-label={`Encoding progress for ${job.sourceName}`} />}
              {running && job.eta !== null && <small className="muted">{duration(job.eta)} remaining</small>}
              {job.status === 'completed' && job.expires && <small className="muted">Expires {date(job.expires)}</small>}
              {job.error && <details className="diagnostic"><summary>Details</summary><pre>{job.error}</pre></details>}
            </td>
            <td><div className="job-actions">
              {job.status === 'completed' && <a className="button small" href={`/api/jobs/${job.id}/download`} download><Download />Download</a>}
              {!terminal && <button className="button small" disabled={disabled || job.status === 'cancelling'} onClick={() => void mutate(job.id, 'cancel')}><X />Cancel</button>}
              {job.canRetry && <button className="button small" disabled={disabled} onClick={() => void mutate(job.id, 'retry')}><RotateCcw />Retry</button>}
              {terminal && <button className="icon-button delete" disabled={disabled} aria-label={`Delete ${job.outputName}`} onClick={() => void mutate(job.id, 'delete')}><Trash2 /></button>}
            </div></td>
          </tr>
        })}</tbody>
      </table>}
    {onPage && pageSize !== undefined && offset !== undefined && (offset > 0 || more) && <div className="pagination">
      <button className="button small" disabled={!offset} onClick={() => onPage(Math.max(0, offset - pageSize))}>Previous</button>
      <span>Page {offset / pageSize + 1}</span>
      <button className="button small" disabled={!more} onClick={() => onPage(offset + pageSize)}>Next</button>
    </div>}
  </section>
}

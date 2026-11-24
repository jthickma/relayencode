import { AudioLines, Film, Upload, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Source } from '../shared/media.js'
import { bytes, mediaDetails } from './display.js'

export type SourceItem = {
  key: string; name: string; source?: Source; progress?: number; error?: string; selected: boolean
}

export function SourcesPanel({ items, maxUpload, problems, onFiles, onSelect, onRemove }: {
  items: SourceItem[]; maxUpload: number; problems: Map<string, string>
  onFiles: (files: File[]) => void; onSelect: (key: string, selected: boolean) => void
  onRemove: (key: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  return <section className="panel sources" aria-labelledby="sources-title">
    <h2 id="sources-title">Source files</h2>
    <div className="dropbox" data-dragging={dragging || undefined}
      onDragOver={event => { event.preventDefault(); setDragging(true) }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      }}
      onDrop={event => {
        event.preventDefault()
        setDragging(false)
        onFiles(Array.from(event.dataTransfer.files))
      }}>
      <Upload className="upload-icon" aria-hidden="true" />
      <strong>Drop video or audio files</strong>
      <span className="muted">or</span>
      <input ref={input} type="file" multiple aria-label="Choose source files" hidden onChange={event => {
        onFiles(Array.from(event.target.files ?? []))
        event.target.value = ''
      }} />
      <button className="button upload-button" onClick={() => input.current?.click()}>Browse files</button>
      {!items.length && <small className="muted">Up to {bytes(maxUpload)} per file</small>}
    </div>
    {!!items.length && <ul className="file-list" aria-label="Source files">
      {items.map(item => {
        const Icon = item.source?.info.audio.length && !item.source.info.video.length ? AudioLines : Film
        const problem = problems.get(item.key) ?? item.error
        return <li className="file-row" key={item.key}>
          <Icon className="file-icon" aria-hidden="true" />
          <div className="file-text">
            <strong title={item.name}>{item.name}</strong>
            {item.source && <small>{mediaDetails(item.source)}</small>}
            {item.progress !== undefined && <div className="upload-progress">
              <small>{item.progress >= 1 ? 'Reading media…' : `Uploading · ${Math.round(item.progress * 100)}%`}</small>
              <progress value={item.progress >= 1 ? undefined : item.progress} max={1} aria-label={`Upload progress for ${item.name}`} />
            </div>}
            {problem && <small className="error-text" role="status">{problem}</small>}
          </div>
          {item.source && <input type="checkbox" className="include-file" aria-label={`Include ${item.name}`}
            checked={item.selected} onChange={event => onSelect(item.key, event.target.checked)} />}
          <button type="button" className="icon-button remove" aria-label={`Remove ${item.name}`} onClick={() => onRemove(item.key)}><X /></button>
        </li>
      })}
    </ul>}
  </section>
}

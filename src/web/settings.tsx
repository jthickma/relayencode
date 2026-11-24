import { AudioLines, ChevronRight, List, Video } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  audioBitrates, audioEncoders, channelsFor, formats, frameRates, heights, isNvenc, lossyAudio,
  maxQuality, presets, sampleRatesFor, speeds, videoEncoders,
  type AudioEncoder, type Capabilities, type Choice, type Format, type Settings, type VideoEncoder,
} from '../shared/media.js'

const videoFormats: Format[] = ['mp4', 'mkv', 'webm']
const audioFormats: Format[] = ['mp3', 'm4a', 'opus', 'flac', 'wav']
const formatTitle = (format: Format) => format === 'm4a' ? 'M4A' : format === 'mkv' ? 'MKV' : format === 'webm' ? 'WebM' : format.toUpperCase()
const supported = (encoder: string, capabilities: Capabilities) =>
  ['none', 'copy'].includes(encoder) || capabilities.encoders.includes(encoder)

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

function NumericField({ label, value, change, min, max, step = 1 }: {
  label: string; value: number | null; change: (value: number | null) => void
  min: number; max?: number; step?: number
}) {
  return <Field label={label}>
    <input type="number" min={min} max={max} step={step} value={value ?? ''} placeholder="—"
      onChange={event => change(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null)} />
  </Field>
}

type Props = {
  settings: Settings; capabilities: Capabilities; count: number; trackCount: number
  busy: boolean; problem: string | null; onChange: (settings: Settings) => void; onQueue: () => void
}
export function SettingsPanel({ settings: s, capabilities, count, trackCount, busy, problem, onChange, onQueue }: Props) {
  const video = s.video !== null
  const profile: Choice = formats[s.format]
  const videoEncode = s.video && s.video !== 'copy'
  const audioEncode = s.audio !== 'none' && s.audio !== 'copy'
  const allowTrim = s.video !== 'copy' && s.audio !== 'copy'
  const set = (changes: Partial<Settings>) => onChange({ ...s, ...changes })
  const preset = presets.find(p => Object.keys(s).every(key => s[key as keyof Settings] === p.settings[key as keyof Settings]))

  function changeVideo(value: VideoEncoder) {
    set({
      video: value,
      quality: Math.min(s.quality, maxQuality(value)),
      ...(value === 'copy' ? { height: null, fps: null, start: null, end: null } : {}),
    })
  }

  function changeAudio(value: AudioEncoder) {
    set({
      audio: value,
      sampleRate: sampleRatesFor(value).includes(s.sampleRate ?? 0) ? s.sampleRate : null,
      channels: channelsFor(value).includes(s.channels ?? 0) ? s.channels : null,
      ...(value === 'copy' ? { start: null, end: null, sampleRate: null, channels: null } : {}),
      ...(value === 'none' ? { track: null, sampleRate: null, channels: null } : {}),
    })
  }

  function changeFormat(format: Format) {
    const next: Choice = formats[format]
    const video = s.video && next.video.includes(s.video) ? s.video : next.video.find(value => supported(value, capabilities)) ?? null
    const audio = next.audio.includes(s.audio) ? s.audio : next.audio.find(value => supported(value, capabilities)) ?? next.audio[0]
    set({
      format, video, audio, quality: Math.min(s.quality, maxQuality(video)),
      sampleRate: sampleRatesFor(audio).includes(s.sampleRate ?? 0) ? s.sampleRate : null,
      channels: channelsFor(audio).includes(s.channels ?? 0) ? s.channels : null,
    })
  }

  return <section className="panel settings" aria-labelledby="output-title">
    <h2 id="output-title">Output settings</h2>
    <div className="segmented" role="group" aria-label="Output type">
      <button type="button" aria-pressed={video} onClick={() => !video && onChange(presets[0].settings)}><Video />Video</button>
      <button type="button" aria-pressed={!video} onClick={() => video && onChange(presets[2].settings)}><AudioLines />Audio</button>
    </div>
    <div className="fields">
      <Field label="Preset">
        <select value={preset?.id ?? 'custom'} onChange={event => {
          const selection = presets.find(p => p.id === event.target.value)
          if (selection) onChange(selection.settings)
        }}>
          <option value="custom" disabled>Custom</option>
          {presets.filter(p => (p.settings.video !== null) === video).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <Field label="Container">
        <select value={s.format} onChange={event => changeFormat(event.target.value as Format)}>
          {(video ? videoFormats : audioFormats).map(format => <option key={format} value={format}>{formatTitle(format)}</option>)}
        </select>
      </Field>
      {video
        ? <Field label="Encoder">
          <select value={s.video ?? ''} onChange={event => changeVideo(event.target.value as VideoEncoder)}>
            {profile.video.map(value => <option key={value} value={value} disabled={!supported(value, capabilities)}>
              {videoEncoders[value]}{supported(value, capabilities) ? '' : ' · Unavailable'}
            </option>)}
          </select>
        </Field>
        : <Field label="Encoder">
          <select value={s.audio} onChange={event => changeAudio(event.target.value as AudioEncoder)}>
            {profile.audio.map(value => <option key={value} value={value} disabled={!supported(value, capabilities)}>{audioEncoders[value]}</option>)}
          </select>
        </Field>}
    </div>

    <details className="advanced">
      <summary><ChevronRight />Advanced settings</summary>
      <div className="fields advanced-fields">
        {videoEncode && <>
          <Field label="Rate control">
            <select value={s.rate} onChange={event => set({ rate: event.target.value as Settings['rate'] })}>
              <option value="quality">Constant quality</option><option value="bitrate">Target bitrate</option>
            </select>
          </Field>
          {s.rate === 'quality'
            ? <><NumericField label={isNvenc(s.video) ? 'Quality (CQ)' : 'Quality (CRF)'} min={0} max={maxQuality(s.video)} value={s.quality} change={quality => set({ quality: quality ?? 23 })} />
              <p className="field-hint">Lower values generally retain more detail and produce larger files.</p></>
            : <NumericField label="Video bitrate (kbps)" min={50} max={200_000} value={s.videoKbps} change={videoKbps => set({ videoKbps: videoKbps ?? 4000 })} />}
          <Field label="Encoder speed">
            <select value={s.speed} onChange={event => set({ speed: event.target.value as Settings['speed'] })}>
              {speeds.map(speed => <option key={speed} value={speed}>{speed[0].toUpperCase() + speed.slice(1)}</option>)}
            </select>
          </Field>
          <Field label="Resolution">
            <select value={s.height ?? ''} onChange={event => set({ height: (Number(event.target.value) || null) as Settings['height'] })}>
              <option value="">Source resolution</option>
              {heights.map(height => <option value={height} key={height}>Up to {height}p</option>)}
            </select>
          </Field>
          <Field label="Frame rate">
            <select value={s.fps ?? ''} onChange={event => set({ fps: (event.target.value || null) as Settings['fps'] })}>
              <option value="">Source frame rate</option>
              {frameRates.map(fps => <option key={fps} value={fps}>{fps} fps</option>)}
            </select>
          </Field>
        </>}
        {allowTrim && <>
          <NumericField label="Start time (s)" value={s.start} min={0} max={604800} step={0.001} change={start => set({ start })} />
          <NumericField label="End time (s)" value={s.end} min={0.001} max={604800} step={0.001} change={end => set({ end })} />
        </>}
        {video && <Field label="Audio encoder">
          <select value={s.audio} onChange={event => changeAudio(event.target.value as AudioEncoder)}>
            {profile.audio.map(value => <option key={value} value={value} disabled={!supported(value, capabilities)}>{audioEncoders[value]}</option>)}
          </select>
        </Field>}
        {s.audio !== 'none' && <Field label="Audio track">
          <select value={s.track ?? ''} onChange={event => set({ track: Number(event.target.value) || null })}>
            <option value="">Default track</option>
            {Array.from({ length: Math.max(trackCount, s.track ?? 1) }, (_, index) => <option key={index} value={index + 1}>Track {index + 1}</option>)}
          </select>
        </Field>}
        {audioEncode && <>
          <Field label="Sample rate">
            <select value={s.sampleRate ?? ''} onChange={event => set({ sampleRate: (Number(event.target.value) || null) as Settings['sampleRate'] })}>
              <option value="">Automatic</option>
              {sampleRatesFor(s.audio).map(rate => <option key={rate} value={rate}>{rate / 1000} kHz</option>)}
            </select>
          </Field>
          <Field label="Channels">
            <select value={s.channels ?? ''} onChange={event => set({ channels: (Number(event.target.value) || null) as Settings['channels'] })}>
              <option value="">Automatic</option>
              {channelsFor(s.audio).map(channel => <option key={channel} value={channel}>{channel === 1 ? 'Mono' : channel === 2 ? 'Stereo' : '5.1 surround'}</option>)}
            </select>
          </Field>
          {lossyAudio(s.audio) && <Field label="Audio bitrate">
            <select value={s.audioKbps} onChange={event => set({ audioKbps: Number(event.target.value) as Settings['audioKbps'] })}>
              {audioBitrates.map(rate => <option key={rate} value={rate}>{rate} kbps</option>)}
            </select>
          </Field>}
        </>}
        {video && Object.values(capabilities.nvenc).some(reason => reason !== null) && <div className="field-hint">
          {Object.entries(capabilities.nvenc).filter(([, reason]) => reason !== null).map(([encoder, reason]) => (
            <p key={encoder}>{videoEncoders[encoder as VideoEncoder]}: {reason}</p>
          ))}
        </div>}
      </div>
    </details>
    <div className="settings-footer">
      <p>{count} {count === 1 ? 'file' : 'files'} <span aria-hidden="true">→</span> {formatTitle(s.format)}{s.video ? ` (${videoEncoders[s.video].replace(/ \((CPU|NVIDIA)\)/, '')})` : ''}{preset ? ` · ${preset.name}` : ''}</p>
      <button type="button" className="button primary" disabled={!count || !!problem || busy} onClick={onQueue}>
        <List />{busy ? 'Queueing…' : `Queue ${count || ''} ${count === 1 ? 'job' : 'jobs'}`.replace('  ', ' ')}
      </button>
    </div>
    {problem && <p className="error-text" role="status">{problem}</p>}
  </section>
}

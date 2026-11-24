import type { Source } from '../shared/media.js'

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.'

export function bytes(value: number) {
  if (value < 1024) return `${value} B`
  const power = Math.min(Math.floor(Math.log2(value) / 10), 4)
  return `${Number((value / 1024 ** power).toFixed(1))} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][power]}`
}

export function duration(seconds: number) {
  const whole = Math.floor(Math.max(seconds, 0))
  const pairs = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
  return pairs.map(value => String(value).padStart(2, '0')).join(':')
}

export function mediaDetails(source: Source) {
  const { info } = source
  const video = info.video[0]
  const audio = info.audio[0]
  const format = info.format.split(',')[0]
  return [
    ({ mov: 'QuickTime / MP4', matroska: 'Matroska / WebM' } as Record<string, string>)[format] ?? format.toUpperCase(),
    video?.width && video.height ? `${video.width} × ${video.height}` : null,
    video?.fps ? `${Number(video.fps.toFixed(3))} fps` : null,
    !video && audio?.sampleRate ? `${audio.sampleRate / 1000} kHz` : null,
    !video && audio?.channels ? `${audio.channels} ch` : null,
    info.duration ? duration(info.duration) : null,
    (video ?? audio)?.codec.toUpperCase(),
    bytes(source.bytes),
  ].filter(Boolean).join(' · ')
}

export const date = (timestamp: number) => new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
}).format(timestamp)

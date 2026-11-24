import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import type { Capabilities, MediaInfo, Settings, Stream, VideoEncoder } from '../shared/media.js'
import { formats, isNvenc, selectAudio } from '../shared/media.js'
import { config } from './config.js'
import { ApiError } from './errors.js'

const demuxers = 'mov,matroska,webm,mpegts,avi,mp3,aac,flac,wav,ogg,aiff,asf,mpeg,flv,ac3,eac3,ape,amr,au,w64'
const inputLimits = [
  '-protocol_whitelist', 'file', '-format_whitelist', demuxers,
  '-max_streams', '32', '-probesize', '16000000', '-analyzeduration', '10000000',
]

export async function processMedia(
  command: 'ffmpeg' | 'ffprobe',
  args: string[],
  opts: { timeout: number; signal?: AbortSignal; progress?: (line: string) => void },
) {
  if (opts.signal?.aborted) throw opts.signal.reason
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AV_LOG_FORCE_NOCOLOR: '1' } })
  let stdout = ''
  let stderr = ''
  let pending = ''
  let failure: unknown
  let killTimer: NodeJS.Timeout | undefined
  const stop = (reason: unknown) => {
    if (failure) return
    failure = reason
    child.kill('SIGTERM')
    killTimer = setTimeout(() => child.kill('SIGKILL'), 2500).unref()
  }
  const abort = () => stop(opts.signal?.reason)
  const timeout = setTimeout(() => stop(new Error('The media process exceeded its time limit.')), opts.timeout).unref()
  opts.signal?.addEventListener('abort', abort, { once: true })
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (!opts.progress) {
      stdout += chunk
      if (stdout.length > 1_000_000) stop(new Error('Media metadata exceeded its size limit.'))
      return
    }
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()?.slice(-4096) ?? ''
    for (const line of lines) opts.progress(line)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-12_000) })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (failure) throw failure
    if (code !== 0) throw new Error(stderr.trim() || `${command} exited with code ${code}`)
    return stdout
  } finally {
    clearTimeout(timeout)
    clearTimeout(killTimer)
    opts.signal?.removeEventListener('abort', abort)
  }
}

type ProbeStream = {
  index: number; codec_type: string; codec_name?: string; width?: number; height?: number
  avg_frame_rate?: string; channels?: number; sample_rate?: string
  disposition?: { default?: number; attached_pic?: number }; tags?: { language?: string }
}
const positive = (input: unknown) => Number.isFinite(Number(input)) && Number(input) > 0 ? Number(input) : undefined
function streamInfo(stream: ProbeStream): Stream {
  const [num, den] = stream.avg_frame_rate?.split('/').map(Number) ?? []
  return {
    index: stream.index, codec: stream.codec_name ?? 'unknown',
    default: stream.disposition?.default === 1, language: stream.tags?.language?.slice(0, 24),
    width: positive(stream.width), height: positive(stream.height),
    fps: positive(num / den), channels: positive(stream.channels), sampleRate: positive(stream.sample_rate),
  }
}

export async function probe(file: string, signal?: AbortSignal): Promise<MediaInfo> {
  try {
    const json = await processMedia('ffprobe', [
      '-v', 'error', ...inputLimits,
      '-show_entries', 'format=format_name,duration:stream=index,codec_name,codec_type,width,height,avg_frame_rate,channels,sample_rate:stream_disposition=default,attached_pic:stream_tags=language',
      '-of', 'json', '-i', file,
    ], { timeout: 20_000, signal })
    const { streams = [], format } = JSON.parse(json) as {
      streams?: ProbeStream[]; format?: { format_name?: string; duration?: string }
    }
    const video = streams.filter(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic).map(streamInfo)
    const audio = streams.filter(stream => stream.codec_type === 'audio').map(streamInfo)
    if (!video.length && !audio.length) throw new Error('No usable streams.')
    return { format: format?.format_name ?? 'unknown', duration: positive(format?.duration) ?? null, video, audio }
  } catch {
    if (signal?.aborted) throw signal.reason
    throw new ApiError(422, 'UNREADABLE_MEDIA', 'This file could not be read as a supported video or audio file.')
  }
}

const nvencEncoders = ['h264_nvenc', 'hevc_nvenc', 'av1_nvenc']
export async function detectCapabilities(): Promise<Capabilities> {
  await processMedia('ffprobe', ['-version'], { timeout: 5000 })
  const listing = await processMedia('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 5000 })
  const encoders = Array.from(listing.matchAll(/^\s[VA][A-Z.]{5}\s+(\S+)/gm), match => match[1])
    .filter(name => !isNvenc(name))
  for (const required of ['libx264', 'aac', 'libmp3lame', 'flac']) {
    if (!encoders.includes(required)) throw new Error(`FFmpeg is missing the required encoder ${required}.`)
  }
  const nvenc: Capabilities['nvenc'] = {}
  for (const encoder of nvencEncoders) {
    nvenc[encoder] = 'Start with the NVIDIA Compose override to enable GPU encoding.'
    if (!config.nvenc) continue
    try {
      await processMedia('ffmpeg', [
        '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=size=640x360:rate=30',
        '-frames:v', '3', '-pix_fmt', 'yuv420p', '-c:v', encoder, '-f', 'null', '-',
      ], { timeout: 12_000 })
      encoders.push(encoder)
      nvenc[encoder] = null
    } catch (error) {
      nvenc[encoder] = String(error).split('\n')[0].slice(0, 220)
    }
  }
  return { encoders, nvenc, limits: { upload: config.maxUpload, batch: config.maxBatch } }
}

function videoArgs(encoder: Exclude<VideoEncoder, 'copy'>, settings: Settings) {
  const speed = { fast: 0, balanced: 1, slow: 2 }[settings.speed]
  const args = ['-c:v', encoder, '-pix_fmt', 'yuv420p', '-threads:v', String(config.threads)]
  if (isNvenc(encoder)) {
    args.push('-preset', ['p2', 'p4', 'p6'][speed], '-rc', 'vbr')
    if (settings.rate === 'quality') return [...args, '-cq', String(Math.max(1, settings.quality)), '-b:v', '0']
  } else if (encoder === 'libvpx-vp9') {
    args.push('-deadline', 'good', '-cpu-used', ['5', '3', '1'][speed], '-row-mt', '1')
    if (settings.rate === 'quality') args.push('-b:v', '0')
  } else if (encoder === 'libsvtav1') {
    args.push('-preset', ['10', '8', '5'][speed], '-svtav1-params', `lp=${config.threads}`)
  } else {
    args.push('-preset', ['veryfast', 'medium', 'slow'][speed])
    if (encoder === 'libx265') args.push('-x265-params', `pools=${config.threads}:log-level=error`)
  }
  return settings.rate === 'quality'
    ? [...args, '-crf', String(settings.quality)]
    : [...args, '-b:v', `${settings.videoKbps}k`]
}

export function encodingArgs(input: string, output: string, settings: Settings, info: MediaInfo, limit: number) {
  const { start, end, format, video, audio, fps, height, channels, sampleRate } = settings
  const args = [
    '-hide_banner', '-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1', '-y',
    '-filter_threads', String(config.threads), ...inputLimits, '-threads', String(config.threads),
  ]
  if (start) args.push('-ss', String(start))
  args.push('-i', input)
  if (end !== null) args.push('-t', String(end - (start ?? 0)))
  args.push('-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn')
  if (video) {
    args.push('-map', `0:${info.video[0].index}`)
    if (video === 'copy') args.push('-c:v', 'copy')
    else {
      args.push(...videoArgs(video, settings))
      if (height) args.push('-vf', `scale=-2:trunc(min(ih\\,${height})/2)*2`)
      else args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2')
      if (fps) args.push('-r', ({ '23.976': '24000/1001', '29.97': '30000/1001', '59.94': '60000/1001' } as Record<string, string>)[fps] ?? fps)
    }
    if (format === 'mp4' && (['libx265', 'hevc_nvenc'].includes(video) || (video === 'copy' && info.video[0].codec === 'hevc'))) {
      args.push('-tag:v', 'hvc1')
    }
  }
  const track = selectAudio(info, settings.track)
  if (audio !== 'none' && track) {
    args.push('-map', `0:${track.index}`, '-c:a', audio)
    if (audio !== 'copy') {
      if (channels) args.push('-ac', String(channels))
      else if ((track.channels ?? 0) > 2 && audio === 'libmp3lame') args.push('-ac', '2')
      else if ((track.channels ?? 0) > 8 && audio === 'libopus') args.push('-ac', '2')
      if (sampleRate) args.push('-ar', String(sampleRate))
      else if (audio === 'libopus') args.push('-ar', '48000')
      if (audio === 'libopus' && (channels === 6 || (!channels && (track.channels ?? 0) > 2 && (track.channels ?? 0) <= 8))) {
        args.push('-mapping_family', '1')
      }
      if (['libmp3lame', 'libopus', 'aac'].includes(audio)) args.push('-b:a', `${settings.audioKbps}k`)
    }
  }
  if (format === 'mp4' || format === 'm4a') args.push('-movflags', '+faststart')
  return [...args, '-fs', String(limit), '-f', formats[format].muxer, output]
}

export async function assertOutput(file: string, limit: number) {
  const bytes = (await stat(file)).size
  if (bytes >= limit) throw new Error('The output reached the available storage or output size limit.')
  if (!bytes) throw new Error('FFmpeg produced an empty output.')
  return bytes
}

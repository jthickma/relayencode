import { z } from 'zod'

export const videoEncoders = {
  libx264: 'H.264 (CPU)',
  libx265: 'HEVC (CPU)',
  libsvtav1: 'AV1 (CPU)',
  'libvpx-vp9': 'VP9 (CPU)',
  h264_nvenc: 'H.264 (NVIDIA)',
  hevc_nvenc: 'HEVC (NVIDIA)',
  av1_nvenc: 'AV1 (NVIDIA)',
  copy: 'Copy video stream',
} as const

export const audioEncoders = {
  aac: 'AAC',
  libmp3lame: 'MP3',
  libopus: 'Opus',
  flac: 'FLAC',
  pcm_s16le: 'PCM 16-bit',
  copy: 'Copy audio stream',
  none: 'Mute',
} as const

export type VideoEncoder = keyof typeof videoEncoders
export type AudioEncoder = keyof typeof audioEncoders
export type Choice = { video: readonly VideoEncoder[]; audio: readonly AudioEncoder[]; muxer: string; mime: string }

export const formats = {
  mp4: {
    video: ['libx264', 'libx265', 'libsvtav1', 'h264_nvenc', 'hevc_nvenc', 'av1_nvenc', 'copy'],
    audio: ['aac', 'copy', 'none'], muxer: 'mp4', mime: 'video/mp4',
  },
  mkv: {
    video: ['libx264', 'libx265', 'libsvtav1', 'libvpx-vp9', 'h264_nvenc', 'hevc_nvenc', 'av1_nvenc', 'copy'],
    audio: ['aac', 'libopus', 'libmp3lame', 'flac', 'pcm_s16le', 'copy', 'none'], muxer: 'matroska', mime: 'video/x-matroska',
  },
  webm: {
    video: ['libvpx-vp9', 'libsvtav1', 'av1_nvenc', 'copy'],
    audio: ['libopus', 'copy', 'none'], muxer: 'webm', mime: 'video/webm',
  },
  mp3: { video: [], audio: ['libmp3lame', 'copy'], muxer: 'mp3', mime: 'audio/mpeg' },
  m4a: { video: [], audio: ['aac', 'copy'], muxer: 'ipod', mime: 'audio/mp4' },
  opus: { video: [], audio: ['libopus', 'copy'], muxer: 'opus', mime: 'audio/ogg' },
  flac: { video: [], audio: ['flac', 'copy'], muxer: 'flac', mime: 'audio/flac' },
  wav: { video: [], audio: ['pcm_s16le', 'copy'], muxer: 'wav', mime: 'audio/wav' },
} satisfies Record<string, Choice>

export type Format = keyof typeof formats
export const speeds = ['fast', 'balanced', 'slow'] as const
export const heights = [360, 480, 720, 1080, 1440, 2160] as const
export const frameRates = ['23.976', '24', '25', '29.97', '30', '50', '59.94', '60'] as const
export const sampleRates = [8000, 12000, 16000, 24000, 32000, 44100, 48000, 96000] as const
export const audioBitrates = [32, 48, 64, 96, 128, 160, 192, 256, 320] as const

export const settingsSchema = z.strictObject({
  format: z.enum(Object.keys(formats) as [Format, ...Format[]]),
  video: z.enum(Object.keys(videoEncoders) as [VideoEncoder, ...VideoEncoder[]]).nullable(),
  audio: z.enum(Object.keys(audioEncoders) as [AudioEncoder, ...AudioEncoder[]]),
  rate: z.enum(['quality', 'bitrate']),
  quality: z.number().int().min(0).max(63),
  videoKbps: z.number().int().min(50).max(200_000),
  speed: z.enum(speeds),
  height: z.literal(heights).nullable(),
  fps: z.enum(frameRates).nullable(),
  start: z.number().min(0).max(604800).nullable(),
  end: z.number().gt(0).max(604800).nullable(),
  track: z.number().int().min(1).max(32).nullable(),
  sampleRate: z.literal(sampleRates).nullable(),
  channels: z.literal([1, 2, 6]).nullable(),
  audioKbps: z.literal(audioBitrates),
})

export type Settings = z.infer<typeof settingsSchema>
export const defaults: Settings = {
  format: 'mp4', video: 'libx264', audio: 'aac',
  rate: 'quality', quality: 23, videoKbps: 4000, speed: 'balanced',
  height: null, fps: null, start: null, end: null, track: null,
  sampleRate: null, channels: null, audioKbps: 160,
}

export const presets = [
  { id: 'web', name: 'Web video', settings: defaults },
  { id: 'compact', name: 'Smaller video', settings: { ...defaults, height: 720, quality: 28, audioKbps: 96 } },
  { id: 'extract', name: 'Extract audio', settings: { ...defaults, format: 'mp3', video: null, audio: 'libmp3lame', audioKbps: 192 } },
  { id: 'lossless', name: 'Lossless audio', settings: { ...defaults, format: 'flac', video: null, audio: 'flac' } },
] satisfies { id: string; name: string; settings: Settings }[]

export const isNvenc = (encoder: string | null) => encoder?.endsWith('_nvenc') ?? false
export const maxQuality = (encoder: VideoEncoder | null) =>
  encoder === 'libsvtav1' || encoder === 'libvpx-vp9' ? 63 : 51
export const lossyAudio = (encoder: AudioEncoder) => ['aac', 'libmp3lame', 'libopus'].includes(encoder)
export const sampleRatesFor = (encoder: AudioEncoder): readonly number[] => {
  if (encoder === 'libopus') return [8000, 12000, 16000, 24000, 48000]
  if (encoder === 'libmp3lame') return sampleRates.filter(rate => rate !== 96000)
  return sampleRates
}
export const channelsFor = (encoder: AudioEncoder): readonly number[] =>
  encoder === 'libmp3lame' ? [1, 2] : [1, 2, 6]

export type Stream = {
  index: number; codec: string; default: boolean; language?: string
  width?: number; height?: number; fps?: number; channels?: number; sampleRate?: number
}
export type MediaInfo = {
  format: string; duration: number | null; video: Stream[]; audio: Stream[]
}
export type Source = {
  id: string; name: string; bytes: number; info: MediaInfo; created: number; expires: number
}
export type JobStatus = 'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled'
export type Job = {
  id: string; sourceName: string; outputName: string; status: JobStatus
  progress: number | null; eta: number | null; error: string | null; bytes: number
  created: number; expires: number | null; canRetry: boolean
}
export type Capabilities = {
  encoders: string[]; nvenc: Record<string, string | null>; limits: { upload: number; batch: number }
}

export function selectAudio(info: MediaInfo, track: number | null) {
  return track === null ? info.audio.find(stream => stream.default) ?? info.audio[0] : info.audio[track - 1]
}

const copyVideo: Partial<Record<Format, string[]>> = {
  mp4: ['h264', 'hevc', 'av1'], mkv: ['h264', 'hevc', 'av1', 'vp8', 'vp9', 'mpeg4', 'mpeg2video', 'prores', 'ffv1'],
  webm: ['av1', 'vp8', 'vp9'],
}
const copyAudio: Record<Format, string[]> = {
  mp4: ['aac', 'mp3', 'alac', 'ac3', 'eac3'],
  mkv: ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'alac', 'ac3', 'eac3', 'pcm_s16le'],
  webm: ['opus', 'vorbis'], m4a: ['aac', 'alac'], mp3: ['mp3'], opus: ['opus'], flac: ['flac'],
  wav: ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8'],
}

export function settingsProblem(settings: Settings, available: string[]) {
  const { video, audio, format, start, end } = settings
  const profile: Choice = formats[format]
  if (profile.video.length ? !video || !profile.video.includes(video) : video !== null) {
    return 'Choose a video encoder supported by this container.'
  }
  if (!profile.audio.includes(audio)) return 'Choose an audio encoder supported by this container.'
  if (video && video !== 'copy' && !available.includes(video)) return 'The selected video encoder is unavailable.'
  if (audio !== 'copy' && audio !== 'none' && !available.includes(audio)) return 'The selected audio encoder is unavailable.'
  if (end !== null && end <= (start ?? 0)) return 'End time must be after the start time.'
  if ((video === 'copy' || audio === 'copy') && (start || end !== null)) return 'Trimming requires encoding the selected streams.'
  if (video === 'copy' && (settings.height || settings.fps)) return 'Changing resolution or frame rate requires video encoding.'
  if (video && video !== 'copy' && settings.rate === 'quality' && settings.quality > maxQuality(video)) {
    return `Quality must be between 0 and ${maxQuality(video)} for this encoder.`
  }
  if (audio === 'copy' && (settings.channels || settings.sampleRate)) return 'Changing sample rate or channels requires audio encoding.'
  if (settings.sampleRate && !sampleRatesFor(audio).includes(settings.sampleRate)) return 'This encoder does not support the selected sample rate.'
  if (settings.channels && !channelsFor(audio).includes(settings.channels)) return 'This encoder does not support the selected channel count.'
  return null
}

export function sourceProblem(settings: Settings, info: MediaInfo) {
  const { video, audio, format, start, end, track } = settings
  const selectedAudio = selectAudio(info, track)
  if (video && !info.video.length) return 'No video track is available.'
  if (audio !== 'none' && (!video || track !== null) && !selectedAudio) return 'The selected audio track is unavailable.'
  if (video === 'copy' && !copyVideo[format]?.includes(info.video[0]?.codec)) return 'The source video cannot be copied into this container.'
  if (audio === 'copy' && selectedAudio && !copyAudio[format].includes(selectedAudio.codec)) return 'The source audio cannot be copied into this container.'
  if (info.duration !== null && ((start ?? 0) >= info.duration || (end !== null && end > info.duration + 0.01))) {
    return 'Trim times exceed the source duration.'
  }
  return null
}

import { resolve } from 'node:path'

const mib = 1024 ** 2
function integer(key: string, fallback: number, max = 5_000_000) {
  const value = Number(process.env[key] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${key} must be an integer between 1 and ${max}`)
  }
  return value
}

const configuredOrigin = process.env.APP_ORIGIN
const origin = configuredOrigin ? new URL(configuredOrigin).origin : undefined
if (origin && (origin !== configuredOrigin || !/^https?:\/\//.test(origin))) {
  throw new Error('APP_ORIGIN must be an HTTP(S) origin without a trailing slash')
}
if (process.env.ENABLE_NVENC && !['0', '1'].includes(process.env.ENABLE_NVENC)) {
  throw new Error('ENABLE_NVENC must be 0 or 1')
}

export const config = {
  host: process.env.HOST ?? '127.0.0.1',
  port: integer('PORT', 8080, 65535),
  data: resolve(process.env.DATA_DIR ?? 'data'),
  origin,
  secureCookies: origin?.startsWith('https:') ?? false,
  maxUpload: integer('MAX_UPLOAD_MIB', 4096) * mib,
  accountBytes: integer('ACCOUNT_STORAGE_MIB', 20480) * mib,
  totalBytes: integer('TOTAL_STORAGE_MIB', 102400) * mib,
  maxOutput: integer('MAX_OUTPUT_MIB', 8192) * mib,
  maxBatch: integer('MAX_BATCH', 10, 50),
  concurrency: integer('CONCURRENCY', 1, 8),
  retention: integer('RETENTION_HOURS', 168, 8760) * 3_600_000,
  wallTimeout: integer('JOB_TIMEOUT_MINUTES', 720, 1440) * 60_000,
  uploadTimeout: integer('UPLOAD_TIMEOUT_MINUTES', 120, 1440) * 60_000,
  threads: integer('FFMPEG_THREADS', 4, 32),
  nvenc: process.env.ENABLE_NVENC === '1',
}

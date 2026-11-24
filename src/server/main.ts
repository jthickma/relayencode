import { createReadStream } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Readable } from 'node:stream'
import Fastify, { type FastifyReply } from 'fastify'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import { z, ZodError } from 'zod'
import { formats, settingsSchema } from '../shared/media.js'
import { authenticate, endSession, requireUser, session, startSession } from './auth.js'
import { config } from './config.js'
import { db } from './db.js'
import { ApiError } from './errors.js'
import { detectCapabilities } from './ffmpeg.js'
import { Library } from './library.js'

const server = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    redact: ['req.headers.cookie', 'res.headers["set-cookie"]', 'req.headers.authorization'],
  },
  bodyLimit: 64 * 1024,
  requestTimeout: config.uploadTimeout,
  requestIdHeader: false,
  exposeHeadRoutes: false,
})
const uuid = z.uuid()
const idParam = z.object({ id: uuid })
const batch = z.strictObject({
  ids: z.array(uuid).min(1).max(config.maxBatch).refine(ids => new Set(ids).size === ids.length, 'Source IDs must be distinct'),
  settings: settingsSchema,
})
const page = z.object({
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})
const uploads = new Set<AbortController>()

server.setErrorHandler((error, request, reply) => {
  if (error instanceof ZodError) {
    return reply.code(400).send({ code: 'INVALID_REQUEST', message: error.issues[0]?.message ?? 'Check the request fields.', requestId: request.id })
  }
  if (error instanceof ApiError) {
    return reply.code(error.statusCode).send({ code: error.code, message: error.message, requestId: request.id })
  }
  const status = (error as { statusCode?: number }).statusCode ?? 500
  if (status >= 500) request.log.error({ err: error }, 'Request failed')
  return reply.code(status).send({
    code: status === 429 ? 'RATE_LIMITED' : status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST',
    message: status === 429 ? 'Too many requests. Try again shortly.' : status >= 500 ? 'Something went wrong. Try again.' : (error as Error).message,
    requestId: request.id,
  })
})

server.addHook('onRequest', async (request, reply) => {
  if (!request.url.startsWith('/api/')) return
  reply.header('Cache-Control', 'no-store')
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return
  const origin = config.origin ?? `http://${request.headers.host}`
  if (request.headers.origin !== origin) throw new ApiError(403, 'ORIGIN_MISMATCH', 'The browser origin does not match the application URL.')
})

await server.register(cookie)
await server.register(helmet, {
  strictTransportSecurity: config.secureCookies ? undefined : false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:'], scriptSrc: ["'self'"], styleSrc: ["'self'"],
      upgradeInsecureRequests: config.secureCookies ? [] : null,
    },
  },
})
await server.register(rateLimit, { global: false })
server.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload))

const capabilities = await detectCapabilities()
server.log.info({ nvenc: capabilities.nvenc }, 'Encoder availability checked')
const library = new Library(capabilities, server.log)
const authLimit = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }

server.get('/health', async () => ({ ok: true }))
server.get('/ready', async () => {
  db.prepare('SELECT 1').get()
  return { ok: true }
})
server.get('/api/session', async request => ({ user: session(request) ?? null }))
server.post('/api/auth/register', authLimit, async (request, reply) => {
  const user = await authenticate(request.body, true)
  startSession(request, reply, user)
  return reply.code(201).send({ user })
})
server.post('/api/auth/login', authLimit, async (request, reply) => {
  const user = await authenticate(request.body, false)
  startSession(request, reply, user)
  return { user }
})
server.post('/api/auth/logout', async (request, reply) => {
  endSession(request, reply)
  return reply.code(204).send()
})
server.get('/api/capabilities', async request => {
  requireUser(request)
  return capabilities
})

server.get('/api/sources', async request => ({ sources: library.sources(requireUser(request).id) }))
server.post('/api/sources', async (request, reply) => {
  const payload = request.body as Readable | undefined
  if (!payload?.iterator) throw new ApiError(415, 'CONTENT_TYPE', 'Send the file as application/octet-stream.')
  const control = new AbortController()
  const abort = () => {
    if (!reply.raw.writableEnded) control.abort(new Error('The upload connection ended.'))
  }
  const timer = setTimeout(() => {
    control.abort(new Error('The upload exceeded its time limit.'))
    if (!payload.readableEnded) payload.destroy()
  }, config.uploadTimeout).unref()
  reply.raw.once('close', abort)
  uploads.add(control)
  try {
    const user = requireUser(request)
    const header = request.headers['x-upload-name']
    if (typeof header !== 'string' || header.length > 4096) throw new ApiError(400, 'UPLOAD_NAME', 'Supply a valid file name.')
    let name: string
    try { name = decodeURIComponent(header) }
    catch { throw new ApiError(400, 'UPLOAD_NAME', 'Supply a valid file name.') }
    const length = request.headers['content-length']
    const source = await library.upload(user.id, name, payload, control.signal, length === undefined ? undefined : Number(length))
    return reply.code(201).send({ source })
  } catch (error) {
    if (!payload.destroyed) payload.resume()
    if (control.signal.aborted) throw new ApiError(408, 'UPLOAD_INTERRUPTED', 'The upload was interrupted.')
    throw error
  } finally {
    uploads.delete(control)
    clearTimeout(timer)
    reply.raw.removeListener('close', abort)
  }
})
server.delete('/api/sources/:id', async (request, reply) => {
  library.deleteSource(requireUser(request).id, idParam.parse(request.params).id)
  return reply.code(204).send()
})

server.get('/api/jobs', async request => {
  const { offset, limit } = page.parse(request.query)
  return library.list(requireUser(request).id, offset, limit)
})
server.post('/api/jobs', async (request, reply) => {
  const user = requireUser(request)
  const { ids, settings } = batch.parse(request.body)
  return reply.code(201).send({ jobs: library.enqueue(user.id, ids, settings) })
})
server.post('/api/jobs/:id/cancel', async request => ({
  job: library.cancel(requireUser(request).id, idParam.parse(request.params).id),
}))
server.post('/api/jobs/:id/retry', async request => ({
  job: library.retry(requireUser(request).id, idParam.parse(request.params).id),
}))
server.delete('/api/jobs/:id', async (request, reply) => {
  library.deleteJob(requireUser(request).id, idParam.parse(request.params).id)
  return reply.code(204).send()
})

function range(header: string | undefined, size: number) {
  if (!header) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && start < size
    ? { start, end } : null
}

function disposition(filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  const utf8 = encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`
}

function unsatisfiable(reply: FastifyReply, bytes: number) {
  return reply.code(416).header('Content-Range', `bytes */${bytes}`).send()
}
server.route({
  method: ['GET', 'HEAD'], url: '/api/jobs/:id/download',
  handler: async (request, reply) => {
    const user = requireUser(request)
    const { id } = idParam.parse(request.params)
    const file = library.getDownload(user.id, id)
    const interval = range(request.headers.range, file.bytes)
    reply.header('Accept-Ranges', 'bytes')
    if (!interval) return unsatisfiable(reply, file.bytes)
    const { start, end } = interval
    if (request.headers.range) reply.code(206).header('Content-Range', `bytes ${start}-${end}/${file.bytes}`)
    reply.header('Content-Length', end - start + 1)
    reply.header('Content-Disposition', disposition(file.name)).type(formats[file.settings.format].mime)
    if (request.method === 'HEAD') {
      // Fastify's empty-body path otherwise replaces Content-Length with zero.
      reply.hijack()
      for (const [key, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(key, value)
      }
      reply.raw.writeHead(reply.statusCode).end()
      return
    }
    return reply.send(library.openDownload(id, start, end))
  },
})

const webRoot = fileURLToPath(new URL('../../web/', import.meta.url))
const index = await readFile(join(webRoot, 'index.html'))
const assetRoot = join(webRoot, 'assets')
const assetTypes: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css' }
for (const asset of await readdir(assetRoot, { withFileTypes: true })) {
  const type = assetTypes[extname(asset.name)]
  if (!asset.isFile() || !type) continue
  server.get('/assets/' + asset.name, async (_request, reply) => reply
    .header('Cache-Control', 'public, max-age=31536000, immutable')
    .type(type).send(createReadStream(join(assetRoot, asset.name))))
}
server.get('/', async (_request, reply) => reply.header('Cache-Control', 'no-cache').type('text/html').send(index))

await server.listen({ host: config.host, port: config.port })
let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  for (const upload of uploads) upload.abort(new Error('Application shutting down.'))
  const closing = server.close()
  await library.close()
  server.server.closeAllConnections()
  await closing
  db.close()
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    shutdown().catch(error => {
      server.log.error({ err: error }, 'Shutdown failed')
      process.exitCode = 1
    })
  })
}

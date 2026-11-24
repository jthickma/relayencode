import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { config } from './config.js'
import { db, transaction } from './db.js'
import { ApiError, conflict, missing } from './errors.js'

const derive = promisify(scrypt)
const cookie = 'relay_session'
const lifetime = 7 * 24 * 60 * 60
const passwordSchema = z.string().min(12).max(128)
const credentials = z.strictObject({
  username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_-]+$/),
  password: passwordSchema,
})
type Account = { id: string; username: string; password: string }
export type User = Omit<Account, 'password'>

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const readAccount = (username: string) => db.prepare('SELECT * FROM accounts WHERE username=?').get(username) as Account | undefined

async function hash(password: string, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + ((await derive(password, salt, 64)) as Buffer).toString('hex')
}

export async function authenticate(body: unknown, register: boolean): Promise<User> {
  const { username, password } = credentials.parse(body)
  let account = readAccount(username)
  if (register) {
    const hashed = await hash(password)
    const id = randomUUID()
    const result = db.prepare('INSERT OR IGNORE INTO accounts VALUES (?,?,?)').run(id, username, hashed)
    if (!result.changes) throw conflict('That username is already taken.')
    return { id, username }
  }
  const expected = account?.password ?? '0'.repeat(32) + ':' + '0'.repeat(128)
  const actual = await hash(password, expected.split(':')[0])
  if (!timingSafeEqual(Buffer.from(actual), Buffer.from(expected)) || !account) {
    throw new ApiError(401, 'BAD_CREDENTIALS', 'The username or password is incorrect.')
  }
  return { id: account.id, username: account.username }
}

export function startSession(request: FastifyRequest, reply: FastifyReply, user: User) {
  const token = randomBytes(32).toString('base64url')
  transaction(() => {
    revokeSession(request)
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token), user.id, Date.now() + lifetime * 1000)
  })
  reply.setCookie(cookie, token, {
    path: '/', httpOnly: true, sameSite: 'strict', secure: config.secureCookies, maxAge: lifetime,
  })
}

function revokeSession(request: FastifyRequest) {
  const token = request.cookies[cookie]
  if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token))
}

export function endSession(request: FastifyRequest, reply: FastifyReply) {
  revokeSession(request)
  reply.clearCookie(cookie, { path: '/', httpOnly: true, sameSite: 'strict', secure: config.secureCookies })
}

export function session(request: FastifyRequest) {
  const token = request.cookies[cookie]
  if (!token) return undefined
  return db.prepare(`
    SELECT accounts.id, username FROM sessions JOIN accounts ON owner=accounts.id
    WHERE token=? AND expires>?
  `).get(digest(token), Date.now()) as User | undefined
}

export function requireUser(request: FastifyRequest) {
  const user = session(request)
  if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  return user
}

export async function resetPassword(username: string, input: string) {
  const account = readAccount(username)
  if (!account) throw missing()
  const password = await hash(passwordSchema.parse(input))
  transaction(() => {
    db.prepare('UPDATE accounts SET password=? WHERE id=?').run(password, account.id)
    db.prepare('DELETE FROM sessions WHERE owner=?').run(account.id)
  })
}

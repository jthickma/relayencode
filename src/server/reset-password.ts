import { resetPassword } from './auth.js'
import { db } from './db.js'

try {
  const username = process.argv[2]
  if (!username) throw new Error('Supply a username and pipe the new password to stdin.')
  process.stdin.setEncoding('utf8')
  let input = ''
  for await (const chunk of process.stdin) {
    input += chunk
    if (input.length > 130) throw new Error('Enter a password of 12 to 128 characters.')
  }
  await resetPassword(username, input.replace(/\r?\n$/, ''))
  console.log('Password reset. Existing sessions were revoked.')
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Password reset failed.')
  process.exitCode = 1
} finally {
  db.close()
}

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { config } from './config.js'

export const mediaDir = join(config.data, 'media')
mkdirSync(mediaDir, { recursive: true, mode: 0o700 })
export const db = new DatabaseSync(join(config.data, 'relay.sqlite'))
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')

const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
if (version > 1) throw new Error('The database requires a newer version of Relay Encode.')
if (version === 0) {
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL,
      bytes INTEGER NOT NULL, info TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id),
      source_id TEXT REFERENCES sources(id) ON DELETE SET NULL, source_name TEXT NOT NULL,
      output_name TEXT NOT NULL, settings TEXT NOT NULL, status TEXT NOT NULL,
      progress REAL, eta INTEGER, error TEXT, output_bytes INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, finished INTEGER, expires INTEGER
    );
    CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(owner, created DESC, id DESC);
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created);
    CREATE INDEX IF NOT EXISTS jobs_source ON jobs(source_id);
    CREATE INDEX IF NOT EXISTS sources_owner ON sources(owner);
    CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner);
    PRAGMA user_version=1;
    COMMIT;
  `)
}

export function transaction<T>(write: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

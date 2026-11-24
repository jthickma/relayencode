import { ChevronDown, Play, UserRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Capabilities, Settings, Source } from '../shared/media.js'
import { defaults, settingsProblem, settingsSchema, sourceProblem } from '../shared/media.js'
import { api, post, upload } from './api.js'
import { errorText, bytes } from './display.js'
import { JobsTable, type Page } from './jobs.js'
import { SettingsPanel } from './settings.js'
import { SourcesPanel, type SourceItem } from './sources.js'

type User = { id: string; username: string }
const isJobs = () => window.location.hash === '#jobs'

function Brand() {
  return <a className="brand" href="#convert"><Play aria-hidden="true" />Relay Encode</a>
}

function AuthForm({ onLogin }: { onLogin: (user: User) => void }) {
  const [register, setRegister] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)
    const fields = new FormData(event.currentTarget)
    try {
      const { user } = await api<{ user: User }>(`/auth/${register ? 'register' : 'login'}`,
        post({ username: fields.get('username'), password: fields.get('password') }))
      onLogin(user)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setPending(false)
    }
  }
  return <>
    <header className="topbar"><Brand /></header>
    <main className="auth-layout">
      <section className="panel auth" aria-labelledby="auth-title">
        <h1 id="auth-title">{register ? 'Create an account' : 'Sign in'}</h1>
        <form onSubmit={event => void submit(event)}>
          <label>Username<input name="username" autoComplete="username" required minLength={3} maxLength={32} pattern="[a-zA-Z0-9_\-]+" /></label>
          <label>Password<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}
            required minLength={12} maxLength={128} /></label>
          {register && <small className="muted">Use at least 12 characters for your password.</small>}
          {error && <p className="error-text" role="alert">{error}</p>}
          <button className="button primary" disabled={pending}>{pending ? 'Working…' : register ? 'Create account' : 'Sign in'}</button>
        </form>
        <p className="auth-switch muted">{register ? 'Already have an account?' : 'New to Relay Encode?'}{' '}
          <button className="text-button" disabled={pending} onClick={() => { setRegister(!register); setError(null) }}>
            {register ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </section>
    </main>
  </>
}

function useJobs(offset: number, limit: number, refresh: number) {
  const [page, setPage] = useState<Page | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const control = new AbortController()
    let timer: number
    async function read() {
      let wait = 10_000
      try {
        const result = await api<Page>(`/jobs?limit=${limit}&offset=${offset}`, { signal: control.signal })
        if (control.signal.aborted) return
        setPage(result)
        setError(null)
        if (result.active) wait = 2000
      } catch (error) {
        if (!control.signal.aborted) setError(errorText(error))
      }
      if (!control.signal.aborted) timer = window.setTimeout(() => { void read() }, wait)
    }
    void read()
    return () => { control.abort(); window.clearTimeout(timer) }
  }, [offset, limit, refresh])
  return { page, error }
}

function Workspace({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [showJobs, setShowJobs] = useState(isJobs)
  const [offset, setOffset] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null)
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
  const [sources, setSources] = useState<SourceItem[]>([])
  const [settings, setSettings] = useState<Settings>(defaults)
  const uploads = useRef(new Map<string, AbortController>())
  const pageSize = showJobs ? 25 : 5
  const { page, error } = useJobs(showJobs ? offset : 0, pageSize, refresh)

  useEffect(() => {
    const navigate = () => {
      setShowJobs(isJobs())
      setOffset(0)
      setNotice(null)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])

  useEffect(() => {
    const control = new AbortController()
    const currentUploads = uploads.current
    Promise.all([
      api<Capabilities>('/capabilities', { signal: control.signal }),
      api<{ sources: Source[] }>('/sources', { signal: control.signal }),
    ]).then(([capabilities, { sources }]) => {
      if (control.signal.aborted) return
      setSources(sources.map(source => ({ key: source.id, name: source.name, source, selected: true })))
      setCapabilities(capabilities)
    }).catch(error => {
      if (!control.signal.aborted) setNotice({ error: true, text: errorText(error) })
    })
    return () => {
      control.abort()
      for (const upload of currentUploads.values()) upload.abort()
    }
  }, [])

  const selected = sources.filter(item => item.selected && item.source)
  const maxBatch = capabilities?.limits.batch ?? 0
  const problems = new Map<string, string>()
  let trackCount = 0
  for (const item of sources) {
    if (!item.source) continue
    trackCount = Math.max(trackCount, item.source.info.audio.length)
    const issue = sourceProblem(settings, item.source.info)
    if (issue) problems.set(item.key, issue)
  }
  const invalid = selected.some(item => problems.has(item.key))
  const parsed = settingsSchema.safeParse(settings)
  const problem = !parsed.success ? 'Check the ranges in Advanced settings.'
    : capabilities && settingsProblem(settings, capabilities.encoders)
      || (invalid ? 'Deselect incompatible files to queue this batch.' : null)
      || (selected.length > maxBatch ? `Select no more than ${maxBatch} files per batch.` : null)
  const changeItem = (key: string, patch: Partial<SourceItem>) => setSources(items => items.map(item => item.key === key ? { ...item, ...patch } : item))
  const refreshJobs = () => setRefresh(value => value + 1)

  async function addFiles(files: File[]) {
    if (!capabilities || !files.length) return
    setNotice(files.length > maxBatch ? { error: true, text: `Only the first ${maxBatch} files were added.` } : null)
    const entries = files.slice(0, maxBatch).map(file => ({
      file, key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, control: new AbortController(),
    }))
    for (const entry of entries) uploads.current.set(entry.key, entry.control)
    setSources(items => [...items, ...entries.map(({ file, key }) => ({ key, name: file.name, selected: true, progress: 0 }))])
    for (const { file, key, control } of entries) {
      if (control.signal.aborted) continue
      try {
        if (file.size > capabilities.limits.upload) throw new Error(`This file exceeds the ${bytes(capabilities.limits.upload)} limit.`)
        const source = await upload(file, control.signal, progress => changeItem(key, { progress }))
        changeItem(key, { source, progress: undefined })
      } catch (error) {
        if (!control.signal.aborted) changeItem(key, { error: errorText(error), progress: undefined })
      } finally {
        uploads.current.delete(key)
      }
    }
  }

  async function removeSource(key: string) {
    const item = sources.find(source => source.key === key)
    try {
      if (item?.source) await api(`/sources/${item.source.id}`, { method: 'DELETE' })
      uploads.current.get(key)?.abort()
      uploads.current.delete(key)
      setSources(items => items.filter(item => item.key !== key))
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    }
  }

  async function queue() {
    if (!selected.length || problem || busy) return
    setBusy(true)
    setNotice(null)
    try {
      await api('/jobs', post({ ids: selected.map(item => item.source!.id), settings }))
      const keys = new Set(selected.map(item => item.key))
      setSources(items => items.filter(item => !keys.has(item.key)))
      setNotice({ error: false, text: `${keys.size} ${keys.size === 1 ? 'job' : 'jobs'} queued.` })
      refreshJobs()
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  async function logout() {
    try {
      await api('/auth/logout', post())
      onLogout()
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    }
  }

  return <>
    <header className="topbar">
      <Brand />
      <nav aria-label="Main navigation">
        <a href="#convert" aria-current={!showJobs ? 'page' : undefined}>Convert</a>
        <a href="#jobs" aria-current={showJobs ? 'page' : undefined}>Jobs</a>
      </nav>
      <details className="account">
        <summary><UserRound /><span>{user.username}</span><ChevronDown /></summary>
        <div className="account-menu"><button className="button small" onClick={() => void logout()}>Sign out</button></div>
      </details>
    </header>

    <main className="workspace">
      <h1>{showJobs ? 'Jobs' : 'Convert media'}</h1>
      {notice && <p className={`notice ${notice.error ? 'error-text' : 'success-text'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      {!showJobs && (capabilities
        ? <div className="conversion">
          <SourcesPanel items={sources} maxUpload={capabilities.limits.upload} problems={problems} onFiles={files => void addFiles(files)}
            onSelect={(key, selected) => changeItem(key, { selected })} onRemove={key => void removeSource(key)} />
          <SettingsPanel settings={settings} capabilities={capabilities} count={selected.length} trackCount={trackCount}
            busy={busy} problem={problem} onChange={setSettings} onQueue={() => void queue()} />
        </div>
        : !notice && <div className="conversion" role="status" aria-label="Loading workspace"><div className="panel skeleton" /><div className="panel skeleton" /></div>)}
      {error && <p className="notice error-text" role="alert">{error}</p>}
      <JobsTable key={showJobs ? 'jobs' : 'recent'} title={showJobs ? 'Job history' : 'Recent jobs'} jobs={page?.jobs.slice(0, pageSize) ?? []}
        refreshing={page === null} more={page?.more} offset={offset} pageSize={pageSize}
        onPage={showJobs ? setOffset : undefined} onRefresh={refreshJobs} />
    </main>
  </>
}

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const control = new AbortController()
    const expired = () => setUser(null)
    window.addEventListener('relay:session-ended', expired)
    api<{ user: User | null }>('/session', { signal: control.signal })
      .then(({ user }) => setUser(user))
      .catch(error => { if (!control.signal.aborted) setError(errorText(error)) })
    return () => { control.abort(); window.removeEventListener('relay:session-ended', expired) }
  }, [])

  if (user === undefined) return <><header className="topbar"><Brand /></header>
    <main className="auth-layout"><p className={error ? 'error-text' : 'muted'} role={error ? 'alert' : 'status'}>{error ?? 'Loading Relay Encode…'}</p></main></>
  return user ? <Workspace key={user.id} user={user} onLogout={() => setUser(null)} /> : <AuthForm onLogin={setUser} />
}

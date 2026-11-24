import type { Source } from '../shared/media.js'

type ApiFailure = { code?: string; message?: string }
function failure(status: number, body: ApiFailure = {}) {
  if (body.code === 'UNAUTHENTICATED') window.dispatchEvent(new Event('relay:session-ended'))
  return new Error(body.message ?? `Request failed (HTTP ${status}).`)
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { ...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  })
  if (response.status === 204) return undefined as T
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw failure(response.status, body ?? {})
  return body as T
}

export const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  body: body === undefined ? undefined : JSON.stringify(body),
})

export function upload(file: File, signal: AbortSignal, progress: (value: number) => void) {
  return new Promise<Source>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/sources')
    xhr.responseType = 'json'
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.setRequestHeader('X-Upload-Name', encodeURIComponent(file.name))
    const abort = () => xhr.abort()
    xhr.upload.onprogress = event => progress(Math.min(1, event.loaded / file.size))
    xhr.onload = () => {
      if (xhr.status === 201 && xhr.response?.source) resolve(xhr.response.source)
      else reject(failure(xhr.status, xhr.response ?? {}))
    }
    xhr.onerror = () => reject(new Error('The upload connection was interrupted.'))
    xhr.onabort = () => reject(new Error('Upload cancelled.'))
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    xhr.send(file)
  })
}

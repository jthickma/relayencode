# Development and HTTP API

## Build locally

Requirements are Node.js 24, npm, FFmpeg, and ffprobe on the path. Use the Compose build for an environment with bundled encoder dependencies.

```bash
npm ci
npm run check
npm run build
npm start
```

The default local address is <http://127.0.0.1:8080> and the default state directory is `./data`. Set `DATA_DIR` to point at an isolated test directory and `PORT` to change the listening port. Run `npm run dev:web` in a second terminal for Vite hot reload with the server listening on 8080. Rebuild and restart after editing server code.

```bash
npm test
```

The integration suite creates its own temporary state, launches the built app, generates short fixtures with FFmpeg, and verifies the resulting media with ffprobe. It covers protected access, cross-origin requests, invalid uploads, batch validation, trim, resize, range downloads, audio encoding, stream copying, expiry, retry, restart recovery, and logout. To exercise an already running test deployment, set `RELAY_TEST_URL` to its exact browser-facing origin. That mode creates test accounts and media on the target and skips cases that directly manipulate a temporary database.

## Architecture

Fastify serves the compiled React UI and the API on the same origin. SQLite stores accounts, hashed session tokens, source records, and queue state. Source and output files on disk have server-generated IDs. The server streams uploads to a temporary file, probes it, then publishes the source. Enqueue validates all selected sources in one transaction. The worker starts FFmpeg with arguments generated from shared settings, consumes machine-readable progress, and moves the output into place when encoding succeeds.

Jobs left queued at restart continue. Jobs interrupted while running become failed and can be retried from the beginning. Completed files are served after verifying account ownership and expiry. A startup sweep removes orphaned partial files. Use one app process per data directory.

## HTTP API

All responses are JSON except downloads and `204 No Content` responses. Errors use `{ "code": "...", "message": "...", "requestId": "..." }`. Supply the session cookie for protected endpoints. Mutating requests require an `Origin` header matching the browser-facing origin. Send JSON requests with `Content-Type: application/json`.

| Method | Path | Request and result |
| --- | --- | --- |
| GET | `/health` | Basic HTTP liveness. |
| GET | `/ready` | Readiness after encoder checks and a SQLite health query. |
| GET | `/api/session` | Returns `{ user }` with an account or `null`. |
| POST | `/api/auth/register` | Accepts `{ username, password }` and issues a session cookie. |
| POST | `/api/auth/login` | Accepts `{ username, password }` and issues a session cookie. |
| POST | `/api/auth/logout` | Revokes the session and clears the cookie. |
| GET | `/api/capabilities` | Available FFmpeg encoders, per-codec NVENC availability, and upload and batch limits. |
| GET | `/api/sources` | Recent retained sources without an associated job. |
| POST | `/api/sources` | Upload one raw file as `application/octet-stream`. Send the URI-encoded filename in `X-Upload-Name`. Returns `{ source }` with probe metadata. |
| DELETE | `/api/sources/:id` | Deletes an owned source unless an active job uses it. |
| GET | `/api/jobs` | Returns `{ jobs, active, more }`. Optional `offset` and `limit` query parameters control pagination. |
| POST | `/api/jobs` | Accepts `{ ids, settings }` and returns one job per source. |
| POST | `/api/jobs/:id/cancel` | Cancels an active job. A running job can briefly report `cancelling`. |
| POST | `/api/jobs/:id/retry` | Queues a failed or cancelled job again using its retained source. |
| DELETE | `/api/jobs/:id` | Deletes a finished job and its output. |
| GET, HEAD | `/api/jobs/:id/download` | Authenticated attachment with support for one HTTP byte range. |

A basic video encoding request can use these settings:

```json
{
  "ids": ["00000000-0000-4000-8000-000000000000"],
  "settings": {
    "format": "mp4",
    "video": "libx264",
    "audio": "aac",
    "rate": "quality",
    "quality": 23,
    "videoKbps": 4000,
    "speed": "balanced",
    "height": null,
    "fps": null,
    "start": null,
    "end": null,
    "track": null,
    "sampleRate": null,
    "channels": null,
    "audioKbps": 160
  }
}
```

Replace the ID with the source returned from upload. The shared schema in [media.ts](../src/shared/media.ts) defines allowed settings and types. The server checks the container and encoder pairing, encoder availability, and each source's streams before queueing. Batch validation failures leave the queue unchanged.

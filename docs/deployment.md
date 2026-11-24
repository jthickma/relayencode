# Deployment and operations

Relay Encode runs as one Compose service. It listens on container port 8080 and uses a named volume at `/data` for SQLite and media. Keep a single replica per volume. The process runs as UID 1000 with a read-only image root. When replacing the container, use the same Compose project name and working directory to keep the existing volume.

## Configuration

Copy `.env.example` to `.env` in the checkout. Change settings there before starting Compose. Sizes use MiB (1,048,576 bytes).

| Variable | Default | Purpose |
| --- | ---: | --- |
| `BIND_ADDRESS` | `127.0.0.1` | Host interface for the published port. |
| `WEB_PORT` | 8080 | Port on the Docker host. |
| `APP_ORIGIN` | Derived HTTP origin | Browser-facing scheme, host, and optional port. Set this explicitly for HTTPS and reverse proxies. |
| `MAX_UPLOAD_MIB` | 4096 | Maximum bytes per upload, including streamed uploads. |
| `ACCOUNT_STORAGE_MIB` | 20480 | Combined source and output storage per account. |
| `TOTAL_STORAGE_MIB` | 102400 | Combined media storage across all accounts. |
| `MAX_OUTPUT_MIB` | 8192 | Maximum size of one encoded output. |
| `MAX_BATCH` | 10 | Maximum number of sources submitted at once. |
| `CONCURRENCY` | 1 | Simultaneous encodes, up to eight. |
| `RETENTION_HOURS` | 168 | Lifetime of sources and of terminal jobs and outputs. |
| `JOB_TIMEOUT_MINUTES` | 720 | Maximum runtime per encode. |
| `UPLOAD_TIMEOUT_MINUTES` | 120 | Maximum time per upload request. |
| `FFMPEG_THREADS` | 4 | Requested thread budget for decoding, filters, and supported encoders. |
| `CPU_LIMIT` | 4 | Container CPU limit. |
| `MEMORY_LIMIT` | `4g` | Container memory limit. |
| `RELAY_IMAGE` | Required for GHCR | Full image reference for the registry override. |

The app reserves storage for active uploads and encodes. A job can reserve up to the smaller of its maximum output size and the available quota. Concurrent jobs and uploads may have less space while those reservations are active. Keep free space on the actual volume for the database, filesystem overhead, and FFmpeg muxer overhead.

## Private HTTPS ingress

Keep the port loopback-bound when a reverse proxy runs on the same host. For example, point a private DNS name at your VPN or LAN address and configure Caddy:

```caddyfile
encode.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Set `APP_ORIGIN=https://encode.example.com` in `.env` and recreate the Compose service. The origin has no trailing slash. An HTTPS origin enables Secure session cookies and HSTS. Use a trusted certificate and constrain ingress to the trusted network at your firewall or proxy.

For a proxy running in a separate container, join the proxy and app to an operator-managed Docker network and proxy to `app:8080`. Allow request bodies at least as large as `MAX_UPLOAD_MIB`. Disable request buffering where practical and set receive and send timeouts appropriate for large uploads and downloads. Capture the reverse proxy's forwarded client IP in its own logs if needed. The app rate-limits authentication by the immediate peer address, so proxied users can share a limit.

## NVIDIA runtime

1. Confirm `nvidia-smi` works on the Docker host. Install and configure [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) for Docker.
2. Start the stack with the [NVIDIA override](../compose.nvidia.yaml). It requests NVIDIA GPUs and the compute, video, and utility driver capabilities. To choose a GPU, replace `count: all` with a `device_ids` list containing the intended device ID or GPU UUID.
3. Confirm the GPU and codec status:

   ```bash
   docker compose -f compose.yaml -f compose.nvidia.yaml exec app nvidia-smi
   docker compose -f compose.yaml -f compose.nvidia.yaml logs app
   ```

4. Run a synthetic 640×360 encode inside the container:

   ```bash
   docker compose -f compose.yaml -f compose.nvidia.yaml exec app \
     ffmpeg -hide_banner -loglevel error -f lavfi -i color=size=640x360:rate=30 \
     -frames:v 30 -pix_fmt yuv420p -c:v h264_nvenc -f null -
   ```

   Repeat with `hevc_nvenc` and, on an AV1-capable GPU, `av1_nvenc`. Then select the matching encoder in the UI, encode a real clip, and inspect the downloaded file with `ffprobe`.

GPU support depends on the driver, the FFmpeg build, and the physical GPU. A log mentioning `libcuda.so.1` or `libnvidia-encode.so.1` usually points to Docker runtime or driver-library injection. A minimum driver version error means the host driver needs to satisfy the NVENC API requirement of the image's FFmpeg package. A particular codec can remain unavailable even while others work. Restart the service after changing the driver or GPU configuration to refresh the capability checks. [NVIDIA FFmpeg guide](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.1/ffmpeg-with-nvidia-gpu/)

## GitHub Container Registry

Push the project to a GitHub repository with Actions enabled. The first successful `main` build creates the package using the repository name and associates it with the repository. The workflow grants its token `contents: read` and `packages: write`. If an organization restricts package creation, its settings must allow Actions to publish the package. If a package with that name already exists, grant this repository write access under the package's **Manage Actions access** settings.

| Trigger or identifier | Alpine CPU | Debian NVIDIA |
| --- | --- | --- |
| Push to `main` | `latest` | `nvidia` |
| Git tag `v1.2.3` | `v1.2.3` | `v1.2.3-nvidia` |
| Git commit | `sha-<full-sha>` | `sha-<full-sha>-nvidia` |

Choose package visibility in GitHub's package settings if you want anonymous pulls. For a private package, log in on the deployment host using GitHub credentials with package read access. Use `docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin` with the token supplied through stdin. Keep the token outside the project's `.env`.

The [registry Compose override](../compose.ghcr.yaml) requires a Compose version that supports `!reset` (use v2.24.4 or later). It accepts the full tag or digest in `RELAY_IMAGE`. To roll out an update, pull the new reference, then run `up -d --no-build --wait` with the same Compose overlays. [GitHub Container Registry docs](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

## Account recovery and logs

Passwords are local to the instance. The operator can reset a password and revoke existing sessions. Run this from Bash with the service running:

```bash
read -rsp 'New password: ' relay_password
printf '\n'
printf '%s\n' "$relay_password" | docker compose exec -T app npm run reset-password -- USERNAME
unset relay_password
```

Use the same Compose overlays as your deployment. The new password must be 12 to 128 characters.

Inspect `docker compose logs --tail 100 app` for startup capabilities, request IDs, and encoding diagnostics. `/health` reports HTTP availability and `/ready` checks SQLite after startup capability detection. If uploads fail, check the app and proxy limits, account quota, and free disk space. If a job is interrupted during a restart, retry it from **Jobs** while the source is still retained.

## Backup, restore, and upgrades

Stop the app before copying the volume for a consistent snapshot. Use the same Compose files and project name for every command.

```bash
docker compose stop app
docker compose run --rm --no-deps -T --entrypoint tar app -C /data -cf - . > relay-data.tar
docker compose up -d --wait
```

Keep a copy of `.env` with the backup. Restrict access to the archive because it contains account information and media. Restore into a fresh, empty Compose data volume before starting the app:

```bash
docker compose run --rm --no-deps -T --entrypoint tar app -C /data -xf - < relay-data.tar
docker compose up -d --wait
```

Back up before rebuilding or pulling a newer app version. A normal `docker compose down` keeps the named volume. Adding `--volumes` deletes stored media and accounts.

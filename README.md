# Relay Encode

Relay Encode is a self-hosted FFmpeg workspace for video conversion, audio conversion, and audio extraction. Each account has its own uploads and job history. Drop in a batch, choose a preset or customize the encoders, and download the finished files from the browser.

- CPU video encoding with H.264, HEVC, AV1, and VP9.
- NVIDIA NVENC encoding with H.264, HEVC, and AV1 on supported GPUs.
- Audio outputs in MP3, M4A, Opus, FLAC, and WAV.
- Actual FFmpeg progress, a persistent queue, cancellation, retries, and resumable HTTP downloads.
- An Alpine CPU image and a Debian-based NVIDIA image with the same data volume layout.

## Start with Docker Compose

Run these commands from the repository root. Docker Engine and Docker Compose v2 are required.

```bash
cp .env.example .env
docker compose up -d --build --wait
```

Open <http://localhost:8080>, select **Create an account**, and sign in. Username and password registration is available to anyone who can reach the instance. Keep the service on a trusted LAN or VPN and use HTTPS for access from other devices. The default port is bound to the Docker host's loopback interface.

1. Open **Convert** and drop files or select **Browse files**.
2. Choose **Video** or **Audio**, then select a preset. **Advanced settings** exposes encoder controls and track selection.
3. Deselect or remove incompatible inputs. Select **Queue jobs** to submit the batch.
4. Follow the jobs in **Recent jobs** or **Jobs** and select **Download** when each job completes.

Source uploads expire seven days after upload. Outputs and job history expire seven days after the job ends. Active work retains the source until the worker finishes with it. The queue and files live in the Compose data volume and survive container replacement.

## Enable NVIDIA encoding

On a Linux Docker host with a working NVIDIA driver and NVIDIA Container Toolkit:

```bash
nvidia-smi
docker compose -f compose.yaml -f compose.nvidia.yaml up -d --build --wait
```

The app enables each GPU encoder after a startup test encode succeeds. Available NVIDIA encoders appear in **Output settings**. Hardware encoding uses NVENC for video output and CPU decoding and filters. See the [NVIDIA setup and smoke test](docs/deployment.md#nvidia-runtime).

## Use GitHub Container Registry images

The [publish workflow](.github/workflows/publish-images.yml) publishes a single `ghcr.io/<owner>/<repo>` package after the GitHub repository receives a push to `main`. It uses the repository's built-in `GITHUB_TOKEN`. A `v*` Git tag publishes versioned images, and the workflow can also be run manually from the **Actions** tab.

After your package exists, start the CPU image with:

```bash
export RELAY_IMAGE=ghcr.io/owner/repo:latest
docker compose -f compose.yaml -f compose.ghcr.yaml pull
docker compose -f compose.yaml -f compose.ghcr.yaml up -d --no-build --wait
```

For NVIDIA, set `RELAY_IMAGE=ghcr.io/owner/repo:nvidia` and include the GPU override before the registry override:

```bash
export RELAY_IMAGE=ghcr.io/owner/repo:nvidia
docker compose -f compose.yaml -f compose.nvidia.yaml -f compose.ghcr.yaml pull
docker compose -f compose.yaml -f compose.nvidia.yaml -f compose.ghcr.yaml up -d --no-build --wait
```

Use lowercase image names. For private packages, authenticate to GHCR on your Docker host before pulling. See [publishing, tags, and package access](docs/deployment.md#github-container-registry). The registry images target Linux amd64.

## Documentation

- [Deployment and operations](docs/deployment.md) covers configuration, reverse proxies, GPU setup, logs, backups, upgrades, and account recovery.
- [Encoding reference](docs/encoding.md) covers supported combinations, presets, stream selection, rate control, and job behavior.
- [Development and HTTP API](docs/development.md) covers the local build, architecture, API contract, and integration checks.

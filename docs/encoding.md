# Encoding reference

## Presets

| Preset | Output | Starting settings |
| --- | --- | --- |
| Web video | MP4 / H.264 / AAC | CRF 23, medium speed, source resolution and frame rate, 160 kbps audio. |
| Smaller video | MP4 / H.264 / AAC | Up to 720p, CRF 28, 96 kbps audio. |
| Extract audio | MP3 | 192 kbps from the selected or default audio track. |
| Lossless audio | FLAC | Lossless output from the selected or default audio track. |

A preset applies to every selected source in the batch. Editing a preset changes the dropdown to **Custom**. An audio output can use either an audio file or the audio track from a video file.

## Containers and encoders

| Container | Video encoders | Audio encoders |
| --- | --- | --- |
| MP4 | H.264, HEVC, AV1, and compatible copy | AAC, compatible copy, mute |
| MKV | H.264, HEVC, AV1, VP9, and compatible copy | AAC, Opus, MP3, FLAC, PCM 16-bit, compatible copy, mute |
| WebM | VP9, AV1, and compatible copy | Opus, compatible copy, mute |
| M4A | — | AAC and compatible copy |
| MP3 | — | MP3 and compatible copy |
| Opus | — | Opus and compatible copy |
| FLAC | — | FLAC and compatible copy |
| WAV | — | PCM 16-bit and compatible copy |

CPU encoding uses libx264, libx265, SVT-AV1, and libvpx VP9. NVIDIA variants use `h264_nvenc`, `hevc_nvenc`, and `av1_nvenc`. Availability comes from the running image and GPU. MP4 video defaults to H.264 and AAC for broad playback support. Playback of HEVC, AV1, and some audio codecs varies by device and browser.

The input probe accepts common local media containers including MP4, MOV, MKV, WebM, AVI, MPEG-TS, MPEG, FLV, MP3, AAC, FLAC, WAV, Ogg, and AIFF. Recognition depends on the actual file contents. Playlists, URL imports, and external media references are excluded. The app selects the first non-cover-art video stream and one audio stream. Additional audio streams, embedded subtitles, chapters, and source metadata are omitted from the output.

## Advanced settings

- **Constant quality** sets software CRF or GPU CQ. Lower values generally preserve more detail. The scales are encoder-specific. For NVENC, a value of zero is mapped to CQ 1 so the setting still requests a quality target.
- **Target bitrate** specifies a video bitrate in kbps. Output size varies with audio, container overhead, encoder behavior, and duration.
- **Encoder speed** trades compression and quality decisions against elapsed encoding time. Fast, balanced, and slow map to encoder-specific presets.
- **Resolution** limits frame height while preserving the aspect ratio. The encoder uses 4:2:0 output and rounds odd dimensions as needed. **Frame rate** keeps source timing or selects a fixed target.
- **Start time** and **End time** use seconds and accept fractions. End time is measured from the beginning of the source. Exact trimming requires re-encoding the selected streams.
- **Audio track** defaults to the first stream marked as default, then the first audio stream. Selecting a numbered track uses that track position for every file in the batch. Automatic audio settings preserve source properties where the chosen encoder supports them.
- **Copy** remuxes an existing stream when its codec is compatible with the output. Copying video disables resizing and frame-rate changes. Copying audio disables sample-rate and channel changes. Use **Mute** to omit audio on a video output.

## Jobs and retention

Each selected file creates its own queued job. Jobs run in submission order subject to available slots and storage. Progress uses FFmpeg's processed timestamps and becomes indeterminate when a duration is unavailable. The ETA is an estimate based on the current run. Downloads appear when an output has been finalized.

Cancel a queued or running job from **Jobs**. Retry a failed or cancelled job while its source is retained. Delete a finished job to remove its output and history. A running download may finish before its file can be deleted. The service periodically removes expired files and history.

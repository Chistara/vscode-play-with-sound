<p align="center"><img src="images/icon.png" width="96" alt="Play with Sound icon"></p>

<h1 align="center">Play with Sound</h1>

<p align="center">
Watch <b>and hear</b> .mp4, .mov, .mkv, .m4a and other media files inside VS Code.<br>
<a href="https://github.com/Chistara/vscode-play-with-sound/actions/workflows/ci.yml"><img src="https://github.com/Chistara/vscode-play-with-sound/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://marketplace.visualstudio.com/items?itemName=chistara.play-with-sound"><img src="https://img.shields.io/visual-studio-marketplace/v/chistara.play-with-sound?label=Marketplace" alt="Visual Studio Marketplace version"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

---

## The problem

VS Code's media player is Chromium **without the licensed codecs**. It cannot decode **AAC** audio
or **H.264** video, and those two are what almost every `.mp4`, `.mov` and `.m4a` contains. Open such a file
in VS Code, or in any extension built on its player, and you get a silent picture, or nothing at all.

## What this extension does

- **Opens video and audio files in a player tab**, by default, as soon as it is installed.
- **Plays files VS Code can decode directly**: `.webm`, `.ogg`, `.opus`, `.mp3`, `.wav`, `.flac`.
- **Converts everything else once.** `.mp4`, `.mov`, `.m4v`, `.mkv`, `.avi`, `.m4a` and `.aac` become a
  VP9/Opus WebM copy, made with your own `ffmpeg`, with a progress bar. Reopening the file is instant.
- **Works in Remote - SSH, WSL, containers and Codespaces.** The conversion runs where the files are. If the
  webview cannot stream the file in your setup, the player falls back to a private loopback stream, then to an
  in-memory copy.
- **Full quality in one key.** <kbd>W</kbd> sends the original file, unconverted, to your own browser, which
  decodes H.264, AAC and HEVC in hardware. Works through Remote - SSH, where the port is forwarded to you.
- **Window in window.** Float the film in picture-in-picture, or move the player into its own always-on-top
  window, and keep watching while you work.
- **Shows what the file is.** A strip under the player gives the original's resolution, frame rate, codecs, sample
  rate, length, size and bit rate, and says plainly when a film has no sound track.
- **Saves any frame.** Press <kbd>S</kbd> for a full-resolution PNG of the exact frame, taken from the original file
  rather than the converted copy.
- **Checks vertical films for phones.** Press <kbd>G</kbd> to see what Instagram Stories (measured) or Reels and
  Shorts (estimated) cover, and where text stays readable.
- **Shows the sound as a waveform.** The outline of the audio sits under the player; click or drag on it to seek to
  a line or a pause.
- **Resumes where you stopped.** Reopen a long recording and it continues from where you left it.
- **Keeps its cache small.** Copies unused for 7 days, or past 3 GB, are removed. Both limits are settings.
- **Is private.** Nothing leaves your machine: there is no network access, telemetry or upload.

## Install

In VS Code, open the Extensions view (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>), search for
**Play with Sound**, and click **Install**. Or install it from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=chistara.play-with-sound), or run:

```sh
code --install-extension chistara.play-with-sound
```

## Requirements

`ffmpeg` and `ffprobe` must be installed on the machine where the files are. In Remote - SSH, that is the
remote host. The build needs the `libvpx` and `libopus` encoders, which standard builds include.

| System | Install |
|---|---|
| Debian / Ubuntu | `sudo apt install ffmpeg` |
| Fedora | `sudo dnf install ffmpeg` (RPM Fusion) |
| macOS | `brew install ffmpeg` |
| Windows | `winget install Gyan.FFmpeg` |

Files VS Code can already play (`.webm`, `.mp3`, `.wav`, …) work without ffmpeg.

## Usage

- **Open a media file** from the Explorer. It opens in the player.
- **Right-click a file → Open with Play with Sound** to choose the player for a file that opens in another
  editor.
- **Make this the default** for a type you set to another editor: *Reopen Editor With… → Play with Sound →
  Configure default editor*.

| Command | What it does |
|---|---|
| `Play with Sound: Clear Converted Copies` | Deletes every cached copy. |
| `Play with Sound: Show Log` | Opens the log: each file opened, conversions, and a diagnosis when a file cannot be played. |

## Keyboard

| Key | Action |
|---|---|
| <kbd>Space</kbd> / <kbd>K</kbd> | Play / pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 5 s |
| <kbd>J</kbd> / <kbd>L</kbd> | Back / forward 10 s |
| <kbd>,</kbd> / <kbd>.</kbd> | One frame back / forward (pauses) |
| <kbd>0</kbd>–<kbd>9</kbd> | Jump to 0 %–90 % |
| <kbd>Home</kbd> / <kbd>End</kbd> | Start / end |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Volume |
| <kbd>M</kbd> | Mute |
| <kbd>[</kbd> / <kbd>]</kbd> / <kbd>\</kbd> | Slower / faster / normal speed |
| <kbd>R</kbd> | Loop |
| <kbd>F</kbd> | Full screen |
| <kbd>P</kbd> | Picture in picture |
| <kbd>O</kbd> | Floating window, always on top |
| <kbd>S</kbd> | Save this frame as a PNG |
| <kbd>G</kbd> | Phone safe areas (vertical films): off → Story → Reels / Shorts |
| <kbd>W</kbd> | Watch the original in your browser, full quality, no conversion |
| <kbd>A</kbd> / <kbd>B</kbd> | Mark the start / end of a part to repeat (A–B loop) |
| <kbd>Esc</kbd> | Stop the A–B loop |

## Settings

| Setting | Default | Description |
|---|---|---|
| `playWithSound.ffmpegPath` | `ffmpeg` | Path to `ffmpeg`. |
| `playWithSound.ffprobePath` | `ffprobe` | Path to `ffprobe`. |
| `playWithSound.systemdSlice` | *(empty)* | Linux: run conversions inside this systemd slice, for example a low-priority batch slice on a shared server. Empty runs them under `nice`. |
| `playWithSound.cache.maxDays` | `7` | Copies unused for this many days are removed. |
| `playWithSound.cache.maxSizeGB` | `3` | The least recently used copies are removed past this size. |

## How it works

1. `ffprobe` reads the file's streams.
2. `ffmpeg` writes a VP9 (real-time preset) and Opus copy to `~/.cache/play-with-sound/`. The copy is keyed on
   the file's path, size and modification time, so editing the file makes a fresh copy. Conversion runs at low
   priority.
3. The player tab tries, in order:
   1. the webview resource URL;
   2. a loopback HTTP stream with byte-range support, bound to `127.0.0.1` and forwarded by VS Code. It serves
      only the files you opened, each under a random token;
   3. an in-memory copy, for files up to 300 MB.

   If every route fails, the log lists which formats your client can decode and what each route returned.

## Troubleshooting

| You see | Do this |
|---|---|
| `ffmpeg was not found` | Install ffmpeg on the machine where the files are, or set `playWithSound.ffmpegPath`. |
| `the player could not play it (code 4)` | Run `Play with Sound: Show Log` and open an issue with the `diagnose:` line. |
| The file opens in another editor | Right-click → *Open with Play with Sound*, or set it as the default editor (see Usage). |

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md); security reports go through
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Chistara (hoghogh.ai)

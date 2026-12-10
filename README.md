<p align="center"><img src="images/icon.png" width="96" alt="Play with Sound icon"></p>

<h1 align="center">Play with Sound</h1>

<p align="center">
Play <b>.mp4, .mov, .mkv, .m4a</b> and other media from VS Code in your own browser: the original file, at full quality, with sound.<br>
<a href="https://github.com/Chistara/vscode-play-with-sound/actions/workflows/ci.yml"><img src="https://github.com/Chistara/vscode-play-with-sound/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://marketplace.visualstudio.com/items?itemName=chistara.play-with-sound"><img src="https://img.shields.io/visual-studio-marketplace/v/chistara.play-with-sound?label=Marketplace" alt="Visual Studio Marketplace version"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

---

## The problem

VS Code's media player is Chromium **without the licensed codecs**. It cannot decode **AAC** audio or **H.264**
video, which is what almost every `.mp4`, `.mov` and `.m4a` contains, and some builds cannot decode VP9 or Opus
either. Open such a file in VS Code, or in any extension built on its player, and you get a silent picture or
nothing at all. Converting the file works around it, but costs time and quality.

## What this extension does

Your browser already has those decoders, in hardware. So Play with Sound does not convert anything: it serves the
**original file** to a player page in **your own browser**.

- **Full quality, instantly.** The original bytes, decoded by your computer. No conversion, no waiting, no cache.
  Seeking anywhere works from the first second.
- **Works over Remote - SSH, WSL, containers and Codespaces.** The file stays where it is; VS Code forwards the
  private port to your machine.
- **Opens by itself.** Open a media file in VS Code and the player opens in your browser. The VS Code tab shows
  what the file is, with buttons to play it again or copy the link.
- **A player built for reviewing films**:
  - frame stepping, speeds from 0.25× to 3×, and the common keyboard shortcuts;
  - an **A–B loop** to repeat one line;
  - a **waveform** of the sound under the player, to click or drag to a line or a pause;
  - **save any frame** as a full-resolution PNG next to the file;
  - **phone safe areas** for vertical films: what Instagram Stories (measured) or Reels and Shorts (estimated)
    cover, and where text stays readable;
  - **picture in picture**, to keep the film floating over VS Code while you work;
  - **resumes** where you stopped, and shows the file's resolution, frame rate, codecs, length and bit rate.
- **Private.** The server listens on `127.0.0.1` only, serves only the files you opened, each under a random
  token, and nothing is uploaded anywhere.

## Install

In VS Code, open the Extensions view (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>), search for
**Play with Sound**, and click **Install**. Or install it from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=chistara.play-with-sound), or run:

```sh
code --install-extension chistara.play-with-sound
```

## Requirements

- A browser: Safari, Chrome, Edge or Firefox. Safari and Chrome play the widest range (H.264, HEVC, AAC). No
  browser plays `.avi`, and some `.mkv` files play only in Chrome.
- Optional: `ffmpeg` and `ffprobe` on the machine where the files are (the remote host in Remote - SSH), for the
  waveform, the file details and saving frames. Playback works without them.

| System | Install ffmpeg |
|---|---|
| Debian / Ubuntu | `sudo apt install ffmpeg` |
| Fedora | `sudo dnf install ffmpeg` (RPM Fusion) |
| macOS | `brew install ffmpeg` |
| Windows | `winget install Gyan.FFmpeg` |

## Usage

- **Open a media file** from the Explorer. The player opens in your browser.
- **Right-click a file → Play in Browser (Original Quality)** works for any media file, whichever editor it
  opens in.
- **Copy the link** from the tab, or with `Play with Sound: Copy Player Link`, to open it in another browser on
  the same computer.

| Command | What it does |
|---|---|
| `Play with Sound: Play in Browser (Original Quality)` | Opens the player for the file. |
| `Play with Sound: Copy Player Link` | Copies the player's address. |
| `Play with Sound: Show Log` | Opens the log. |

## Keyboard

In the player page:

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
| <kbd>S</kbd> | Save this frame as a PNG |
| <kbd>G</kbd> | Phone safe areas (vertical films): off → Story → Reels / Shorts |
| <kbd>A</kbd> / <kbd>B</kbd> | Mark the start / end of a part to repeat (A–B loop) |
| <kbd>Esc</kbd> | Stop the A–B loop |
| <kbd>?</kbd> | Show the keys |

## Settings

| Setting | Default | Description |
|---|---|---|
| `playWithSound.openAutomatically` | `true` | Open the player in the browser as soon as a media file is opened. Off: the tab shows a button instead. |
| `playWithSound.ffmpegPath` | `ffmpeg` | Path to `ffmpeg`, for the waveform and saved frames. |
| `playWithSound.ffprobePath` | `ffprobe` | Path to `ffprobe`, for the file details. |

## How it works

1. Opening a file starts a small HTTP server in the extension host, on `127.0.0.1` with a random port, and
   registers the file under a random token.
2. `vscode.env.asExternalUri` makes that address reachable from your machine (in a remote window it forwards the
   port), and `vscode.env.openExternal` opens it in your browser.
3. The page plays `media`, the original file served with byte ranges. It asks the extension for the file's details
   (`ffprobe`), the waveform (`ffmpeg`, decoded once) and the saved position, and posts frames to save and the
   position to remember.

## Troubleshooting

| You see | Do this |
|---|---|
| The browser does not open | Use *Copy link* in the tab and paste it into your browser. |
| `this browser cannot decode this file (code 4)` | Try Safari or Chrome. No browser plays `.avi`. |
| `the file could not be loaded` | The player needs VS Code open: the file is served by the extension. Reopen it from VS Code. |
| No waveform or file details | Install `ffmpeg` on the machine where the files are, or set its path. |

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md); security reports go through
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Chistara (hoghogh.ai)

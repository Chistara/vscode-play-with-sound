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

- **Plays inside VS Code.** Open a media file and it plays in the editor tab, with sound. When VS Code's player can
  decode the original, it plays the original. When it cannot, Play with Sound makes a copy with your own `ffmpeg` that
  **keeps the original H.264 picture and swaps only the sound to MP3** (about a second for a short film), and
  plays that. Reopening the file is instant.
- **A side panel with your history.** The Play with Sound icon in the Activity Bar opens a panel with the player,
  every file you played and how far you got (click to continue), and where media should open. Drag it to the
  right-hand side bar to keep it beside your editor.
- **Full quality in one key.** <kbd>W</kbd> (or *↗ Original in browser*) sends the original file, unconverted, to
  your own browser, whose system decoders play H.264, AAC and HEVC in hardware. Or set `playWithSound.playIn` to
  `browser` to always play there.
- **Works over Remote - SSH, WSL, containers and Codespaces.** Files stay where they are; VS Code forwards the
  private port to your machine.
- **A player built for reviewing films**:
  - frame stepping, speeds from 0.25× to 3×, and the common keyboard shortcuts;
  - an **A–B loop** to repeat one line;
  - a **waveform** of the sound under the player, to click or drag to a line or a pause;
  - **save any frame** as a full-resolution PNG next to the file, taken from the original;
  - **phone safe areas** for vertical films: what Instagram Stories (measured) or Reels and Shorts (estimated)
    cover, and where text stays readable;
  - **picture in picture**, **resumes** where you stopped, and shows the file's resolution, frame rate, codecs,
    length and bit rate.
- **Private.** The player is served from `127.0.0.1` only, each file under a random token, and nothing is uploaded.

## Install

In VS Code, open the Extensions view (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>), search for
**Play with Sound**, and click **Install**. Or install it from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=chistara.play-with-sound), or run:

```sh
code --install-extension chistara.play-with-sound
```

## Requirements

`ffmpeg` and `ffprobe` on the machine where the files are (the remote host in Remote - SSH). They make the copies
VS Code can play, the waveform, the file details and saved frames. Files VS Code can decode, and playing in the
browser, need neither.

| System | Install ffmpeg |
|---|---|
| Debian / Ubuntu | `sudo apt install ffmpeg` |
| Fedora | `sudo dnf install ffmpeg` (RPM Fusion) |
| macOS | `brew install ffmpeg` |
| Windows | `winget install Gyan.FFmpeg` |

## Usage

- **Open a media file** from the Explorer. It plays in the editor tab.
- **Right-click a file → Play in Side Panel**, to watch it beside your code.
- **Right-click a file → Play in Browser (Original Quality)** works for any media file, whichever editor it
  opens in.
- **Copy the link** from the tab, or with `Play with Sound: Copy Player Link`, to open it in another browser on
  the same computer.

| Command | What it does |
|---|---|
| `Play with Sound: Play in Browser (Original Quality)` | Opens the player for the file. |
| `Play with Sound: Play in Side Panel` | Plays the file in the side panel. |
| `Play with Sound: Copy Player Link` | Copies the player's address. |
| `Play with Sound: Show Log` | Opens the log. |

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
| <kbd>S</kbd> | Save this frame as a PNG |
| <kbd>G</kbd> | Phone safe areas (vertical films): off → Story → Reels / Shorts |
| <kbd>A</kbd> / <kbd>B</kbd> | Mark the start / end of a part to repeat (A–B loop) |
| <kbd>Esc</kbd> | Stop the A–B loop |
| <kbd>W</kbd> | The original in your browser, full quality (inside VS Code) |
| <kbd>?</kbd> | Show the keys |

## Settings

| Setting | Default | Description |
|---|---|---|
| `playWithSound.playIn` | `vscode` | `vscode`: play in an editor tab. `panel`: play in the side panel. `browser`: play the original in your browser. |
| `playWithSound.ffmpegPath` | `ffmpeg` | Path to `ffmpeg`. |
| `playWithSound.ffprobePath` | `ffprobe` | Path to `ffprobe`. |
| `playWithSound.systemdSlice` | *(empty)* | Linux: make copies inside this systemd slice. Empty runs them under `nice`. |

## How it works

1. Opening a file starts a small HTTP server in the extension host, on `127.0.0.1` with a random port, and
   registers the file under a random token. `vscode.env.asExternalUri` makes it reachable from your machine.
2. The editor tab is a webview that loads the original and its copies as its own resources, the route VS Code's
   own media preview uses; the page reaches the server's routes at their forwarded address.
3. The page asks for the file's codecs (`ffprobe`) and checks what its player decodes. It plays the original when
   it can; otherwise an H.264 + MP3 copy (the H.264 stream copied untouched, or encoded when the source is not
   H.264), then a VP8 + Vorbis copy, each as a file and then from memory. In the browser the server streams the
   copy while ffmpeg writes it. Copies live in `~/.cache/play-with-sound` for 7 days, up to 3 GB.
4. The page also asks for the waveform, the saved position, and posts frames to save.

## Troubleshooting

| You see | Do this |
|---|---|
| `could not make a copy this player can decode` | Install `ffmpeg` where the files are, or press ↗ to play the original in your browser. |
| `this browser cannot decode this file (code 4)` | In a browser: try Safari or Chrome. No browser plays `.avi`. |
| `the file could not be loaded` | The player needs VS Code open: the file is served by the extension. |
| No waveform or file details | Install `ffmpeg` and `ffprobe` where the files are, or set their paths. |

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md); security reports go through
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Chistara (hoghogh.ai)

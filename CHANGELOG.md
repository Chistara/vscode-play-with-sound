# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Watch the original in the browser (full quality)**: a button, the <kbd>W</kbd> key, an Explorer menu item and
  a command. The original file goes unconverted to your own browser, whose system decoders play H.264, AAC and
  HEVC in hardware: original quality, instant start, seeking anywhere. In a remote window the port is forwarded
  to your machine. It continues from where the player was.

### Fixed

- Films no longer fail with "cannot decode (code 4)" on VS Code builds without VP9 and Opus (seen on VS Code
  1.150 for macOS). The player now asks the client what it decodes and makes the copy in a format it plays:
  VP9 + Opus where available, otherwise VP8 + Vorbis. A `.webm` the client cannot decode is converted too, and if
  a copy still does not play, it is remade as VP8 + Vorbis by itself.
- VP8 copies are made about 60 times faster: libvpx's VP8 encoder, given no thread count, spent ~15× the CPU.
  A 30-second 1080×1920 film now takes about 4 s instead of minutes.
- Closing a tab while its copy is being made no longer logs an error; the copy still finishes for next time.

### Added

- A waveform under the player: the outline of the sound, the played part filled in, and a playhead. Click or drag
  on it to seek. It is read from the original file in the background and shown once ready.
- A–B loop: press <kbd>A</kbd> at the start of a part and <kbd>B</kbd> at its end, and it repeats until
  <kbd>Esc</kbd>. The part is shaded on the waveform. For reviewing one line of a film.

## [1.4.0] - 2026-12-10

### Added
- Keyboard controls in the player: <kbd>Space</kbd>/<kbd>K</kbd> play/pause, <kbd>←</kbd>/<kbd>→</kbd> 5 s,
  <kbd>J</kbd>/<kbd>L</kbd> 10 s, <kbd>,</kbd>/<kbd>.</kbd> one frame, <kbd>0</kbd>–<kbd>9</kbd> jump to 0–90 %,
  <kbd>↑</kbd>/<kbd>↓</kbd> volume, <kbd>M</kbd> mute, <kbd>[</kbd>/<kbd>]</kbd> speed, <kbd>\</kbd> normal speed,
  <kbd>R</kbd> loop, <kbd>F</kbd> full screen.
- Window in window: *Picture in picture* (<kbd>P</kbd>) floats the film above every app where the client allows it;
  otherwise, and with *Floating window* (<kbd>O</kbd>), the player moves into its own VS Code window kept always on
  top (VS Code 1.86+). Also the command *Play with Sound: Move Player to a Floating Window*.
- An info strip under the player describes the original file: resolution, frame rate, video and audio codecs,
  sample rate and channels, length, size and bit rate, or that it has no sound track.
- Files resume where you left them (not in the first or last 5 seconds); a changed file starts from the beginning.
  The last 200 files are remembered.
- *Save frame* (<kbd>S</kbd>) writes the current frame of the original file as a full-resolution PNG next to it,
  named by its time (`film.frame-00-12.346.png`).
- *Safe areas* (<kbd>G</kbd>) for vertical 9:16 films: shades what a phone app's own interface covers and outlines
  the area where text stays readable. *Story* is measured from iPhone 16 Pro screenshots of Instagram Stories;
  *Reels / Shorts* is marked as an estimate.

## [1.3.0] - 2026-12-10

First public release.

### Added
- A loopback stream fallback: when the webview cannot stream the file (seen in Remote - SSH as player error
  code 4), the file is served from `127.0.0.1` with byte ranges, under a random token, and forwarded by VS Code.
- An in-memory fallback for files up to 300 MB, after the two streaming routes.
- When every route fails, the log reports which formats the client decodes and what each route returned.
- Settings for the ffmpeg and ffprobe paths, an optional systemd slice, and the cache limits.
- Commands: *Clear Converted Copies* and *Show Log*.
- The player follows the VS Code colour theme.

### Changed
- The player script and style are separate files, loaded under a strict Content Security Policy.

## [1.2.0] - 2026-12-10

### Added
- After a player error, the page logs a diagnosis and retries from an in-memory copy.

## [1.1.0] - 2026-12-10

### Added
- `.webm`, `.mp3`, `.wav`, `.ogg`, `.opus` and `.flac` open in the player and play directly, without conversion.
- Errors show on the page and in the *Play with Sound* output channel, instead of a blank page.
- Explorer context menu: *Open with Play with Sound*.

## [1.0.0] - 2026-12-10

### Added
- A custom editor for `.mp4`, `.mov`, `.m4v`, `.mkv`, `.avi`, `.m4a` and `.aac` that plays a VP9/Opus WebM copy
  made with ffmpeg, once per file version, with conversion progress and a self-pruning cache.

[1.4.0]: https://github.com/Chistara/vscode-play-with-sound/releases/tag/v1.4.0
[1.3.0]: https://github.com/Chistara/vscode-play-with-sound/releases/tag/v1.3.0

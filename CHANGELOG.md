# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- The VP8 + Vorbis copy also works with an ffmpeg built without libvorbis, such as Homebrew's current one.

## [2.0.1] - 2026-12-10

### Changed

- **One player, inside VS Code or in your browser.** The editor tab plays the file itself; *↗ Original in browser*
  (<kbd>W</kbd>) opens the same player in your own browser, which plays the original at full quality with hardware
  decoding.
- **Plays inside VS Code even when its player lacks the codec.** VS Code's player has H.264 but no AAC, and some
  builds have no VP9 or Opus. The player checks the file's codecs against what it decodes and plays the original
  when it can. Otherwise it plays a copy that **keeps the H.264 picture untouched and swaps only the sound to MP3**
  (about a second for a short film; other video is turned into H.264 first), then falls back to VP8 + Vorbis, each
  tried as a file and then from memory. Reopening the file is instant.
- Every step the player takes is written to the *Play with Sound* output channel, with the extension's version.

### Added

- **A Play with Sound side panel**, with its own icon in the Activity Bar: a player for the chosen file, the
  **history** of what you played and how far (click to continue, ↗ for the browser, reveal, remove), and the
  choice of where media opens. Drag it to the right-hand side bar to keep it beside your editor. Right-click a
  media file → *Play in Side Panel*, or set `playWithSound.playIn` to `panel` to open every media file there.
- A waveform under the player: click or drag on it to seek.
- A–B loop: <kbd>A</kbd> marks the start of a part, <kbd>B</kbd> its end, and it repeats until <kbd>Esc</kbd>.
- <kbd>?</kbd> lists every key.
- `playWithSound.playIn` (`vscode`, `panel` or `browser`), and `Play with Sound: Copy Player Link`.

### Removed

- The floating VS Code window (picture in picture does the same), the cache size settings (copies are kept 7 days,
  up to 3 GB) and *Clear Converted Copies*.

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

[2.0.1]: https://github.com/Chistara/vscode-play-with-sound/releases/tag/v2.0.1
[1.4.0]: https://github.com/Chistara/vscode-play-with-sound/releases/tag/v1.4.0
[1.3.0]: https://github.com/Chistara/vscode-play-with-sound/releases/tag/v1.3.0

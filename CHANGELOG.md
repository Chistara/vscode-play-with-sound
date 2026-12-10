# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-10

A new design: the original file plays in your own browser, and nothing is converted.

### Changed

- **Media plays in your browser, at full quality.** VS Code's player lacks the licensed decoders (H.264, AAC, and
  on some builds VP9 and Opus), so every film had to be converted, which cost time and quality. Your browser has
  those decoders in hardware. Opening a media file now serves the original to a player page in your browser,
  through a private loopback server that VS Code forwards in remote windows. Playback starts at once and seeks
  anywhere.
- The VS Code tab is now a small card: what the file is, *Play in browser* and *Copy link*.
- The player page keeps every review tool: keyboard shortcuts, frame stepping, speeds, A–B loop, waveform, saving
  frames, phone safe areas, picture in picture and resuming. <kbd>?</kbd> lists the keys.

### Added

- A waveform under the player: click or drag on it to seek.
- A–B loop: <kbd>A</kbd> marks the start of a part, <kbd>B</kbd> its end, and it repeats until <kbd>Esc</kbd>.
- `Play with Sound: Copy Player Link`, and the `playWithSound.openAutomatically` setting.

### Removed

- Conversion and its cache: the settings `playWithSound.systemdSlice`, `playWithSound.cache.maxDays` and
  `playWithSound.cache.maxSizeGB`, and the command *Clear Converted Copies*. Version 1's copies in
  `~/.cache/play-with-sound` are deleted on first start.
- The floating VS Code window: picture in picture in the browser does the same, over every app.
- ffmpeg is no longer needed to play anything; it is used only for the waveform, file details and saved frames.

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

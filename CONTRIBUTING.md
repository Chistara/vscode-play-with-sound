# Contributing

Thanks for helping make media in VS Code just work. Bug reports, fixes and tests are welcome as ordinary issues
and pull requests.

## Reporting a playback problem

Please include:

- your VS Code version and how you connect (local, Remote - SSH, WSL, container, Codespaces, vscode.dev);
- the output of `ffmpeg -version` (first line) on the machine where the files are;
- the lines from **Play with Sound: Show Log** for the file, especially the `diagnose:` line.

If you can, attach a short sample file that reproduces the problem, or the `ffprobe` output for it.

## Development

Requirements: Node.js 20 or newer, and ffmpeg with `libvpx` and `libopus` for the conversion tests. Without
ffmpeg those tests are skipped.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

To try your changes, open the folder in VS Code and press <kbd>F5</kbd> (*Run Extension*). To build an
installable package, run `npm run package`, then install the `.vsix` with *Extensions: Install from VSIX…*.

## Pull requests

- Keep each change focused, and add or update a test for the behaviour it changes.
- `npm run typecheck` and `npm test` must pass. CI runs them on Linux, macOS and Windows.
- Add a line under a new version heading in `CHANGELOG.md` for any user-visible change.

## Releasing (maintainers)

1. Bump `version` in `package.json` and add its section to `CHANGELOG.md`.
2. Commit, then tag the commit `vX.Y.Z` and push the tag.
3. The *Release* workflow tests and packages the extension, publishes it to the Visual Studio Marketplace and Open VSX
   (when the `VSCE_PAT` and `OVSX_PAT` repository secrets are set), and publishes a GitHub release with the `.vsix`
   attached.

# Elsehost Desktop

> It's like localhost, just somewhere else.

Elsehost runs your projects on another machine (a home server, a VPS, a
spare PC) while you keep editing locally. Code syncs both ways and the
project's ports open on `localhost`. Projects don't need to be dockerized:
Elsehost detects how a project runs and writes it down in `elsehost.yaml`, a
manifest the project's developers own and edit: scripts to run (each wrapped
in its own container), images, Dockerfiles, dependencies, and hooks.

This repository is the desktop app for macOS, Windows, and Linux. It drives
the Elsehost runtime (the `eh` CLI, from `rocketbyte/offload-runtime`), which is
bundled with the app.

## Features

- **Projects**: add any project folder, pick a host, and start or stop it.
  See its status, forwarded `localhost` links, containers, and logs.
- **Manifests**: projects run from `elsehost.yaml` (projects created before
  the rename keep their `offload.yml`, which still works). When a folder doesn't
  have one, Elsehost detects the project (Compose files; Nx, Turborepo, and
  npm, pnpm, or Yarn workspaces; Node.js, Python, Go, Ruby, and Rust apps;
  and the databases they use) and creates it, marking guesses to check.
  "How it runs" shows the services, their ports and dependencies, the hooks,
  and any problems in the file with their line numbers. "Edit elsehost.yaml"
  opens it in your editor, and Elsehost reads it again when you come back.
  "Eject" turns the services into a `compose.yaml` you maintain.
- **Hosts**: save the servers you run on (from `~/.ssh/config` or
  `user@host`). Each host shows connection health and latency, OS, CPU,
  memory, disk, GPUs, uptime, and every container with its ports and live
  usage.
- **Status bar**: the selected host's health and live CPU, RAM, disk, and
  container counts, always visible.
- **Containers**: every container across all hosts, searchable, with streamed
  logs.
- **Command line**: the app puts the `eh` command on your PATH (also as
  `elsehost`, and as `offload`, its name before the rename), so
  everything it does also works from a terminal, and what you do there
  shows up in the app. The CLI can also be installed on its own from
  [rocketbyte/offload-releases](https://github.com/rocketbyte/offload-releases).

## Development

Requirements: Node.js 22+ and a runtime build (CLI + agent bundle).

```sh
npm install
npm run runtime   # copies ../offload-runtime/build into resources/runtime/<os>-<arch>
npm run dev       # starts the app with hot reload
```

Set `ELSEHOST_RUNTIME_DIR` to use runtime binaries from somewhere else. The CLI
and agent bundle must come from the same build: their versions must match
exactly.

| Command             | Purpose                                        |
| ------------------- | ---------------------------------------------- |
| `npm run typecheck` | Type-check the main, preload, and renderer code |
| `npm test`          | Unit tests for shared logic and parsing         |
| `npm run build`     | Type-check and bundle into `out/`               |
| `npm run dist:mac`  | Build installers (also `dist:win`, `dist:linux`) |

## Architecture

```
src/
  main/       Electron main process: window, IPC, state, runtime, polling
  preload/    The only bridge to the renderer (window.elsehost)
  renderer/   React UI
  shared/     Types and pure helpers used by all three
```

- **Runtime contract.** The app reads the runtime's JSON output
  (`eh inspect --json`, `eh doctor --json`,
  `eh up --dry-run --json`). The types in `src/shared/types.ts` mirror
  it. The runtime only adds fields to that format, never renames or removes
  them.
- **State.** Saved hosts, projects, and settings live in `state.json` in the
  per-user app data directory. Writes are debounced and atomic, the file is
  validated with zod on load, and it's versioned for migrations. A corrupt
  file is moved aside, not deleted. No secrets are stored: SSH keys stay with
  `ssh`.
- **Live status.** Hosts are inspected in one SSH round trip per poll. Polling
  pauses while the window is hidden, never overlaps, and backs off for offline
  hosts. Log lines are batched before they reach the renderer.
- **Running projects keep running** when the app quits. Their sync and
  forwarding sessions belong to the runtime's background daemon.

## Security

- The renderer is sandboxed with `contextIsolation`, no Node integration, and
  a strict Content Security Policy. It's served from a custom `app://` scheme,
  not `file://`.
- Every IPC handler checks the sender's origin and validates its arguments.
- Navigation, new windows, webviews, and permission requests are denied.
  External links open in the browser, and only for `http(s)` URLs.
- Processes are started with argument arrays, never a shell. SSH targets and
  container names are validated so they can't be read as options.
- Packaged builds turn on Electron fuses: no `ELECTRON_RUN_AS_NODE`,
  `NODE_OPTIONS`, or inspector flags, and asar integrity validation.
- DevTools are disabled in packaged builds.

## Releases and updates

`electron-builder.yml` defines the installers: DMG and ZIP for macOS (hardened
runtime, notarized), NSIS for Windows, and AppImage and deb for Linux, each for
x64 and arm64. Updates come from `electron-updater`, which downloads in the
background and installs on quit.

The runtime bundled into installers is pinned in `package.json`
(`elsehost.runtimeVersion`). Release builds download that runtime release for
each platform and architecture from the public
[rocketbyte/offload-releases](https://github.com/rocketbyte/offload-releases)
repository and verify it against the release's `SHA256SUMS`
(`npm run runtime:release`).

To release:

1. Release the runtime first if needed (see `BUILDING.md` in
   offload-runtime), then set `elsehost.runtimeVersion` to it.
2. Bump `version` in `package.json`, commit, and push a matching tag, for
   example `git tag v0.2.0 && git push origin v0.2.0`.
3. `.github/workflows/release.yml` builds and signs the installers on macOS,
   Windows, and Linux and uploads them to a draft release in the public
   [rocketbyte/elsehost-releases](https://github.com/rocketbyte/elsehost-releases)
   repository, which holds only binaries. Review the draft, then publish it;
   installed apps pick up the update from there.

Signing is skipped, with a warning, until these repository secrets are set:

| Secret | Purpose |
| --- | --- |
| `RELEASES_PUBLISH_TOKEN` | Write access to elsehost-releases (required to publish) |
| `MAC_CERTIFICATE_P12_BASE64`, `MAC_CERTIFICATE_PASSWORD` | Developer ID Application certificate |
| `APPLE_API_KEY_P8_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | App Store Connect API key for notarization |
| `WIN_CERTIFICATE_P12_BASE64`, `WIN_CERTIFICATE_PASSWORD` | Windows code signing certificate |

Running the workflow manually builds unsigned installers without publishing;
tick "upload" to get them as a one-day workflow artifact.

Copyright © 2026 RocketByte. All rights reserved. Proprietary and
confidential.

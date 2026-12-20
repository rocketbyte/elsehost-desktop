# Distributing Elsehost

How Elsehost gets from source code to users' computers, what to set up once,
how to ship each release, and what to finish before selling it.

## How the pieces fit

```
rocketbyte/offload-runtime  (private)        rocketbyte/elsehost-desktop  (private)
  tag vX.Y.Z                                   tag vA.B.C
     │ release.yml (macOS, ~5 min)                │ release.yml
     ▼                                            ▼
  CLI + agent bundles for 6 platforms     ──►  installers bundle the pinned runtime
  + SHA256SUMS + install.sh/.ps1                (checksums verified), signed
     │                                            │
     ▼                                            ▼
rocketbyte/offload-releases  (public)       rocketbyte/elsehost-releases  (public)
  people install the CLI on its own:          draft release ── you publish ──►
  curl -fsSL …/install.sh | sh                  users download, apps auto-update
```

- **Runtime** (`eh` CLI + agents) is versioned and released on its own.
  Each release is published to the public `rocketbyte/offload-releases`
  repository, so the CLI can be installed without the app, and the desktop
  app bundles the same files. The desktop app pins one runtime version in
  `package.json` (`elsehost.runtimeVersion`). The CLI and agent versions
  must match exactly, so they always ship together in one bundle.
- **The desktop app puts `eh` on the PATH.** At its first start (and
  after updates) it installs its runtime where the standalone installer
  does (`~/.local/share/offload/<version>` linked from `~/.local/bin/eh`,
  `elsehost` and `offload`; `%LOCALAPPDATA%\Programs\offload` on Windows).
  `offload`, the name from before the rename, is the one the app keeps track
  of; `eh` and `elsehost` are left alone when another program has them.
  Whichever installs the newer version owns the command, and the app uses
  the newest runtime of the same channel, so the app and the terminal share
  one background daemon and see the same projects. Settings → Command line
  shows the state and fixes conflicts (such as a binary copied by hand).
- **Desktop installers** are published to the public
  `rocketbyte/elsehost-releases` repository. Installed apps check it for
  updates without credentials. Source code never leaves the private repos.
- Every desktop release starts as a **draft**. Nothing reaches users until
  you publish the draft.

## One-time setup

### Done

- [x] Release workflows in both repositories.
- [x] Public `rocketbyte/elsehost-releases` repository.
- [x] `RELEASES_PUBLISH_TOKEN` secret (desktop repository).
- [x] Runtime `v0.19.0` released.
- [x] Public `rocketbyte/offload-releases` repository for the CLI.
- [ ] `CLI_RELEASES_TOKEN` secret in `rocketbyte/offload-runtime`: a
      fine-grained token with Contents: read and write on
      `rocketbyte/offload-releases`. Until it's set, runtime releases skip
      the public release (with a warning), and the desktop release can't
      find its runtime. `RUNTIME_RELEASES_TOKEN` is no longer used and can
      be deleted.

### Keeping GitHub Actions within budget

The organization's included Actions minutes and artifact storage are
shared by every private repository. When they run out with a $0 spending
limit, every job fails with "The job was not started because recent
account payments have failed or your spending limit needs to be
increased". To keep usage low:

- Pull requests run CI on Linux only; pushes to the main branch run all
  three platforms (macOS minutes cost 10x, Windows 2x).
- Releases publish straight to GitHub releases (which don't count against
  storage). Workflow artifacts are only uploaded from manual runs that ask
  for them, and expire after a day.
- A pull request's caches are deleted when it closes.
- Check usage at Organization settings → Billing and plans → Usage.

### macOS signing and notarization (required for public distribution)

Without these, macOS refuses to open the app ("can't be opened because Apple
cannot check it for malicious software").

1. Join the [Apple Developer Program](https://developer.apple.com/programs/)
   ($99/year), ideally as an organization (RocketByte). An organization
   account needs a D-U-N-S number and shows the company name to users.
2. Create a **Developer ID Application** certificate:
   - On a Mac, open Keychain Access → Certificate Assistant → *Request a
     Certificate From a Certificate Authority*, and save the request to disk.
   - At developer.apple.com → Certificates → **+** → *Developer ID
     Application*, upload the request, and download the certificate.
   - Double-click it to add it to your keychain, then export it (with its
     private key) from *My Certificates* as a `.p12` with a strong password.
3. Create an App Store Connect API key for notarization: App Store Connect →
   Users and Access → Integrations → App Store Connect API → **+** (role:
   Developer). Download the `.p8` file (it can be downloaded only once) and
   note the **Key ID** and **Issuer ID**.
4. Add the secrets to `rocketbyte/elsehost-desktop`:

   ```sh
   base64 -i DeveloperID.p12 | gh secret set MAC_CERTIFICATE_P12_BASE64 --repo rocketbyte/elsehost-desktop
   gh secret set MAC_CERTIFICATE_PASSWORD --repo rocketbyte/elsehost-desktop
   base64 -i AuthKey_XXXXXXXXXX.p8 | gh secret set APPLE_API_KEY_P8_BASE64 --repo rocketbyte/elsehost-desktop
   gh secret set APPLE_API_KEY_ID --repo rocketbyte/elsehost-desktop
   gh secret set APPLE_API_ISSUER --repo rocketbyte/elsehost-desktop
   ```

5. Optional: to sign the standalone runtime CLI too, add
   `MACOS_CERTIFICATE_P12_BASE64`, `MACOS_CERTIFICATE_PASSWORD`, and
   `MACOS_CODESIGN_IDENTITY` (for example
   `Developer ID Application: RocketByte (TEAMID)`) to
   `rocketbyte/offload-runtime`. The desktop app doesn't need this: the
   installer signs the bundled runtime along with the app.

Delete the `.p12` and `.p8` files from disk afterwards, and keep backups in
a password manager.

### Windows signing (strongly recommended)

Unsigned installers trigger a SmartScreen "Windows protected your PC"
warning that most users won't click through.

- Since 2023, new OV and EV certificates must live on a hardware token or
  cloud HSM, so they can't be exported as a `.pfx` for CI. The practical
  option is **Azure Artifact Signing** (formerly Trusted Signing, about
  $10/month). It works in CI and builds SmartScreen reputation. Identity
  validation for an organization can take a few days.
- The workflow currently supports a `.pfx` (`WIN_CERTIFICATE_P12_BASE64`,
  `WIN_CERTIFICATE_PASSWORD`). If you choose Azure Artifact Signing, the
  workflow needs a small change to use electron-builder's `azureSignOptions`
  with the Azure credentials as secrets.

### Linux

Nothing to buy. AppImage and `.deb` packages are built unsigned, which is
normal for Linux. Users may need `chmod +x` on the AppImage.

## Shipping a release

### 1. Release the runtime (only when it changed)

```sh
cd offload-runtime
# Set VersionTag = "" in pkg/mutagen/version.go (keep Major/Minor/Patch),
# open a PR, and merge it.
git checkout master && git pull
git tag -a v0.20.0 -m "v0.20.0" && git push origin v0.20.0
```

- The workflow refuses tags that don't match `pkg/mutagen/version.go` and
  never releases `-dev` versions.
- It takes about 5 minutes on a macOS runner and publishes both the
  private and the public (`offload-releases`) release automatically.
- Afterwards, move `master` back to development (for example
  `0.20.0-dev`) in a follow-up PR.

### 2. Release the desktop app

```sh
cd elsehost-desktop
# In package.json: bump "version", and set "elsehost.runtimeVersion" if the
# runtime changed. Open a PR and merge it.
git checkout main && git pull
git tag -a v0.2.0 -m "v0.2.0" && git push origin v0.2.0
```

- The tag must equal `package.json`'s `version` (with a `v`).
- The workflow builds macOS (DMG + ZIP), Windows (NSIS), and Linux
  (AppImage + deb) for x64 and arm64. It signs whatever credentials allow and
  uploads everything, plus the `latest*.yml` update files, to a **draft**
  release in `rocketbyte/elsehost-releases`.

### 3. Check the draft, then publish

Before publishing:

- [ ] Download the installer for your platform from the draft and install it.
- [ ] macOS: `spctl -a -vv /Applications/Elsehost.app` should say
      `accepted` and `source=Notarized Developer ID`.
- [ ] Windows: the installer's Properties → Digital Signatures shows
      RocketByte.
- [ ] Open the app: Settings shows the expected runtime version, a saved
      host connects, and a project starts and stops.
- [ ] The draft has `latest.yml`, `latest-mac.yml`, and
      `latest-linux.yml`. Auto-update needs them.
- [ ] Write release notes (what's new, fixes, known issues).

Then click **Publish release**. Installed apps find the update within four
hours (or at next launch), download it in the background, and install it
when the user quits.

### Rolling back

Auto-update only moves forward. If a release is bad:

1. Mark it as a pre-release or delete it in `elsehost-releases`, so new
   downloads and update checks stop getting it.
2. Ship the fix as a **higher** version (for example `v0.2.1`). Users on the
   bad version update to it normally.

## Versioning rules

- Use semantic versioning. Desktop and runtime versions are independent.
- The runtime CLI and its agents must be the same version. Never mix
  bundles from different builds.
- Installers carry agents only for the server platforms listed in
  `package.json` (`elsehost.agentPlatforms`: Linux, macOS, Windows, and
  FreeBSD on x64 and arm64). That keeps the agent bundle at about 22 MB
  instead of over 100 MB. To support another server platform, add it there.
- When the runtime changes the `--json` output, only **add** fields. Older
  desktop apps must keep working with newer runtimes.
- Changing the runtime's data directory, daemon socket, or project file
  format is a breaking change. Plan a migration and a major or minor bump.

## Getting it to users

1. **Website** (`elsehost.dev`): a landing page with a Download button that
   detects the visitor's OS and links to
   `https://github.com/rocketbyte/elsehost-releases/releases/latest`.
   Register the domains first (elsehost.com and elsehost.dev were available
   when the name was chosen).
2. **Homebrew** (macOS developers expect it): a cask in a
   `rocketbyte/homebrew-tap` repository, so users can run
   `brew install --cask rocketbyte/tap/elsehost`.
3. **winget** (Windows): submit a manifest to `microsoft/winget-pkgs` once
   installers are signed.
4. **Linux**: offer the AppImage and `.deb` downloads. Add an apt repository
   later if demand justifies it.

## Before selling it

- [ ] **Signing** on macOS and Windows (above). This is non-negotiable for
      paying customers.
- [ ] **Licensing**: the free tier (one running project) and Pro
      ($12/month) aren't enforced yet. Planned approach: signed license
      tokens checked by the runtime, plus signed per-project-start tickets
      from a license server.
- [ ] **Payments**: a merchant of record (Paddle or Lemon Squeezy) handles
      checkout, VAT and sales tax, invoices, and refunds.
- [ ] **Legal documents**: an EULA (shown at first launch or linked from
      the download page), terms of service, a privacy policy (state what the
      app collects; today it collects nothing), and a refund policy.
- [x] **Open-source notices**: the runtime is based on Mutagen (MIT,
      Copyright Docker, Inc.) and other MIT, BSD, and Apache libraries, and
      the app ships React, Electron, Chromium, and others. Their licenses
      require shipping their notices. Settings → About → Open-source
      licenses shows the app's (collected at build time from what ships),
      the runtime's (`eh legal`), and Electron's and Chromium's.
- [ ] **Trademark**: search and file "Elsehost" in your main markets
      (USPTO, EUIPO) before spending on marketing.
- [ ] **Company**: confirm the legal entity name in the copyright and license
      files ("RocketByte"), and that it matches the Apple and Windows signing
      identities.
- [ ] **Support**: a support email or contact form, and a place for bug
      reports (the releases repository's issues can serve this).
- [ ] **Crash reporting** (optional, opt-in): add only after updating the
      privacy policy.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Every job fails with "The job was not started because recent account payments have failed…" | The organization ran out of included Actions usage. Fix the payment method or raise the spending limit in Billing and plans; see "Keeping GitHub Actions within budget". |
| Desktop release fails at "Check the tag and the runtime release" | Publish `elsehost.runtimeVersion` from `package.json` first: is it in `rocketbyte/offload-releases`? Was `CLI_RELEASES_TOKEN` set when the runtime was released? |
| "client/daemon version mismatch" in the terminal | The terminal's `eh` and the running daemon are different versions. Settings → Command line in the app fixes it, or run the installer again. |
| Two drafts appear for one tag | The "Create draft release" job must succeed before the builds start. Delete the extra draft and re-run the failed jobs. |
| Desktop release fails to upload | `RELEASES_PUBLISH_TOKEN` needs Contents: write on `elsehost-releases` and must not be expired. |
| "skipped macOS notarization" in logs | The `APPLE_API_*` secrets are missing. The app is signed but not notarized, so Gatekeeper will still warn. |
| macOS says the app is damaged | It's unsigned or was modified after signing. Install a signed, notarized build. |
| Runtime release fails on the version check | The tag must equal `v` + `pkg/mutagen/version.go`'s version, with an empty `VersionTag`. |
| Users don't get the update | Was the draft published? Are the `latest*.yml` files attached? Is the new version higher than theirs? |
| Tokens expire | Fine-grained tokens expire. Set a calendar reminder, then rotate with `gh secret set`. |

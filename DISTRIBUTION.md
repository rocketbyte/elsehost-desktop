# Distributing Elsehost

How Elsehost gets from source code to users' computers, what to set up once,
how to ship each release, and what to finish before selling it.

## How the pieces fit

```
rocketbyte/offload-runtime  (private)     rocketbyte/elsehost-desktop  (private)
  tag vX.Y.Z                                tag vA.B.C
     │ release.yml                             │ release.yml
     ▼                                         ▼
  GitHub release: CLI + agent bundles   ──►  installers bundle the pinned runtime
  for every platform + SHA256SUMS            (checksums verified), signed
                                               │
                                               ▼
                                 rocketbyte/elsehost-releases  (public, binaries only)
                                   draft release ── you publish ──► users download,
                                                                     apps auto-update
```

- **Runtime** (`offload` CLI + agents) is versioned and released on its own.
  The desktop app pins one runtime version in `package.json`
  (`elsehost.runtimeVersion`). The CLI and agent versions must match
  exactly, so they always ship together in one bundle.
- **Desktop installers** are published to the public
  `rocketbyte/elsehost-releases` repository. Installed apps check it for
  updates without credentials. Source code never leaves the private repos.
- Every release starts as a **draft**. Nothing reaches users until you
  publish the draft.

## One-time setup

### Done

- [x] Release workflows in both repositories.
- [x] Public `rocketbyte/elsehost-releases` repository.
- [x] `RUNTIME_RELEASES_TOKEN` and `RELEASES_PUBLISH_TOKEN` secrets.
- [x] Runtime `v0.19.0` released.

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
git tag -a v0.19.1 -m "v0.19.1" && git push origin v0.19.1
```

- The workflow refuses tags that don't match `pkg/mutagen/version.go` and
  never releases `-dev` versions.
- It takes about 15 to 25 minutes on a macOS runner and publishes the GitHub
  release automatically.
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
- [ ] **Open-source notices**: the runtime is based on Mutagen (MIT,
      Copyright Docker, Inc.) and other MIT, BSD, and Apache libraries.
      Their licenses require shipping their notices. `offload legal` prints
      them; also show them in the app (Settings → About) or include a
      `THIRD_PARTY_NOTICES` file with the installers.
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
| Desktop release fails at "Fetch the pinned runtime" | Is `elsehost.runtimeVersion` in `package.json` a published runtime release? Has `RUNTIME_RELEASES_TOKEN` expired? |
| Two drafts appear for one tag | The "Create draft release" job must succeed before the builds start. Delete the extra draft and re-run the failed jobs. |
| Desktop release fails to upload | `RELEASES_PUBLISH_TOKEN` needs Contents: write on `elsehost-releases` and must not be expired. |
| "skipped macOS notarization" in logs | The `APPLE_API_*` secrets are missing. The app is signed but not notarized, so Gatekeeper will still warn. |
| macOS says the app is damaged | It's unsigned or was modified after signing. Install a signed, notarized build. |
| Runtime release fails on the version check | The tag must equal `v` + `pkg/mutagen/version.go`'s version, with an empty `VersionTag`. |
| Users don't get the update | Was the draft published? Are the `latest*.yml` files attached? Is the new version higher than theirs? |
| Tokens expire | Fine-grained tokens expire. Set a calendar reminder, then rotate with `gh secret set`. |

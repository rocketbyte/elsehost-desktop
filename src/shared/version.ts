// Runtime versions. Pure and dependency-free.
//
// Release and development builds of the runtime keep separate data folders
// and background daemons (~/.offload and ~/.offload-dev), so they can't share
// projects' sync and forwarding sessions. A version's channel says which one
// it uses.

export interface Version {
  major: number
  minor: number
  patch: number
  /** The pre-release tag, such as "dev" or "beta1", or "". */
  tag: string
}

export type Channel = 'release' | 'dev'

/** Parses "0.20.0", "v0.20.0-beta1", or `offload version` output. */
export function parseVersion(text: string | undefined): Version | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(text ?? '')
  if (!match) return undefined
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), tag: match[4] ?? '' }
}

export function formatVersion(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}${version.tag ? `-${version.tag}` : ''}`
}

export function channelOf(version: Version): Channel {
  return version.tag === 'dev' ? 'dev' : 'release'
}

/** Orders versions by semantic versioning: a pre-release sorts before its release. */
export function compareVersions(a: Version, b: Version): number {
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    (a.tag === b.tag ? 0 : !a.tag ? 1 : !b.tag ? -1 : a.tag < b.tag ? -1 : 1)
  )
}

/**
 * Whether a runtime can stand in for the app's own: it shares the channel
 * (and so the daemon) and the major version, and is at least as new. The
 * runtime only adds to its JSON output, so newer runtimes keep working with
 * older apps.
 */
export function canReplace(candidate: Version, own: Version): boolean {
  return channelOf(candidate) === channelOf(own) && candidate.major === own.major && compareVersions(candidate, own) >= 0
}

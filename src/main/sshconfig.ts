// Reads concrete host aliases from OpenSSH client configuration so users can
// pick a server instead of typing it. Wildcard patterns are skipped. This
// module only uses Node APIs so it can be unit tested without Electron.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { ALIAS_PREFIX } from '@shared/logic'

export interface ParsedHost {
  alias: string
  hostName?: string
  user?: string
}

/** Parses ssh_config text. Include directives are returned separately. */
export function parseSshConfig(text: string): { hosts: ParsedHost[]; includes: string[] } {
  const hosts: ParsedHost[] = []
  const includes: string[] = []
  let current: ParsedHost[] = []

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(\S+?)\s*(?:=\s*|\s+)(.*)$/.exec(line)
    if (!match) continue
    const keyword = match[1]!.toLowerCase()
    const value = match[2]!.trim().replace(/^"(.*)"$/, '$1')

    if (keyword === 'host') {
      current = value
        .split(/\s+/)
        .filter((alias) => alias && !/[*?!]/.test(alias))
        .map((alias) => ({ alias }))
      hosts.push(...current)
    } else if (keyword === 'match') {
      current = []
    } else if (keyword === 'hostname') {
      for (const host of current) host.hostName ??= value
    } else if (keyword === 'user') {
      for (const host of current) host.user ??= value
    } else if (keyword === 'include') {
      includes.push(...value.split(/\s+/).filter(Boolean))
    }
  }
  return { hosts, includes }
}

/** Reads ~/.ssh/config and plain (non-glob) includes, de-duplicating aliases. */
export async function readSshConfigHosts(home = homedir()): Promise<ParsedHost[]> {
  const sshDir = join(home, '.ssh')
  const seen = new Map<string, ParsedHost>()
  const visited = new Set<string>()

  async function visit(path: string, depth: number): Promise<void> {
    if (depth > 4 || visited.has(path)) return
    visited.add(path)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch {
      return
    }
    const { hosts, includes } = parseSshConfig(text)
    for (const host of hosts) if (!seen.has(host.alias)) seen.set(host.alias, host)
    for (const include of includes) {
      if (/[*?]/.test(include)) continue
      const expanded = include.startsWith('~/') ? join(home, include.slice(2)) : include
      await visit(isAbsolute(expanded) ? expanded : join(sshDir, expanded), depth + 1)
    }
  }

  await visit(join(sshDir, 'config'), 0)
  // Elsehost's own aliases stand for hosts that are already saved.
  return [...seen.values()].filter((h) => !h.alias.startsWith(ALIAS_PREFIX)).sort((a, b) => a.alias.localeCompare(b.alias))
}

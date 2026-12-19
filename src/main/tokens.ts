// Cloudflare credentials, for sharing apps on a custom domain:
//
// - accounts: an API token, with which the runtime creates the project's
//   tunnel, its routes, and DNS records (Cloudflare's recommended setup);
// - tunnels: a tunnel token, for a tunnel whose routes are set in the
//   Cloudflare dashboard.
//
// A token lets whoever holds it change the account or run the tunnel, so it's
// kept encrypted by the operating system (the keychain on macOS, the secret
// service on Linux, DPAPI on Windows), in a file only the user can read. It
// never reaches the renderer: the renderer sees a credential's name, kind,
// and non-secret details (a tunnel's id, an account's domains), and asks for
// it to be used by its id. It's handed to the runtime on standard input,
// never in arguments or environment variables. Without the operating
// system's encryption, tokens aren't saved at all.

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { CloudflareCredential, CloudflareDomain, CredentialKind, SaveCredentialInput } from '@shared/types'

/** Encrypts with the operating system's keys (Electron's safeStorage). */
export interface Cipher {
  available(): boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

const TUNNEL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_TOKEN_LENGTH = 4096
const MAX_TOKENS = 50
const API_TOKEN = /^[A-Za-z0-9_-]{30,256}$/

export const INVALID_API_TOKEN =
  'That isn’t a Cloudflare API token. In the Cloudflare dashboard, open My Profile → API Tokens → Create Token, and give it Account · Cloudflare Tunnel · Edit, Zone · DNS · Edit, and Zone · Zone · Read.'

/** Reads a Cloudflare API token, without echoing what it was given. */
export function parseApiToken(text: string): string {
  const value = text.trim()
  if (!API_TOKEN.test(value)) throw new Error(INVALID_API_TOKEN)
  return value
}

export const INVALID_TOKEN =
  'That isn’t a Cloudflare tunnel token. In the Cloudflare dashboard, open Networks → Tunnels → your tunnel, and copy the command it shows: the token is the long text after --token.'

/**
 * Reads a tunnel token: the token itself, or a command the Cloudflare
 * dashboard offers to copy (the word after --token, or the last word). It
 * mirrors the runtime's share.ParseToken, and never echoes what it was given.
 */
export function parseTunnelToken(text: string): { token: string; tunnelId: string } {
  let value = text.trim()
  const words = value.split(/\s+/)
  if (words.length > 1) {
    value = words[words.length - 1]!
    const flag = words.indexOf('--token')
    if (flag >= 0 && flag + 1 < words.length) value = words[flag + 1]!
  }
  if (!value || value.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9+/_-]+=*$/.test(value)) throw new Error(INVALID_TOKEN)
  let payload: { a?: unknown; t?: unknown; s?: unknown }
  try {
    payload = JSON.parse(Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as typeof payload
  } catch {
    throw new Error(INVALID_TOKEN)
  }
  const tunnelId = typeof payload?.t === 'string' ? payload.t.toLowerCase() : ''
  if (typeof payload?.a !== 'string' || !payload.a || typeof payload.s !== 'string' || !payload.s || !TUNNEL_ID.test(tunnelId)) {
    throw new Error(INVALID_TOKEN)
  }
  return { token: value, tunnelId }
}

const domainSchema = z.object({
  name: z.string().min(1).max(253),
  accountId: z.string().max(64),
  accountName: z.string().max(200),
  tunnels: z.boolean(),
  problem: z.string().max(1000).optional()
})

const credentialSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(64),
  kind: z.enum(['account', 'tunnel']),
  addedAt: z.string(),
  tunnelId: z.string().regex(TUNNEL_ID).optional(),
  domains: z.array(domainSchema).max(500).optional(),
  /** A hash of the token, to tell whether it's saved already. */
  fingerprint: z.string().max(64),
  /** The token, encrypted, in base64. */
  secret: z.string().min(1)
})
type SavedCredential = z.infer<typeof credentialSchema>

const fileSchema = z.object({ version: z.literal(2), credentials: z.array(credentialSchema).max(MAX_TOKENS) })
type CredentialFile = z.infer<typeof fileSchema>

/** Version 1 kept tunnel tokens only. */
const fileV1Schema = z.object({
  version: z.literal(1),
  tokens: z.array(z.object({ id: z.string().uuid(), name: z.string().min(1).max(64), tunnelId: z.string().regex(TUNNEL_ID), addedAt: z.string(), secret: z.string().min(1) })).max(MAX_TOKENS)
})

function fingerprintOf(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 32)
}

function shown({ secret: _, fingerprint: __, ...credential }: SavedCredential): CloudflareCredential {
  return credential
}

export interface RevealedCredential {
  kind: CredentialKind
  name: string
  token: string
}

export class TokenStore {
  private loaded: Promise<CredentialFile> | undefined
  private queue: Promise<unknown> = Promise.resolve()

  private readonly path: string
  private readonly cipher: Cipher

  constructor(path: string, cipher: Cipher) {
    this.path = path
    this.cipher = cipher
  }

  /** Whether tokens can be saved: only with the operating system's encryption. */
  available(): boolean {
    return this.cipher.available()
  }

  async list(): Promise<CloudflareCredential[]> {
    return (await this.read()).credentials.map(shown)
  }

  /**
   * Checks a credential before it's saved: the token's format, and that it's
   * not saved already. Returns the token as it will be used.
   */
  async check(input: SaveCredentialInput): Promise<string> {
    if (!this.available()) throw new Error('This computer can’t keep secrets encrypted, so tokens can’t be saved. Use a quick link instead.')
    const name = input.name.trim()
    if (!name || name.length > 64) throw new Error('Give it a name of up to 64 characters.')
    const token = input.kind === 'account' ? parseApiToken(input.token) : parseTunnelToken(input.token).token
    const file = await this.read()
    this.checkUnique(file, name, token, input.kind === 'tunnel' ? parseTunnelToken(token).tunnelId : undefined)
    return token
  }

  /** Saves a credential; an account's domains come from Cloudflare (see Shares.domains). */
  async save(input: SaveCredentialInput, domains?: CloudflareDomain[]): Promise<CloudflareCredential> {
    const token = await this.check(input)
    const name = input.name.trim()
    if (input.kind === 'account' && !domains) throw new Error('The account’s domains weren’t read.')
    const tunnelId = input.kind === 'tunnel' ? parseTunnelToken(token).tunnelId : undefined
    return this.change((file) => {
      this.checkUnique(file, name, token, tunnelId)
      if (file.credentials.length >= MAX_TOKENS) throw new Error(`Up to ${MAX_TOKENS} accounts and tunnels can be saved.`)
      const saved: SavedCredential = {
        id: randomUUID(),
        name,
        kind: input.kind,
        addedAt: new Date().toISOString(),
        ...(tunnelId ? { tunnelId } : {}),
        ...(input.kind === 'account' ? { domains } : {}),
        fingerprint: fingerprintOf(token),
        secret: this.cipher.encrypt(token).toString('base64')
      }
      file.credentials.push(saved)
      return shown(saved)
    })
  }

  /** Replaces an account's domains. */
  async setDomains(id: string, domains: CloudflareDomain[]): Promise<CloudflareCredential> {
    return this.change((file) => {
      const saved = file.credentials.find((c) => c.id === id && c.kind === 'account')
      if (!saved) throw new Error('That account isn’t saved anymore.')
      saved.domains = domains
      return shown(saved)
    })
  }

  async remove(id: string): Promise<void> {
    await this.change((file) => {
      file.credentials = file.credentials.filter((c) => c.id !== id)
    })
  }

  /** The saved account whose API token can use a Cloudflare account, if any. */
  async accountFor(accountId: string): Promise<CloudflareCredential | undefined> {
    return (await this.list()).find((c) => c.kind === 'account' && c.domains?.some((d) => d.accountId === accountId && d.tunnels))
  }

  /** The token itself, for handing to the runtime. Only the main process calls this. */
  async reveal(id: string): Promise<RevealedCredential> {
    const saved = (await this.read()).credentials.find((c) => c.id === id)
    if (!saved) throw new Error('That Cloudflare account or tunnel isn’t saved anymore. Choose another one.')
    let token: string
    try {
      token = this.cipher.decrypt(Buffer.from(saved.secret, 'base64'))
    } catch {
      throw new Error(`The token for “${saved.name}” can’t be read on this computer anymore. Remove it and add it again.`)
    }
    return { kind: saved.kind, name: saved.name, token }
  }

  private checkUnique(file: CredentialFile, name: string, token: string, tunnelId: string | undefined): void {
    if (file.credentials.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw new Error(`“${name}” is already saved; choose another name.`)
    const fingerprint = fingerprintOf(token)
    const same = file.credentials.find((c) => c.fingerprint === fingerprint || (tunnelId && c.tunnelId === tunnelId))
    if (same) throw new Error(`This token is already saved as “${same.name}”.`)
  }

  private read(): Promise<CredentialFile> {
    this.loaded ??= readFile(this.path, 'utf8').then(
      (text) => {
        let data: unknown
        try {
          data = JSON.parse(text)
        } catch {
          // Not JSON: treated like an invalid file.
        }
        const current = fileSchema.safeParse(data)
        if (current.success) return current.data
        const old = fileV1Schema.safeParse(data)
        if (old.success) return this.upgrade(old.data)
        console.error('The saved Cloudflare tokens are invalid; starting over.')
        return { version: 2 as const, credentials: [] }
      },
      () => ({ version: 2 as const, credentials: [] })
    )
    return this.loaded
  }

  /** Version 1's tunnel tokens become tunnel credentials. */
  private upgrade(file: z.infer<typeof fileV1Schema>): CredentialFile {
    return {
      version: 2,
      credentials: file.tokens.map((token) => {
        let fingerprint = ''
        try {
          fingerprint = fingerprintOf(this.cipher.decrypt(Buffer.from(token.secret, 'base64')))
        } catch {
          // Kept: reveal() explains that it can't be read.
        }
        return { ...token, kind: 'tunnel' as const, fingerprint }
      })
    }
  }

  /** Applies a change and writes the file (atomically, readable only by the user). */
  private change<T>(apply: (file: CredentialFile) => T): Promise<T> {
    const next = this.queue.then(async () => {
      const file = structuredClone(await this.read())
      const result = apply(file)
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.tmp`
      await writeFile(temporary, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.path)
      this.loaded = Promise.resolve(file)
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }
}

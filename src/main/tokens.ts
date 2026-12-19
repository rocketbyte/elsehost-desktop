// Cloudflare tunnel tokens, for sharing apps at the developer's own domain.
//
// A token lets whoever holds it run the tunnel, so it's kept encrypted by the
// operating system (the keychain on macOS, the secret service on Linux, DPAPI
// on Windows), in a file only the user can read. It never reaches the
// renderer: the renderer sees a token's name and tunnel id, and asks for it
// to be used by its id. It's handed to the runtime on standard input, never
// in arguments or environment variables. Without the operating system's
// encryption, tokens aren't saved at all.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { SaveTokenInput, TunnelToken } from '@shared/types'

/** Encrypts with the operating system's keys (Electron's safeStorage). */
export interface Cipher {
  available(): boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

const TUNNEL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_TOKEN_LENGTH = 4096
const MAX_TOKENS = 50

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

const fileSchema = z.object({
  version: z.literal(1),
  tokens: z
    .array(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1).max(64),
        tunnelId: z.string().regex(TUNNEL_ID),
        addedAt: z.string(),
        /** The token, encrypted, in base64. */
        secret: z.string().min(1)
      })
    )
    .max(MAX_TOKENS)
})
type TokenFile = z.infer<typeof fileSchema>

export class TokenStore {
  private loaded: Promise<TokenFile> | undefined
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

  async list(): Promise<TunnelToken[]> {
    const file = await this.read()
    return file.tokens.map(({ secret: _, ...token }) => token)
  }

  async save(input: SaveTokenInput): Promise<TunnelToken> {
    if (!this.available()) throw new Error('This computer can’t keep secrets encrypted, so tokens can’t be saved. Use a quick link instead.')
    const name = input.name.trim()
    if (!name || name.length > 64) throw new Error('Give the tunnel a name of up to 64 characters.')
    const { token, tunnelId } = parseTunnelToken(input.token)
    return this.change((file) => {
      if (file.tokens.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new Error(`A tunnel named “${name}” is already saved.`)
      const same = file.tokens.find((t) => t.tunnelId === tunnelId)
      if (same) throw new Error(`This tunnel is already saved as “${same.name}”.`)
      if (file.tokens.length >= MAX_TOKENS) throw new Error(`Up to ${MAX_TOKENS} tunnels can be saved.`)
      const saved = { id: randomUUID(), name, tunnelId, addedAt: new Date().toISOString(), secret: this.cipher.encrypt(token).toString('base64') }
      file.tokens.push(saved)
      const { secret: _, ...shown } = saved
      return shown
    })
  }

  async remove(id: string): Promise<void> {
    await this.change((file) => {
      file.tokens = file.tokens.filter((t) => t.id !== id)
    })
  }

  /** The token itself, for handing to the runtime. Only the main process calls this. */
  async reveal(id: string): Promise<{ token: string; tunnelId: string; name: string }> {
    const saved = (await this.read()).tokens.find((t) => t.id === id)
    if (!saved) throw new Error('That tunnel isn’t saved anymore. Choose another one.')
    let token: string
    try {
      token = this.cipher.decrypt(Buffer.from(saved.secret, 'base64'))
    } catch {
      throw new Error(`The token for “${saved.name}” can’t be read on this computer anymore. Remove it and add it again.`)
    }
    return { token, tunnelId: saved.tunnelId, name: saved.name }
  }

  private read(): Promise<TokenFile> {
    this.loaded ??= readFile(this.path, 'utf8').then(
      (text) => {
        let parsed: ReturnType<typeof fileSchema.safeParse> | undefined
        try {
          parsed = fileSchema.safeParse(JSON.parse(text))
        } catch {
          // Not JSON: treated like an invalid file.
        }
        if (parsed?.success) return parsed.data
        console.error('The saved tunnel tokens are invalid; starting over.')
        return { version: 1 as const, tokens: [] }
      },
      () => ({ version: 1 as const, tokens: [] })
    )
    return this.loaded
  }

  /** Applies a change and writes the file (atomically, readable only by the user). */
  private change<T>(apply: (file: TokenFile) => T): Promise<T> {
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

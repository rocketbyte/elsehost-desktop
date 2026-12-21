// The developer's Anthropic API key, for configuring projects with their own
// Claude Code. Anthropic asks products that use Claude to authenticate with
// API keys rather than people's Claude subscriptions, so the runtime runs
// Claude Code with this key (see "eh configure").
//
// Like the Cloudflare tokens (tokens.ts), it's kept only when the operating
// system can encrypt it, in a file only the user can read. A saved key never
// reaches the renderer, and it's handed to the runtime on standard input.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { AnthropicKeyStatus } from '@shared/types'
import type { Cipher } from './tokens'

export const INVALID_ANTHROPIC_KEY =
  'That isn’t an Anthropic API key. Create one in the Anthropic Console (Settings → API keys); it starts with sk-ant-.'
export const SUBSCRIPTION_TOKEN =
  'That’s a Claude subscription token, not an API key. Create an API key in the Anthropic Console (Settings → API keys).'

/** Checks a key the way the runtime does, without echoing what it was given. */
export function parseAnthropicKey(text: string): string {
  const key = text.trim()
  if (key.startsWith('sk-ant-oat')) throw new Error(SUBSCRIPTION_TOKEN)
  if (!key.startsWith('sk-ant-') || key.length < 20 || key.length > 512 || !/^[!-~]+$/.test(key)) throw new Error(INVALID_ANTHROPIC_KEY)
  return key
}

const fileSchema = z.object({ version: z.literal(1), addedAt: z.string(), secret: z.string().min(1) })

export class AnthropicKeyStore {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly path: string
  private readonly cipher: Cipher

  constructor(path: string, cipher: Cipher) {
    this.path = path
    this.cipher = cipher
  }

  async status(): Promise<AnthropicKeyStatus> {
    return { saved: Boolean(await this.read()), canSave: this.cipher.available() }
  }

  /** Saves a key, replacing the saved one. */
  async save(text: string): Promise<void> {
    const key = parseAnthropicKey(text)
    if (!this.cipher.available()) throw new Error('This computer can’t keep secrets encrypted, so the key can’t be saved.')
    await this.serial(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.tmp`
      const file = { version: 1, addedAt: new Date().toISOString(), secret: this.cipher.encrypt(key).toString('base64') }
      await writeFile(temporary, JSON.stringify(file), { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.path)
    })
  }

  forget(): Promise<void> {
    return this.serial(() => rm(this.path, { force: true }))
  }

  /** The saved key, for handing to the runtime. Only the main process calls this. */
  async reveal(): Promise<string | undefined> {
    const file = await this.read()
    if (!file) return undefined
    try {
      return parseAnthropicKey(this.cipher.decrypt(Buffer.from(file.secret, 'base64')))
    } catch {
      throw new Error('The saved Anthropic API key can’t be read on this computer anymore. Forget it and enter it again.')
    }
  }

  private async read(): Promise<z.infer<typeof fileSchema> | undefined> {
    await this.queue
    const text = await readFile(this.path, 'utf8').catch(() => undefined)
    if (text === undefined) return undefined
    try {
      const parsed = fileSchema.safeParse(JSON.parse(text))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  private serial(task: () => Promise<unknown>): Promise<void> {
    const next = this.queue.then(task).then(() => undefined)
    this.queue = next.catch(() => undefined)
    return next
  }
}

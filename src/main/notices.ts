// Open-source notices. The licenses of the software Elsehost ships (MIT,
// ISC, BSD, Apache) require their copyright and license notices to come with
// it: the app's own packages (collected at build time, see
// electron.vite.config.ts), the runtime's (from "offload legal"), and
// Electron's and Chromium's (which Electron ships as LICENSES.chromium.html).

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { Notices } from '@shared/types'
import { run } from './runtime'

interface Notice {
  name: string
  version: string
  license: string
  text: string
}

const RULE = '='.repeat(80)

async function readList(target: string): Promise<Notice[]> {
  try {
    return JSON.parse(await readFile(join(app.getAppPath(), 'out', `notices-${target}.json`), 'utf8')) as Notice[]
  } catch {
    return []
  }
}

let cached: Promise<Notices> | undefined

export function readNotices(): Promise<Notices> {
  cached ??= (async () => {
    const seen = new Set<string>()
    const notices = [...(await readList('main')), ...(await readList('renderer'))].filter((notice) => {
      const key = `${notice.name}@${notice.version}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    notices.sort((a, b) => a.name.localeCompare(b.name))
    const appText = notices.length
      ? notices.map((n) => `${n.name} ${n.version} (${n.license})\n\n${n.text || 'No license text was included with this package.'}`).join(`\n\n${RULE}\n\n`)
      : 'The notices are generated when the app is built (npm run build).'
    const legal = await run(['legal'], { timeoutMs: 15_000 }).catch(() => undefined)
    return {
      app: appText,
      runtime: legal?.code === 0 && legal.stdout.trim() ? legal.stdout.trim() : 'The runtime’s notices are unavailable. Run “offload legal” in a terminal to see them.'
    }
  })().catch((error) => {
    cached = undefined
    throw error
  })
  return cached
}

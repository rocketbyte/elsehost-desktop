import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'

interface Notice {
  name: string
  version: string
  license: string
  text: string
}

function readNotice(dir: string): Notice | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license?: string }
    const files = readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file)).sort()
    const text = files.map((file) => readFileSync(join(dir, file), 'utf8').trim()).join('\n\n')
    return { name: pkg.name, version: pkg.version, license: pkg.license ?? 'see text', text }
  } catch {
    return undefined
  }
}

/**
 * Writes out/notices-<target>.json: the license notices of the open-source
 * packages that ship in the app, which their licenses (MIT, ISC, BSD, Apache)
 * require to be included. For the renderer, those are the packages it
 * bundled; for main, the production dependencies electron-builder packs.
 */
function notices(target: 'main' | 'renderer'): Plugin {
  const dirs = new Set<string>()
  return {
    name: 'elsehost-notices',
    apply: 'build',
    generateBundle() {
      for (const id of this.getModuleIds()) {
        const match = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id.replace(/^\0/, ''))
        if (match?.[1]) dirs.add(match[1])
      }
      if (target === 'main') {
        const lock = JSON.parse(readFileSync(resolve('package-lock.json'), 'utf8')) as { packages: Record<string, { dev?: boolean }> }
        for (const [path, entry] of Object.entries(lock.packages)) {
          if (path.startsWith('node_modules/') && !entry.dev) dirs.add(resolve(path))
        }
      }
    },
    closeBundle() {
      const list = [...dirs]
        .map(readNotice)
        .filter((notice): notice is Notice => Boolean(notice))
        .sort((a, b) => a.name.localeCompare(b.name))
      writeFileSync(resolve('out', `notices-${target}.json`), JSON.stringify(list))
    }
  }
}

// Main and preload are bundled as CommonJS: sandboxed preload scripts must be
// CommonJS, and keeping main the same avoids ESM/CJS interop surprises.
export default defineConfig({
  main: {
    build: { outDir: 'out/main' },
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [notices('main')]
  },
  preload: {
    build: { outDir: 'out/preload' },
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    root: 'src/renderer',
    build: { outDir: 'out/renderer' },
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
    plugins: [react(), notices('renderer')]
  }
})

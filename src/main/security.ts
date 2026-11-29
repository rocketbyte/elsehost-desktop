// Process-wide hardening. See https://www.electronjs.org/docs/latest/tutorial/security
//
// - The renderer is served from a custom app:// scheme, not file://.
// - Navigation, new windows, webviews, and permission requests are denied.
// - External links open in the default browser, http(s) only.

import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { app, protocol, session, shell, type IpcMainInvokeEvent } from 'electron'
import { isAppPageUrl } from '@shared/logic'

export const APP_SCHEME = 'app'
export const APP_HOST = 'elsehost'
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`

const DEV_URL = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined

/** The URL the main window loads. */
export function rendererUrl(): string {
  return DEV_URL ?? `${APP_ORIGIN}/index.html`
}

/** Whether a URL belongs to the app's own page. */
export function isTrustedAppUrl(raw: string | undefined): boolean {
  return isAppPageUrl(raw, APP_SCHEME, APP_HOST, DEV_URL)
}

/** Must run before the app is ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json'
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

/** Serves the built renderer from app://elsehost/, refusing path traversal. */
export function registerAppProtocol(): void {
  const root = join(__dirname, '../renderer')
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url)
    const relative = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '')
    const path = join(root, relative || 'index.html')
    if (url.host !== APP_HOST || !(path === root || path.startsWith(root + sep))) {
      return new Response('Not found', { status: 404 })
    }
    try {
      const body = await readFile(path)
      return new Response(body, {
        headers: {
          'content-type': MIME[extname(path)] ?? 'application/octet-stream',
          'content-security-policy': CSP,
          'x-content-type-options': 'nosniff'
        }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

/** Only http(s) URLs may be opened externally. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export function hardenSessions(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedAppUrl(url)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })
}

/** Rejects IPC from anything other than the app's own page. */
export function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedAppUrl(event.senderFrame?.url)) {
    throw new Error('Untrusted IPC sender.')
  }
}

// Opening apps in the default browser. Failures are shown, never swallowed,
// and ports that browsers refuse (such as 6000) aren't opened, which would
// only show a browser error: the developer is told how to reach them instead.

import type { RuntimeForward } from '@shared/types'
import { forwardLabel, isBrowserBlockedPort } from '@shared/ports'
import { api, attempt, toast } from './store'

/** Opens a web address in the default browser, and says so when it can't. */
export function openInBrowser(url: string): void {
  void attempt('Couldn’t open the browser', () => api.openUrl(url))
}

/** Opens a port on this computer, or explains why a browser can't. */
export function openLocalPort(localPort: number, name = `Port ${localPort}`): void {
  if (isBrowserBlockedPort(localPort)) {
    toast(
      'info',
      `Browsers don’t open port ${localPort}`,
      `${name} works at http://localhost:${localPort} from tools like curl or Postman. To open it in a browser, share it on the internet, or give it another port in the project file (elsehost.yaml).`
    )
    return
  }
  openInBrowser(`http://localhost:${localPort}`)
}

/** Opens a forwarded port on this computer. */
export function openForward(forward: RuntimeForward): void {
  openLocalPort(forward.localPort, forwardLabel(forward))
}

/** The port the project's Open button opens: its first one a browser can open. */
export function primaryForward(forwards: readonly RuntimeForward[] | undefined): RuntimeForward | undefined {
  const usable = (forwards ?? []).filter((forward) => forward.url)
  return usable.find((forward) => !isBrowserBlockedPort(forward.localPort)) ?? usable[0]
}

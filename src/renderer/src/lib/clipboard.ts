// Copying text. The page has no clipboard permission, so the main process
// copies it; failures are shown, never swallowed.

import { useState } from 'react'
import { api, attempt } from './store'

/** Copies text, and returns whether it was copied. */
export async function copyText(text: string): Promise<boolean> {
  return (await attempt('Couldn’t copy', () => api.copyText(text).then(() => true))) ?? false
}

/** A copy action that reports "copied" for a moment after it worked. */
export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false)
  const copy = (text: string): void => {
    void copyText(text).then((done) => {
      if (!done) return
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return [copied, copy]
}

// The project file's names. elsehost.yml is the current one; offload.yml is
// its name from before the rename, and the runtime still reads it. The
// order is the runtime's: the first that exists is the project's file.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'

export const PROJECT_FILES = ['elsehost.yml', 'elsehost.yaml', 'offload.yml', 'offload.yaml'] as const

/** The project file in a folder, or undefined when it has none. */
export async function findProjectFile(folder: string): Promise<string | undefined> {
  for (const name of PROJECT_FILES) {
    const path = join(folder, name)
    if ((await stat(path).catch(() => undefined))?.isFile()) return path
  }
  return undefined
}

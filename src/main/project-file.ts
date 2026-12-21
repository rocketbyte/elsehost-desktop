// The project file's and the project folder's names. elsehost.yaml is the
// current file name; offload.yml is its name from before the rename, and the
// runtime still reads it. The order is the runtime's: the first that exists
// is the project's file.
//
// The runtime keeps generated files and this computer's state in
// .elsehost/. A project from before the rename has .offload/ instead until
// the runtime renames it, which it does once the project isn't running.

import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

export const PROJECT_FILES = ['elsehost.yaml', 'elsehost.yml', 'offload.yml', 'offload.yaml'] as const

/** The project's state folder names, current first. */
export const STATE_DIRS = ['.elsehost', '.offload'] as const

/** The project file in a folder, or undefined when it has none. */
export async function findProjectFile(folder: string): Promise<string | undefined> {
  for (const name of PROJECT_FILES) {
    const path = join(folder, name)
    if ((await stat(path).catch(() => undefined))?.isFile()) return path
  }
  return undefined
}

/** The name of a project's state folder: the one it has, or .elsehost. */
export function stateDir(folder: string): string {
  return STATE_DIRS.find((name) => existsSync(join(folder, name))) ?? STATE_DIRS[0]
}

// Watches a project's folder for what the runtime changes, whichever client
// ran it: the lock that marks it running, its activity log, and the files its
// plan comes from. The operating system reports the changes (FSEvents,
// inotify, ReadDirectoryChangesW), so nothing is polled and the app follows a
// project that's started or stopped in a terminal right away.
//
// Only the project folder and its .offload folder are watched, not their
// subfolders, so large projects cost nothing extra.

import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'

export type ProjectChange = 'lock' | 'activity' | 'plan'

/** Files in the project folder, and what a change to each means. */
const ROOT: Record<string, ProjectChange> = {
  'elsehost.yml': 'plan',
  'elsehost.yaml': 'plan',
  // The project file's name before the rename, which is still read.
  'offload.yml': 'plan',
  'offload.yaml': 'plan',
  // A hand-maintained session-format project file is locked next to itself.
  'elsehost.yml.lock': 'lock',
  'elsehost.yaml.lock': 'lock',
  'offload.yml.lock': 'lock',
  'offload.yaml.lock': 'lock',
  '.offload': 'plan'
}

/** Files in .offload, and what a change to each means. */
const GENERATED: Record<string, ProjectChange> = {
  'session.yml.lock': 'lock',
  'activity.log': 'activity',
  'ports.json': 'plan',
  'selection.json': 'plan',
  'session.yml': 'plan'
}

/** Changes in quick succession (such as an atomic write) are merged. */
const SETTLE_MS = 120

export class ProjectWatch {
  private root: FSWatcher | undefined
  private generated: FSWatcher | undefined
  private timers = new Map<ProjectChange, NodeJS.Timeout>()
  private closed = false

  constructor(
    private readonly path: string,
    private readonly onChange: (change: ProjectChange) => void
  ) {
    this.root = this.open(path, ROOT, () => {
      this.root = undefined
    })
    this.watchGenerated()
  }

  close(): void {
    this.closed = true
    this.root?.close()
    this.generated?.close()
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  /** Whether the folder itself is watched; false if it couldn't be (it was moved or deleted). */
  get active(): boolean {
    return Boolean(this.root)
  }

  private watchGenerated(): void {
    this.generated?.close()
    this.generated = undefined
    const dir = join(this.path, '.offload')
    if (!existsSync(dir)) return
    const watcher = this.open(dir, GENERATED, () => {
      if (this.generated === watcher) this.generated = undefined
    })
    this.generated = watcher
  }

  private open(dir: string, files: Record<string, ProjectChange>, onEnd: () => void): FSWatcher | undefined {
    if (this.closed) return undefined
    try {
      const watcher = watch(dir, { persistent: false }, (_event, name) => {
        // Some platforms don't say which file changed; then anything may have.
        const change = name ? files[name.toString()] : 'plan'
        if (change) this.emit(change)
        // .offload appears on the first start and goes on removal; its own
        // watcher is opened again, and its lock may have come or gone.
        if (dir === this.path && (!name || name.toString() === '.offload')) {
          const exists = existsSync(join(this.path, '.offload'))
          if (exists !== Boolean(this.generated)) this.watchGenerated()
          this.emit('lock')
          this.emit('activity')
        }
      })
      watcher.on('error', () => {
        watcher.close()
        onEnd()
      })
      return watcher
    } catch {
      return undefined
    }
  }

  private emit(change: ProjectChange): void {
    if (this.closed || this.timers.has(change)) return
    this.timers.set(
      change,
      setTimeout(() => {
        this.timers.delete(change)
        if (!this.closed) this.onChange(change)
      }, SETTLE_MS)
    )
  }
}

// Starting a project from the app. Its ports are checked first: when one is
// taken here or on its host, a dialog offers free ones instead of letting
// the start fail.

import type { Project } from '@shared/types'
import { api, attempt, openDialog, setCheckingPorts, toast } from './store'

/**
 * Starts a project, unless some of its ports are taken: then it opens the
 * dialog that offers free ones, which starts it once they're chosen. When
 * the ports can't be checked (an older runtime, or an error), it starts
 * anyway: the runtime's own checks still stop a start on a taken port.
 */
export async function startProject(project: Project, options: { checkPorts?: boolean } = {}): Promise<void> {
  if (options.checkPorts !== false) {
    setCheckingPorts(project.id, true)
    try {
      const check = await api.projects.checkPorts(project.id)
      if (check && !check.running && check.conflicts.length > 0) {
        openDialog({ kind: 'taken-ports', projectId: project.id, check })
        return
      }
    } catch {
      // Starting reports what's wrong.
    } finally {
      setCheckingPorts(project.id, false)
    }
  }
  const ok = await attempt(`Couldn’t start ${project.name}`, async () => {
    await api.projects.start(project.id)
    return true
  })
  if (ok) toast('success', `${project.name} is running`, 'Its ports are forwarded to this computer.')
}

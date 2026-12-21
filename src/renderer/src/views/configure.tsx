// Configuring a project with the developer's own Claude Code. The runtime
// confines Claude Code to reading the project and proposing a valid
// project file; this dialog asks for consent, shows what it does as it does
// it, and lets the developer review the proposal before anything is written.
// Nothing here starts the project.

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { diffLines } from 'diff'
import {
  CircleAlert,
  CircleCheck,
  FileSearch,
  FileText,
  Laptop,
  Lightbulb,
  MessageSquare,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  X
} from 'lucide-react'
import type { ConfigureCheck, ConfigureEvent, ConfigureProposal } from '@shared/types'
import { api, cleanError, toast } from '../lib/store'
import { Banner, Modal, Spinner } from '../components/ui'

let checked: Promise<ConfigureCheck> | undefined

/** Whether Claude Code can configure projects, checked once per session. */
export function useClaudeCheck(): ConfigureCheck | undefined {
  const [check, setCheck] = useState<ConfigureCheck>()
  useEffect(() => {
    checked ??= api.configure.check().catch((e) => ({ available: false, problem: cleanError(e) }))
    let live = true
    void checked.then((value) => live && setCheck(value))
    return () => {
      live = false
    }
  }, [])
  return check
}

type Stage = 'consent' | 'running' | 'review' | 'failed'

interface ConfigureDialogProps {
  path: string
  claude: NonNullable<ConfigureCheck['claude']>
  onClose: () => void
  /** The project file's name, such as elsehost.yaml. */
  file: string
  /** Called after the proposal is applied to the project file. */
  onApplied: () => void
}

export function ConfigureDialog({ path, claude, file, onClose, onApplied }: ConfigureDialogProps) {
  const [stage, setStage] = useState<Stage>('consent')
  const [events, setEvents] = useState<ConfigureEvent[]>([])
  const [failure, setFailure] = useState<string>()
  const [proposal, setProposal] = useState<ConfigureProposal>()
  const [answers, setAnswers] = useState<string[]>([])
  const [busy, setBusy] = useState<'apply' | 'discard' | null>(null)
  const timeline = useRef<HTMLOListElement>(null)

  useEffect(
    () =>
      api.onConfigure((update) => {
        if (update.path !== path) return
        if (update.event) setEvents((list) => [...list, update.event!])
        if (update.done) {
          if (update.done.ok) {
            api.configure
              .show(path)
              .then((value) => {
                setProposal(value)
                setAnswers(value.questions.map(() => ''))
                setStage('review')
              })
              .catch((e) => {
                setFailure(cleanError(e))
                setStage('failed')
              })
          } else {
            setFailure(update.done.message)
            setStage('failed')
          }
        }
      }),
    [path]
  )
  useEffect(() => {
    timeline.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [events])

  const start = async (withAnswers: string[]): Promise<void> => {
    setEvents([])
    setFailure(undefined)
    setProposal(undefined)
    setStage('running')
    try {
      await api.configure.start(path, withAnswers)
    } catch (e) {
      setFailure(cleanError(e))
      setStage('failed')
    }
  }

  const close = (): void => {
    if (stage === 'running') void api.configure.cancel(path)
    onClose()
  }

  const finish = async (action: 'apply' | 'discard'): Promise<void> => {
    setBusy(action)
    try {
      if (action === 'apply') {
        await api.configure.apply(path)
        toast('success', `Updated ${file}`, 'Nothing was started. Start the project when you’re ready.')
        onApplied()
      } else {
        await api.configure.discard(path)
      }
      onClose()
    } catch (e) {
      toast('error', action === 'apply' ? 'Couldn’t apply the proposal' : 'Couldn’t discard the proposal', cleanError(e))
    } finally {
      setBusy(null)
    }
  }

  const answered = answers.map((answer, index) => (answer.trim() ? `${proposal?.questions[index]}\n  Answer: ${answer.trim()}` : '')).filter(Boolean)

  const footer =
    stage === 'consent' ? (
      <>
        <button className="btn" onClick={close}>
          Cancel
        </button>
        <button className="btn primary" onClick={() => void start([])}>
          <Sparkles size={14} /> Continue with Claude Code
        </button>
      </>
    ) : stage === 'running' ? (
      <button className="btn" onClick={close}>
        <X size={14} /> Stop
      </button>
    ) : stage === 'failed' ? (
      <>
        <button className="btn" onClick={onClose}>
          Close
        </button>
        <button className="btn primary" onClick={() => void start([])}>
          Try again
        </button>
      </>
    ) : (
      <>
        <button className="btn" disabled={busy !== null} onClick={() => void finish('discard')}>
          {busy === 'discard' ? <Spinner /> : null} Discard
        </button>
        {answered.length > 0 && (
          <button className="btn" disabled={busy !== null} onClick={() => void start(answered)}>
            <MessageSquare size={14} /> Ask again with my answers
          </button>
        )}
        <button className="btn primary" disabled={busy !== null || proposal?.stale} onClick={() => void finish('apply')}>
          {busy === 'apply' ? <Spinner /> : <CircleCheck size={14} />} Apply to {file}
        </button>
      </>
    )

  // A portal, so that it stacks above the dialog it's opened from.
  return createPortal(
    <Modal
      wide
      title="Configure with Claude Code"
      subtitle={stage === 'review' ? 'Review the proposal. Nothing has been written or started.' : `Claude Code ${claude.version}`}
      onClose={close}
      footer={footer}
    >
      {stage === 'consent' && <Consent file={file} />}
      {(stage === 'running' || stage === 'failed') && (
        <>
          <ol className="configure-timeline" ref={timeline}>
            {events.map((event, index) => (
              <TimelineItem key={index} event={event} />
            ))}
            {stage === 'running' && (
              <li className="configure-event muted">
                <Spinner size={13} /> <span>Working…</span>
              </li>
            )}
          </ol>
          {stage === 'failed' && <Banner kind="error" title="No proposal">{failure ?? `Claude Code stopped without proposing an ${file}.`} Nothing was changed.</Banner>}
        </>
      )}
      {stage === 'review' && proposal && <Review proposal={proposal} answers={answers} onAnswer={setAnswers} file={file} />}
    </Modal>,
    document.body
  )
}

function Consent({ file }: { file: string }) {
  return (
    <div className="configure-consent">
      <p>Elsehost will ask your Claude Code to read this project and propose an {file} for it.</p>
      <ul>
        <li>
          <FileSearch size={14} /> It reads the project’s files, except secrets (.env files, keys), .git, dependencies, and build output.
        </li>
        <li>
          <ShieldCheck size={14} /> It can’t run commands, use the network, or change files. It can only propose a file, which you review here.
        </li>
        <li>
          <Server size={14} /> Nothing runs on your server or in containers. You start the project yourself.
        </li>
        <li>
          <Laptop size={14} /> It uses your Claude plan and your Claude Code sign-in. Elsehost never sees your credentials.
        </li>
      </ul>
    </div>
  )
}

const EVENT_ICONS: Record<string, typeof FileText> = {
  started: Sparkles,
  context: Lightbulb,
  read: FileText,
  search: Search,
  validate: ShieldCheck,
  proposal: CircleCheck,
  finished: CircleCheck,
  error: CircleAlert
}

function TimelineItem({ event }: { event: ConfigureEvent }) {
  const Icon = event.failed ? (event.kind === 'error' ? CircleAlert : TriangleAlert) : EVENT_ICONS[event.kind]
  if (event.kind === 'note') {
    return (
      <li className="configure-event note">
        <span className="configure-note">{event.title}</span>
      </li>
    )
  }
  return (
    <li className={`configure-event ${event.failed ? 'failed' : ''} kind-${event.kind}`}>
      {Icon ? <Icon size={13} /> : <span className="configure-dot" />}
      <div>
        <span>{event.title}</span>
        {event.detail && <pre className="configure-detail">{event.detail}</pre>}
      </div>
    </li>
  )
}

const WHERE_TITLES: Record<string, string> = { container: 'In a container', server: 'On the server', local: 'On this computer' }

function Review({ proposal, answers, onAnswer, file }: { proposal: ConfigureProposal; answers: string[]; onAnswer: (answers: string[]) => void; file: string }) {
  const changes = useMemo(() => diffLines(proposal.current, proposal.proposal), [proposal])
  const commands = proposal.validation?.commands ?? []
  return (
    <div className="configure-review">
      {proposal.stale && (
        <Banner kind="warning" title={`${file} changed after this proposal`}>
          Ask Claude Code again so that it starts from the current file.
        </Banner>
      )}
      {proposal.summary && (
        <div className="configure-summary">
          {proposal.summary.split('\n').map((line, index) => (
            <p key={index}>{line}</p>
          ))}
        </div>
      )}
      {(proposal.validation?.warnings ?? []).map((warning, index) => (
        <Banner key={index} kind="warning">
          {warning}
        </Banner>
      ))}
      {proposal.questions.length > 0 && (
        <div className="configure-questions">
          <div className="setup-section">Questions</div>
          {proposal.questions.map((question, index) => (
            <label key={index}>
              <span>{question}</span>
              <textarea
                rows={2}
                maxLength={2000}
                value={answers[index] ?? ''}
                placeholder="Your answer (optional)"
                onChange={(event) => onAnswer(answers.map((answer, i) => (i === index ? event.target.value : answer)))}
              />
            </label>
          ))}
        </div>
      )}
      {commands.length > 0 && (
        <div>
          <div className="setup-section">Commands it runs when you start the project</div>
          <ul className="configure-commands">
            {commands.map((command, index) => (
              <li key={index} className={command.where === 'container' ? '' : 'outside'}>
                <span className="tag">{WHERE_TITLES[command.where] ?? command.where}</span>
                <code>{command.run}</code>
                <span className="muted mono">{command.field}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <div className="setup-section">{proposal.current ? `Changes to ${file}` : `New ${file}`}</div>
        <pre className="configure-diff">
          {changes.map((change, index) => (
            <span key={index} className={change.added ? 'added' : change.removed ? 'removed' : ''}>
              {change.value
                .replace(/\n$/, '')
                .split('\n')
                .map((line) => `${change.added ? '+' : change.removed ? '-' : ' '} ${line}`)
                .join('\n') + '\n'}
            </span>
          ))}
        </pre>
      </div>
    </div>
  )
}

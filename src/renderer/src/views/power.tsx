// Turning a host on and off: its card on the host's page, and its settings.

import { useCallback, useEffect, useState } from 'react'
import { Power, Settings2 } from 'lucide-react'
import type { Host, HostHealth } from '@shared/types'
import { formatRelative } from '@shared/format'
import { NO_POWER, WEEK_DAYS, cleanPower, dayLabel, describePower, type HostPower, type PowerSettings } from '@shared/power'
import { api, attempt, toast } from '../lib/store'
import { Modal, Spinner } from '../components/ui'

/**
 * Reads a host's power settings, again whenever its health changes, because a
 * terminal, a project, or the schedule may have turned it on or off.
 */
export function useHostPower(host: Host | undefined, health: HostHealth | undefined): { power: HostPower | null; reload: () => void } {
  const [power, setPower] = useState<HostPower | null>(null)
  const id = host?.kind === 'ssh' ? host.id : undefined
  const target = host?.sshTarget
  const reload = useCallback(() => {
    if (id) void api.hosts.power(id).then(setPower, () => setPower(null))
  }, [id])
  useEffect(reload, [reload, target, health])
  return { power, reload }
}

export function PowerCard({ host, health, power, onChanged }: { host: Host; health: HostHealth; power: HostPower | null; onChanged: () => void }) {
  const [busy, setBusy] = useState<'on' | 'off'>()
  const [editing, setEditing] = useState(false)
  const settings = power?.settings
  const failed = power?.last?.error ? power.last : undefined

  const turn = async (action: 'on' | 'off'): Promise<void> => {
    if (action === 'off' && !window.confirm(`Turn off ${host.name}?`)) return
    setBusy(action)
    await attempt(`Couldn’t turn ${action} ${host.name}`, async () => {
      if (action === 'on') {
        await api.hosts.turnOn(host.id)
      } else {
        const result = await api.hosts.turnOff(host.id, false)
        if (result.inUse?.length) {
          const users = result.inUse.join(', ')
          if (!window.confirm(`${host.name} is in use by ${users}.\n\nTurn it off anyway? What runs there stops answering until it’s on again.`)) return
          await api.hosts.turnOff(host.id, true)
        }
      }
      toast('success', `${host.name} is ${action}`)
    })
    setBusy(undefined)
    onChanged()
  }

  const online = health === 'healthy' || health === 'degraded'
  const action = health === 'offline' && settings?.on ? 'on' : online && settings?.off ? 'off' : undefined
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="setting-row">
        <Power size={16} />
        <div className="grow">
          <div className="title">Power</div>
          <div className="desc">
            {settings ? describePower(settings) : 'Let Elsehost turn this host on when a project starts, and off when nothing runs there.'}
            {power?.nextOn && ` · next ${new Date(power.nextOn).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`}
          </div>
          {failed && (
            <div className="desc selectable" style={{ color: 'var(--red)' }}>
              Couldn’t turn {failed.action} {formatRelative(failed.at)}: {failed.error}
            </div>
          )}
        </div>
        {(busy ?? action) && (
          <button className={`btn ${(busy ?? action) === 'on' ? 'primary' : ''}`} disabled={Boolean(busy)} onClick={() => action && void turn(action)}>
            {busy ? <Spinner /> : <Power size={14} />}
            {busy ? `Turning ${busy}…` : `Turn ${action}`}
          </button>
        )}
        <button className="btn" disabled={Boolean(busy)} onClick={() => setEditing(true)}>
          <Settings2 size={14} /> {settings ? 'Settings' : 'Set up'}
        </button>
      </div>
      {editing && (
        <PowerDialog
          host={host}
          initial={settings ?? NO_POWER}
          onClose={() => {
            setEditing(false)
            onChanged()
          }}
        />
      )}
    </div>
  )
}

function PowerDialog({ host, initial, onClose }: { host: Host; initial: PowerSettings; onClose: () => void }) {
  const [settings, setSettings] = useState(initial)
  const [saving, setSaving] = useState(false)
  const change = (patch: Partial<PowerSettings>): void => setSettings((current) => ({ ...current, ...patch }))
  const { schedule } = settings
  const canTurnOn = settings.on.trim() !== ''
  const canTurnOff = settings.off.trim() !== ''
  const problem = canTurnOn && schedule && (!schedule.days.length || !schedule.time) ? 'Choose a time and at least one day.' : undefined

  const save = async (): Promise<void> => {
    setSaving(true)
    const saved = await attempt('Couldn’t save the power settings', () => api.hosts.setPower(host.id, cleanPower(settings)))
    setSaving(false)
    if (saved) onClose()
  }

  const command = (field: 'on' | 'off', label: string, placeholder: string) => (
    <div className="field">
      <label htmlFor={`power-${field}`}>{label}</label>
      <input
        id={`power-${field}`}
        className="input mono"
        spellCheck={false}
        autoCapitalize="off"
        maxLength={4096}
        placeholder={placeholder}
        value={settings[field]}
        onChange={(e) => change({ [field]: e.target.value })}
      />
    </div>
  )
  const choice = (label: string, checked: boolean, enabled: boolean, onChange: (checked: boolean) => void) => (
    <label className="toggle" style={{ opacity: enabled ? 1 : 0.5 }}>
      <input type="checkbox" checked={checked && enabled} disabled={!enabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )

  return (
    <Modal
      title={`Power of ${host.name}`}
      subtitle="How and when this host turns on and off. “eh power” in a terminal uses the same settings."
      wide
      onClose={onClose}
      footer={
        <>
          <span className="grow muted" style={{ fontSize: 12 }}>
            {problem}
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={Boolean(problem) || saving} onClick={() => void save()}>
            {saving ? <Spinner /> : null} Save
          </button>
        </>
      }
    >
      {command('on', 'Command that turns it on', 'wakeonlan 00:11:22:33:44:55')}
      {command('off', 'Command that turns it off', 'ssh "$ELSEHOST_SERVER" sudo systemctl suspend')}
      <div className="field">
        <span className="hint">
          They run on this computer, with the host’s SSH name in <code>ELSEHOST_SERVER</code>. Don’t write passwords or tokens here: put them in a script that
          only you can read, and run that.
        </span>
      </div>
      <div className="field power-choices">
        {choice('Turn on when a project starts here', settings.autoOn, canTurnOn, (autoOn) => change({ autoOn }))}
        {choice('Turn off when the last project here stops', settings.autoOff, canTurnOff, (autoOff) => change({ autoOff }))}
        {choice('Turn on at a set time', Boolean(schedule), canTurnOn, (on) =>
          change({ schedule: on ? { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '08:00' } : undefined })
        )}
        {schedule && canTurnOn && (
          <div className="power-schedule">
            <input
              type="time"
              className="input"
              aria-label="Time"
              value={schedule.time}
              onChange={(e) => change({ schedule: { ...schedule, time: e.target.value } })}
            />
            <div className="segmented" role="group" aria-label="Days">
              {WEEK_DAYS.map((day) => {
                const chosen = schedule.days.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    className={chosen ? 'active' : ''}
                    aria-pressed={chosen}
                    onClick={() => change({ schedule: { ...schedule, days: chosen ? schedule.days.filter((d) => d !== day) : [...schedule.days, day] } })}
                  >
                    {dayLabel(day)}
                  </button>
                )
              })}
            </div>
            <span className="hint">While this computer is on.</span>
          </div>
        )}
      </div>
    </Modal>
  )
}

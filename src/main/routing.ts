// Chooses which connection each host with several connections uses, keeps
// its SSH alias pointing at it, and moves running projects over when it
// changes.
//
// With a chosen connection, that's the one. Automatically, it's the first
// connection, in the host's order, that answers: a direct connection answers
// when its address does (checked every few seconds); one through a proxy or a
// jump host (such as a tunnel over the internet) answers when it logs in,
// which takes longer, so that's checked at most once a minute. A switch
// happens after two checks in a row agree, so a moment's glitch doesn't move
// projects back and forth.

import type { Host, HostConnection } from '@shared/types'
import { AUTO_ROUTE, chooseConnection, connectionInUse } from '@shared/logic'
import { addressAnswers, isDirect, loginAnswers, resolveSshTarget, writeRoutes, type Route, type SshOptions } from './sshroutes'
import type { Store } from './store'

/** How often connections are checked for hosts that choose automatically. */
const CHECK_INTERVAL_MS = 10_000
/** How long a connection's resolved settings are reused. */
const RESOLVE_TTL_MS = 60_000
/** How long a login check of a connection through a proxy is reused. */
const LOGIN_CHECK_TTL_MS = 60_000
/** Checks in a row that must agree before switching automatically. */
const CHECKS_TO_SWITCH = 2

export interface RoutingEvents {
  /** The connection a host uses changed; running projects were told to reconnect. */
  switched(host: Host, connection: HostConnection, automatic: boolean): void
  /** Reconnects what runs on a server (its alias), keeping forwarded ports open. */
  reconnect(server: string): Promise<void>
  /** Something went wrong, such as writing the SSH configuration. */
  failed(message: string): void
}

export class Routing {
  private resolved = new Map<string, { options: SshOptions; at: number }>()
  private logins = new Map<string, { answered: boolean; at: number }>()
  /** Per host: the connection that checks pointed at, and how many times in a row. */
  private pending = new Map<string, { connectionId: string; count: number }>()
  private timer: NodeJS.Timeout | undefined
  /** Serializes changes, so that writes and reconnects don't overlap. */
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: Store,
    private readonly events: RoutingEvents
  ) {}

  /** Writes the aliases (the user's SSH configuration may have changed), and starts checking. */
  start(): void {
    void this.enqueue(async () => {
      for (const host of this.routedHosts()) await this.decide(host, false)
      await this.write()
    })
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS)
  }

  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }

  /**
   * Applies a host's route right away, after it's edited or a connection is
   * chosen; its connections' settings are resolved again. With moved, the
   * connection in use now goes somewhere else (its target was edited), so
   * running projects reconnect even if it's still the one in use.
   */
  apply(hostId: string, moved = false): Promise<void> {
    return this.enqueue(async () => {
      const host = this.store.get().hosts.find((h) => h.id === hostId)
      for (const connection of host?.connections ?? []) {
        this.resolved.delete(connection.sshTarget)
        this.logins.delete(connection.sshTarget)
      }
      this.pending.delete(hostId)
      if (!host?.alias || !(await this.decide(host, true, moved))) await this.write()
    })
  }

  /** Rewrites the aliases, such as after a host is removed. */
  refresh(): Promise<void> {
    return this.enqueue(() => this.write())
  }

  private routedHosts(): Host[] {
    return this.store.get().hosts.filter((h) => h.alias)
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work).catch((error: unknown) => {
      this.events.failed(error instanceof Error ? error.message : String(error))
    })
    this.queue = next
    return next
  }

  /** Checks the hosts that choose automatically. */
  private check(): void {
    if (!this.routedHosts().some((h) => h.route === AUTO_ROUTE)) return
    void this.enqueue(async () => {
      for (const host of this.routedHosts()) {
        if (host.route === AUTO_ROUTE) await this.decide(host, false)
      }
    })
  }

  private async options(connection: HostConnection): Promise<SshOptions> {
    const cached = this.resolved.get(connection.sshTarget)
    if (cached && Date.now() - cached.at < RESOLVE_TTL_MS) return cached.options
    const options = await resolveSshTarget(connection.sshTarget)
    this.resolved.set(connection.sshTarget, { options, at: Date.now() })
    return options
  }

  private async answers(connection: HostConnection): Promise<boolean> {
    const options = await this.options(connection).catch(() => undefined)
    if (!options) return false
    if (isDirect(options)) return addressAnswers(options)
    const cached = this.logins.get(connection.sshTarget)
    if (cached && Date.now() - cached.at < LOGIN_CHECK_TTL_MS) return cached.answered
    const answered = await loginAnswers(connection.sshTarget)
    this.logins.set(connection.sshTarget, { answered, at: Date.now() })
    return answered
  }

  /**
   * Chooses the host's connection and records it. When it changed (or moved),
   * it points the alias at it and reconnects running projects, and returns
   * true. Choices made automatically wait for checks to agree, unless
   * immediate.
   */
  private async decide(host: Host, immediate: boolean, moved = false): Promise<boolean> {
    const results = new Map<string, boolean>()
    if (host.route === AUTO_ROUTE) {
      // Check in order, stopping at the first that answers.
      for (const connection of host.connections) {
        const answered = await this.answers(connection)
        results.set(connection.id, answered)
        if (answered) break
      }
    }
    const chosen = chooseConnection(host.connections, host.route, host.activeConnectionId, (c) => results.get(c.id) === true)
    if (chosen === host.activeConnectionId && !moved) {
      this.pending.delete(host.id)
      return false
    }
    if (chosen !== host.activeConnectionId && !immediate && host.route === AUTO_ROUTE) {
      const pending = this.pending.get(host.id)
      const count = pending?.connectionId === chosen ? pending.count + 1 : 1
      this.pending.set(host.id, { connectionId: chosen, count })
      if (count < CHECKS_TO_SWITCH) return false
    }
    this.pending.delete(host.id)
    this.store.update((draft) => {
      const target = draft.hosts.find((h) => h.id === host.id)
      if (target) target.activeConnectionId = chosen
    })
    const updated = this.store.get().hosts.find((h) => h.id === host.id)
    if (!updated?.alias) return false
    // The alias must point at the new connection before projects reconnect.
    await this.write()
    if (chosen !== host.activeConnectionId) this.events.switched(updated, connectionInUse(updated), host.route === AUTO_ROUTE)
    await this.events.reconnect(updated.alias).catch((error: unknown) => {
      this.events.failed(`Couldn’t move ${updated.name}’s projects to ${connectionInUse(updated).name}: ${error instanceof Error ? error.message : String(error)}`)
    })
    return true
  }

  /** Writes every host's alias. */
  private async write(): Promise<void> {
    const routes: Route[] = []
    for (const host of this.routedHosts()) {
      const connection = connectionInUse(host)
      routes.push({ alias: host.alias!, hostName: host.name, connection, options: await this.options(connection) })
    }
    await writeRoutes(routes)
  }
}

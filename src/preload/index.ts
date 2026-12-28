// The only bridge between the renderer and the main process. It exposes a
// small, typed API; the renderer never gets ipcRenderer or Node APIs.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { Channels, type AppNotice, type ConfigureUpdate, type ElsehostApi, type LogLine, type ProjectShares } from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args)

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, value: T): void => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: ElsehostApi = {
  platform: process.platform,
  getState: () => invoke(Channels.getState),
  getLive: () => invoke(Channels.getLive),
  getRuntimeInfo: () => invoke(Channels.getRuntimeInfo),
  getAppVersion: () => invoke(Channels.getAppVersion),
  getNotices: () => invoke(Channels.getNotices),
  openChromiumLicenses: () => invoke(Channels.openChromiumLicenses),
  cli: {
    status: () => invoke(Channels.cliStatus),
    install: () => invoke(Channels.cliInstall),
    addToPath: () => invoke(Channels.cliAddToPath)
  },
  hosts: {
    sshConfigHosts: () => invoke(Channels.hostsSshConfig),
    check: (target) => invoke(Channels.hostsCheck, target),
    add: (input) => invoke(Channels.hostsAdd, input),
    update: (id, input) => invoke(Channels.hostsUpdate, id, input),
    setRoute: (id, route) => invoke(Channels.hostsSetRoute, id, route),
    remove: (id) => invoke(Channels.hostsRemove, id),
    refresh: (id) => invoke(Channels.hostsRefresh, id),
    power: (id) => invoke(Channels.hostsPower, id),
    setPower: (id, settings) => invoke(Channels.hostsSetPower, id, settings),
    turnOn: (id) => invoke(Channels.hostsTurnOn, id),
    turnOff: (id, force) => invoke(Channels.hostsTurnOff, id, force)
  },
  projects: {
    chooseFolder: () => invoke(Channels.projectsChooseFolder),
    preview: (path, hostId) => invoke(Channels.projectsPreview, path, hostId),
    add: (input) => invoke(Channels.projectsAdd, input),
    remove: (id, options) => invoke(Channels.projectsRemove, id, options),
    start: (id) => invoke(Channels.projectsStart, id),
    stop: (id) => invoke(Channels.projectsStop, id),
    checkPorts: (id) => invoke(Channels.projectsCheckPorts, id),
    movePorts: (id, moves) => invoke(Channels.projectsMovePorts, id, moves),
    resetPorts: (id) => invoke(Channels.projectsResetPorts, id),
    revealFolder: (id) => invoke(Channels.projectsReveal, id),
    refresh: (id) => invoke(Channels.projectsRefresh, id),
    createManifest: (path) => invoke(Channels.projectsCreateManifest, path),
    openManifest: (path) => invoke(Channels.projectsOpenManifest, path),
    eject: (path) => invoke(Channels.projectsEject, path),
    select: (path, choice) => invoke(Channels.projectsSelect, path, choice),
    status: (path) => invoke(Channels.projectsStatus, path),
    control: (path, name, start) => invoke(Channels.projectsControl, path, name, start)
  },
  configure: {
    check: () => invoke(Channels.configureCheck),
    keyStatus: () => invoke(Channels.configureKeyStatus),
    forgetKey: () => invoke(Channels.configureForgetKey),
    start: (path, answers, key) => invoke(Channels.configureStart, path, answers, key),
    cancel: (path) => invoke(Channels.configureCancel, path),
    show: (path) => invoke(Channels.configureShow, path),
    apply: (path) => invoke(Channels.configureApply, path),
    discard: (path) => invoke(Channels.configureDiscard, path)
  },
  logs: {
    followContainer: (hostId, name) => invoke(Channels.logsFollow, hostId, name),
    stopFollowing: (source) => invoke(Channels.logsStop, source),
    activity: (projectId) => invoke(Channels.logsActivity, projectId)
  },
  settings: {
    update: (patch) => invoke(Channels.settingsUpdate, patch)
  },
  shares: {
    support: () => invoke(Channels.sharesSupport),
    get: (projectId) => invoke(Channels.sharesGet, projectId),
    refresh: (projectId) => invoke(Channels.sharesRefresh, projectId),
    start: (projectId, input) => invoke(Channels.sharesStart, projectId, input),
    stop: (projectId, names) => invoke(Channels.sharesStop, projectId, names),
    metrics: (projectId) => invoke(Channels.sharesMetrics, projectId)
  },
  tokens: {
    list: () => invoke(Channels.tokensList),
    save: (input) => invoke(Channels.tokensSave, input),
    refresh: (id) => invoke(Channels.tokensRefresh, id),
    remove: (id) => invoke(Channels.tokensRemove, id)
  },
  openUrl: (url) => invoke(Channels.openUrl, url),
  copyText: (text) => invoke(Channels.copyText, text),
  onState: (callback) => subscribe(Channels.stateChanged, callback),
  onHostStatus: (callback) => subscribe(Channels.hostStatus, callback),
  onProjectStatus: (callback) => subscribe(Channels.projectStatus, callback),
  onLog: (callback) => subscribe<LogLine[]>(Channels.log, callback),
  onActivity: (callback) => subscribe<{ source: string; lines: LogLine[] }>(Channels.activity, callback),
  onConfigure: (callback) => subscribe<ConfigureUpdate>(Channels.configure, callback),
  onNotice: (callback) => subscribe<AppNotice>(Channels.notice, callback),
  onShares: (callback) => subscribe<ProjectShares>(Channels.shares, callback)
}

contextBridge.exposeInMainWorld('elsehost', api)

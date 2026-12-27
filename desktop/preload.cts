import { contextBridge, ipcRenderer } from 'electron'
import type { ChatEvent, DesktopAPI } from './protocol.js'
import type { TaskEvent } from './task-contract.js'
import type { FeishuSaveInput, FeishuStatus } from './feishu/contract.js'

const api: DesktopAPI = {
  frame: {
    minimize: () => ipcRenderer.invoke('frame:request', { method: 'minimize' }),
    toggleMaximize: () => ipcRenderer.invoke('frame:request', { method: 'toggleMaximize' }),
    close: () => ipcRenderer.invoke('frame:request', { method: 'close' }),
    state: () => ipcRenderer.invoke('frame:request', { method: 'state' }),
    onState(listener) {
      const receive = (_event: Electron.IpcRendererEvent, state: { maximized: boolean }) => listener(state)
      ipcRenderer.on('frame:state', receive)
      return () => ipcRenderer.removeListener('frame:state', receive)
    },
  },
  history: () => ipcRenderer.invoke('chat:history'),
  reset: () => ipcRenderer.invoke('chat:reset'),
  pickWorkspace: () => ipcRenderer.invoke('chat:pickWorkspace'),
  selectWorkspace: (workspaceId) => ipcRenderer.invoke('chat:selectWorkspace', workspaceId),
  openConversation: (conversationId) => ipcRenderer.invoke('chat:openConversation', conversationId),
  renameConversation: (conversationId, title) => ipcRenderer.invoke('chat:renameConversation', conversationId, title),
  deleteConversation: (conversationId) => ipcRenderer.invoke('chat:deleteConversation', conversationId),
  reorderConversations: (workspaceId, conversationIds) => ipcRenderer.invoke('chat:reorderConversations', workspaceId, conversationIds),
  send: (runId, message, context, options) => ipcRenderer.invoke('chat:send', runId, message, context, options),
  pause: (runId) => ipcRenderer.invoke('chat:pause', runId),
  resume: (conversationId, taskId) => ipcRenderer.invoke('chat:resume', conversationId, taskId),
  cancelPaused: (conversationId, taskId) => ipcRenderer.invoke('chat:cancelPaused', conversationId, taskId),
  cancel: (runId) => ipcRenderer.invoke('chat:cancel', runId),
  steer: (runId, messageId, message, references) => ipcRenderer.invoke('chat:steer', runId, messageId, message, references),
  respondChannel: (input) => ipcRenderer.invoke('chat:channelResponse', input),
  answerQuestion: (input) => ipcRenderer.invoke('chat:answerQuestion', input),
  onEvent(listener) {
    const receive = (_event: Electron.IpcRendererEvent, runId: string, event: ChatEvent, revision?: number) => listener(runId, event, revision)
    ipcRenderer.on('chat:event', receive)
    return () => ipcRenderer.removeListener('chat:event', receive)
  },
  data: {
    saveSheet: (input) => ipcRenderer.invoke('data:request', { method: 'saveSheet', input }),
    pickWorkbook: () => ipcRenderer.invoke('data:request', { method: 'pickWorkbook' }),
    listWorkbooks: () => ipcRenderer.invoke('data:request', { method: 'listWorkbooks' }),
    previewSheet: (input) => ipcRenderer.invoke('data:request', { method: 'previewSheet', input }),
    commitImport: (input) => ipcRenderer.invoke('data:request', { method: 'commitImport', input }),
    discardPreview: (input) => ipcRenderer.invoke('data:request', { method: 'discardPreview', input }),
    readSheetPage: (input) => ipcRenderer.invoke('data:request', { method: 'readSheetPage', input }),
    readRange: (input) => ipcRenderer.invoke('data:request', { method: 'readRange', input }),
    dashboard: () => ipcRenderer.invoke('data:request', { method: 'dashboard' }),
  },
  research: {
    status: () => ipcRenderer.invoke('research:request', { method: 'status' }),
    cancelConnection: (source) => ipcRenderer.invoke('research:request', { method: 'cancelConnection', source }),
    check: (source) => ipcRenderer.invoke('research:request', { method: 'check', source }),
    prepare: (source) => ipcRenderer.invoke('research:request', { method: 'prepare', source }),
    updateService: () => ipcRenderer.invoke('research:request', { method: 'updateService' }),
    bind: (profileId, source = 'xiaohongshu') => ipcRenderer.invoke('research:request', { method: 'bind', profileId, source }),
    disconnect: (source = 'xiaohongshu') => ipcRenderer.invoke('research:request', { method: 'disconnect', source }),
    login: (source = 'xiaohongshu') => ipcRenderer.invoke('research:request', { method: 'login', source }),
    openReference: (refId) => ipcRenderer.invoke('research:request', { method: 'openReference', refId }),
    openBrowser: (page, source = 'xiaohongshu') => ipcRenderer.invoke('research:browser', { page, source }),
  },
  xianyuStore: { command: (input) => ipcRenderer.invoke('xianyu-store:request', input) },
  attachments: {
    save: (id) => ipcRenderer.invoke('attachment:request', { method: 'save', id }),
    copyImage: (id) => ipcRenderer.invoke('attachment:request', { method: 'copyImage', id }),
    add: (input) => ipcRenderer.invoke('attachment:request', { method: 'add', input }),
    pick: () => ipcRenderer.invoke('attachment:request', { method: 'pick' }),
    confirmWorkbook: (id, sheets) => ipcRenderer.invoke('attachment:request', { method: 'confirmWorkbook', id, sheets }),
    remove: (id) => ipcRenderer.invoke('attachment:request', { method: 'remove', id }),
    preview: (id) => ipcRenderer.invoke('attachment:request', { method: 'preview', id }),
  },
  artifacts: {
    copyImage: (id) => ipcRenderer.invoke('artifact:request', { method: 'copyImage', id }),
    list: (filter) => ipcRenderer.invoke('artifact:request', { method: 'list', filter }),
    preview: (id) => ipcRenderer.invoke('artifact:request', { method: 'preview', id }),
    chart: (id) => ipcRenderer.invoke('artifact:request', { method: 'chart', id }),
    open: (id) => ipcRenderer.invoke('artifact:request', { method: 'open', id }),
    reveal: (id) => ipcRenderer.invoke('artifact:request', { method: 'reveal', id }),
    save: (id) => ipcRenderer.invoke('artifact:request', { method: 'save', id }),
  },
  tasks: {
    list: () => ipcRenderer.invoke('task:request', { method: 'list' }),
    save: (input) => ipcRenderer.invoke('task:request', { method: 'save', input }),
    remove: (id) => ipcRenderer.invoke('task:request', { method: 'remove', id }),
    setEnabled: (id, enabled) => ipcRenderer.invoke('task:request', { method: 'setEnabled', id, enabled }),
    runNow: (id) => ipcRenderer.invoke('task:request', { method: 'runNow', id }),
    cancel: (runId) => ipcRenderer.invoke('task:request', { method: 'cancel', runId }),
    runs: (taskId) => ipcRenderer.invoke('task:request', { method: 'runs', taskId }),
    onEvent(listener) {
      const receive = (_event: Electron.IpcRendererEvent, event: TaskEvent) => listener(event)
      ipcRenderer.on('task:event', receive)
      return () => ipcRenderer.removeListener('task:event', receive)
    },
  },
  feishu: {
    status: () => ipcRenderer.invoke('feishu:request', { method: 'status' }),
    save: (input: FeishuSaveInput) => ipcRenderer.invoke('feishu:request', { method: 'save', input }),
    approve: (openId: string) => ipcRenderer.invoke('feishu:request', { method: 'approve', openId }),
    dismiss: (openId: string) => ipcRenderer.invoke('feishu:request', { method: 'dismiss', openId }),
    onState(listener) {
      const receive = (_event: Electron.IpcRendererEvent, status: FeishuStatus) => listener(status)
      ipcRenderer.on('feishu:state', receive)
      return () => ipcRenderer.removeListener('feishu:state', receive)
    },
  },
}

contextBridge.exposeInMainWorld('shopDesktop', api)

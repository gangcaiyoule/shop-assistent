import { contextBridge, ipcRenderer } from 'electron'
import type { ChatEvent, DesktopAPI } from './protocol.js'

const api: DesktopAPI = {
  history: () => ipcRenderer.invoke('chat:history'),
  reset: () => ipcRenderer.invoke('chat:reset'),
  pickWorkspace: () => ipcRenderer.invoke('chat:pickWorkspace'),
  selectWorkspace: (workspaceId) => ipcRenderer.invoke('chat:selectWorkspace', workspaceId),
  openConversation: (conversationId) => ipcRenderer.invoke('chat:openConversation', conversationId),
  send: (runId, message, context) => ipcRenderer.invoke('chat:send', runId, message, context),
  cancel: (runId) => ipcRenderer.invoke('chat:cancel', runId),
  onEvent(listener) {
    const receive = (_event: Electron.IpcRendererEvent, runId: string, event: ChatEvent) => listener(runId, event)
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
  },
}

contextBridge.exposeInMainWorld('shopDesktop', api)

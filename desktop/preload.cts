import { contextBridge, ipcRenderer } from 'electron'
import type { ChatEvent, DesktopChat } from './protocol.js'

const chat: DesktopChat = {
  history: () => ipcRenderer.invoke('chat:history'),
  reset: () => ipcRenderer.invoke('chat:reset'),
  send: (runId, message) => ipcRenderer.invoke('chat:send', runId, message),
  cancel: (runId) => ipcRenderer.invoke('chat:cancel', runId),
  onEvent(listener) {
    const receive = (_event: Electron.IpcRendererEvent, runId: string, event: ChatEvent) => listener(runId, event)
    ipcRenderer.on('chat:event', receive)
    return () => ipcRenderer.removeListener('chat:event', receive)
  },
}

contextBridge.exposeInMainWorld('shopDesktop', chat)

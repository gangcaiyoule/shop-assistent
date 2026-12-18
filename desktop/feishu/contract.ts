/** Shared between the Electron main process, the preload bridge and the settings page. */

export type FeishuConnectionState = 'disabled' | 'unconfigured' | 'connecting' | 'connected' | 'reconnecting' | 'failed'

export type FeishuPendingRequest = {
  openId: string
  chatId: string
  chatType: string
  preview: string
  at: string
}

export type FeishuStatus = {
  state: FeishuConnectionState
  enabled: boolean
  appId: string
  secretSet: boolean
  workspaceId?: string
  allowedOpenIds: string[]
  pending: FeishuPendingRequest[]
  lastError?: string
}

export type FeishuSaveInput = {
  enabled: boolean
  appId: string
  /** An empty value keeps the stored secret; the renderer never receives it back. */
  secret?: string
  workspaceId?: string
  allowedOpenIds?: string[]
}

export type DesktopFeishu = {
  status(): Promise<FeishuStatus>
  save(input: FeishuSaveInput): Promise<FeishuStatus>
  approve(openId: string): Promise<FeishuStatus>
  dismiss(openId: string): Promise<FeishuStatus>
  onState(listener: (status: FeishuStatus) => void): () => void
}

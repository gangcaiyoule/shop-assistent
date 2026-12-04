import type { StoreDiagnostic, StoreMessage, StorePayment, StoreThread } from './store-contract.js'

export type StorePlatformId = 'xianyu' | 'suning' | 'taobao'
export const storePlatforms = {
  xianyu: { label: '闲鱼', available: true },
  suning: { label: '苏宁易购', available: false },
  taobao: { label: '淘宝', available: false },
} as const

export class StorePlatformError extends Error {
  constructor(public code: 'login' | 'verification' | 'rate_limited' | 'structure' | 'changed', message: string, public diagnostic?: StoreDiagnostic) { super(message) }
}
export type StoreSnapshot = {
  gate: 'ok' | 'login' | 'verification' | 'rate_limited' | 'structure'; account: string;
  conversations: { key: string; name: string; unread: boolean; active: boolean }[];
  activeKey?: string; itemId?: string; messages: StoreMessage[]; draft: string; signature: string;
  diagnostic?: StoreDiagnostic; peerId?: string; orderUrl?: string;
  threads?: StoreThread[];
}
export interface StorePlatformSession {
  scan(): Promise<StoreSnapshot>
  read(key: string): Promise<StoreThread>
  send(thread: StoreThread, text: string, signal: AbortSignal): Promise<'confirmed' | 'uncertain' | 'changed'>
  show(): Promise<void>
  payment?(thread: StoreThread, itemId: string): Promise<StorePayment | null>
  sendIssue?(): string | undefined
  /** Event wakeup; interval is only the fallback reconciliation deadline. */
  waitForChange?(signal: AbortSignal, timeoutMs: number): Promise<void>
}
export interface StorePlatformAdapter {
  platform?: StorePlatformId
  transport?: 'websocket' | 'browser'
  connected(): boolean
  open(): Promise<void>
  inspect?(signal: AbortSignal): Promise<StoreSnapshot>
  identify?(signal: AbortSignal): Promise<{ account: string; name?: string }>
  session(signal: AbortSignal, task: (session: StorePlatformSession) => Promise<void>): Promise<void>
}

import type { Page } from 'playwright-core'
import type { ResearchInput } from './research-contract.js'

/** The channel reader remains the authority for facts and platform gates. */
export interface TarsPageState {
  count: number
  ready: boolean
  empty: boolean
}
export interface TarsPageTask {
  page: Page
  source: 'suning' | 'xianyu'
  input: ResearchInput
  signal: AbortSignal
  /** Re-reads and validates the current page; throws on login/verification/errors. */
  observe: () => Promise<TarsPageState>
}
export type TarsPageRunner = (task: TarsPageTask) => Promise<void>

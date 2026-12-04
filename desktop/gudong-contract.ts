import { z } from 'zod'

export const gudongCommandSchema = z.object({ method: z.enum(['status', 'prepare', 'start', 'stop', 'session', 'openBrowser']) }).strict()
export type GudongCommand = z.infer<typeof gudongCommandSchema>
export type GudongStatus = {
  state: 'not-installed' | 'stopped' | 'installing' | 'starting' | 'running' | 'error'
  message: string
  version: string
  installed: boolean
  url?: string
  sessionUrl?: string
  dataDirectory: string
}
export type DesktopXianyuStore = { command(input: GudongCommand): Promise<GudongStatus> }

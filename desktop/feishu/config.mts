import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'

/** The on-disk shape of feishu-channel.json. The secret is never sent to the renderer. */
export type StoredFeishuConfig = {
  version: 1
  enabled: boolean
  appId: string
  secret: string
  secretEncrypted: boolean
  workspaceId?: string
  /** The chat that receives scheduled-task reports; the last chat that talked to the bot. */
  notifyChatId?: string
  allowedOpenIds: string[]
  updatedAt?: string
}

/** Electron safeStorage is injected so tests can run without a browser process. */
export type FeishuSecretCipher = {
  available(): boolean
  encrypt(value: string): string
  decrypt(value: string): string
}

export const appIdPattern = /^cli_[0-9a-f]{16}$/i
export const openIdPattern = /^(ou|on)_[A-Za-z0-9_-]{4,128}$/
export const chatIdPattern = /^oc_[A-Za-z0-9_-]{4,128}$/

const configSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  appId: z.string().max(64),
  secret: z.string().max(512),
  secretEncrypted: z.boolean(),
  workspaceId: z.string().max(128).optional(),
  notifyChatId: z.string().max(128).optional(),
  allowedOpenIds: z.array(z.string().max(128)).max(64),
  updatedAt: z.string().max(64).optional(),
})

export function defaultFeishuConfig(): StoredFeishuConfig {
  return { version: 1, enabled: false, appId: '', secret: '', secretEncrypted: false, allowedOpenIds: [] }
}

export class FeishuConfigStore {
  constructor(private readonly file: string, private readonly cipher: FeishuSecretCipher) {}

  async read(): Promise<StoredFeishuConfig> {
    try {
      const parsed = configSchema.safeParse(JSON.parse(await readFile(this.file, 'utf8')))
      return parsed.success ? parsed.data : defaultFeishuConfig()
    } catch {
      // A damaged or missing file means "not configured yet"; it must not block app start.
      return defaultFeishuConfig()
    }
  }

  async write(config: StoredFeishuConfig): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(config, null, 2), 'utf8')
      await rename(temporary, this.file)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  secret(config: StoredFeishuConfig): string {
    if (!config.secret) return ''
    if (!config.secretEncrypted) return config.secret
    if (!this.cipher.available()) return ''
    try { return this.cipher.decrypt(config.secret) } catch { return '' }
  }

  encode(secret: string): Pick<StoredFeishuConfig, 'secret' | 'secretEncrypted'> {
    if (!secret) return { secret: '', secretEncrypted: false }
    if (!this.cipher.available()) return { secret, secretEncrypted: false }
    return { secret: this.cipher.encrypt(secret), secretEncrypted: true }
  }
}

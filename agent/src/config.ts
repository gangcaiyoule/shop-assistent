import { readFileSync } from 'node:fs'
import { z } from 'zod'

function readConfig<T>(path: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')))
  } catch (error) {
    throw new Error(`Cannot load Agent configuration from ${path}`, { cause: error })
  }
}

const portSchema = z.number().int().min(1).max(65535)

export function loadConfig() {
  const port = process.env.AGENT_PORT
    ? portSchema.parse(Number(process.env.AGENT_PORT))
    : readConfig('../config.json', z.object({ port: portSchema })).port
  const backendURL = process.env.BACKEND_URL || `http://${readConfig(
    '../../backend/config.json',
    z.object({ listenAddr: z.string().min(1) }),
  ).listenAddr}`
  return { port, backendURL }
}

import { z } from 'zod'
import type { ChartPayload } from './data-contract.js'

export type ArtifactScope = { workspaceId: string; runId: string; conversationId?: string; taskId?: string }
export type OutputArtifact = {
  id: string
  kind: 'image' | 'file' | 'chart'
  title: string
  name: string
  mimeType: string
  sizeBytes: number
  createdAt: string
  scope: ArtifactScope
  width?: number
  height?: number
  chartId?: string
}
export type ArtifactFilter = { workspaceId?: string; conversationId?: string; taskId?: string }
export type ArtifactPreview = { mimeType: string; dataUrl: string }
export type DesktopArtifacts = {
  list(filter?: ArtifactFilter): Promise<OutputArtifact[]>
  preview(id: string): Promise<ArtifactPreview | null>
  chart(id: string): Promise<ChartPayload | null>
  open(id: string): Promise<void>
  reveal(id: string): Promise<void>
  save(id: string): Promise<boolean>
  copyImage(id: string): Promise<void>
}
const id = z.string().min(1).max(128)
export const artifactScopeSchema = z.object({ workspaceId: id, runId: id, conversationId: id.optional(), taskId: id.optional() })
export const outputArtifactSchema = z.object({
  id: z.uuid(), kind: z.enum(['image', 'file', 'chart']), title: z.string().min(1).max(240), name: z.string().min(1).max(240),
  mimeType: z.string().min(1).max(120), sizeBytes: z.int().positive().max(32 * 1024 * 1024), createdAt: z.iso.datetime(),
  scope: artifactScopeSchema, width: z.int().positive().optional(), height: z.int().positive().optional(), chartId: z.uuid().optional(),
})
export const artifactFilterSchema = z.object({ workspaceId: id.optional(), conversationId: id.optional(), taskId: id.optional() })
export const artifactCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('list'), filter: artifactFilterSchema.optional() }),
  z.object({ method: z.literal('preview'), id: z.uuid() }),
  z.object({ method: z.literal('chart'), id: z.uuid() }),
  z.object({ method: z.literal('open'), id: z.uuid() }),
  z.object({ method: z.literal('reveal'), id: z.uuid() }),
  z.object({ method: z.literal('save'), id: z.uuid() }),
  z.object({ method: z.literal('copyImage'), id: z.uuid() }),
])
export type ArtifactCommand = z.infer<typeof artifactCommandSchema> | { method: 'resolvePath'; id: string } | { method: 'copyTo'; id: string; path: string }
export type ArtifactOutput = OutputArtifact[] | ArtifactPreview | ChartPayload | { path: string; artifact: OutputArtifact } | boolean | null | undefined

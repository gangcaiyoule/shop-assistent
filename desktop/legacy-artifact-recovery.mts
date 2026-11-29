import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Conversation, Workspace } from './chat-contract.js'
import { artifactName, type ArtifactStore } from './artifact-store.mjs'

const supported = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.xlsx', '.csv', '.tsv', '.pdf', '.docx', '.pptx', '.json', '.md', '.txt', '.zip'])
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp'])
const inside = (root: string, path: string) => { const location = relative(root, path); return !isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep) }

/** Stable UUIDv8 keeps old records compatible with the store's UUID run boundary. */
export function legacyArtifactRunId(question: string, answer: string) {
  const bytes = createHash('sha256').update('shop-assistant:legacy-output\0').update(question).update('\0').update(answer).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
}

function localValue(raw: string) {
  let value = raw.trim().replace(/^<|>$/g, '')
  if (/^file:\/\//i.test(value)) { try { return fileURLToPath(value) } catch { return undefined } }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return undefined
  try { value = decodeURIComponent(value) } catch { return undefined }
  if (value.includes('\0') || value.includes('\n') || value.includes('\r')) return undefined
  return value.replaceAll('\\', '/').replace(/^\.\//, '')
}

/** Only explicitly named inline-code/local-Markdown targets; never enumerate an output directory. */
function candidates(answer: string, workspace: string) {
  const tokens: { index: number; value: string }[] = []
  for (const match of answer.matchAll(/(?<!`)(`{1,2})(?!`)([^\r\n]*?)\1(?!`)/g)) {
    const value = localValue(match[2]); if (value) tokens.push({ index: match.index!, value })
  }
  for (const match of answer.matchAll(/\[[^\]\r\n]*\]\(\s*(<[^>\r\n]+>|[^\s)]+)(?:\s+["'][^\r\n]*?["'])?\s*\)/g)) {
    const value = localValue(match[1]); if (value) tokens.push({ index: match.index!, value })
  }
  tokens.sort((left, right) => left.index - right.index)
  const outputRoot = resolve(workspace, 'outputs'), paths = new Set<string>()
  let currentDirectory: string | undefined
  for (const token of tokens) {
    const value = token.value
    if (value.split('/').includes('..')) continue
    const explicit = isAbsolute(value) ? resolve(value) : /^outputs(?:\/|$)/i.test(value) ? resolve(workspace, value) : undefined
    if (explicit && inside(outputRoot, explicit)) {
      if (!extname(value)) { currentDirectory = explicit; continue }
      if (supported.has(extname(value).toLowerCase())) { paths.add(explicit); currentDirectory = dirname(explicit) }
    } else if (currentDirectory && !value.includes('/') && supported.has(extname(value).toLowerCase())) paths.add(resolve(currentDirectory, value))
    if (paths.size >= 20) break
  }
  return [...paths]
}

/** Mutates only artifact metadata in the supplied in-memory conversation; the caller owns backup/save. */
export async function recoverLegacyArtifacts(conversation: Conversation, workspace: Workspace, store: Pick<ArtifactStore, 'list' | 'publishFile'>): Promise<boolean> {
  if (workspace.id !== conversation.workspaceId) return false
  let outputRoot: string
  try { outputRoot = await realpath(resolve(workspace.path, 'outputs')) } catch { return false }
  const existing = await store.list({ workspaceId: workspace.id, conversationId: conversation.id })
  const saved = new Map(existing.map((artifact) => [`${artifact.scope.runId}\0${artifact.name}`, artifact]))
  let changed = false, considered = 0
  for (const turn of conversation.turns) {
    if (!turn.finished || !turn.answer) continue
    const runId = legacyArtifactRunId(turn.question, turn.answer)
    // Modern turns already own explicitly published artifacts; recovery must not
    // copy them again merely because their prose also names an outputs path.
    if (turn.artifacts?.some((artifact) => artifact.scope.runId !== runId)) continue
    for (const path of candidates(turn.answer, workspace.path)) {
      if (considered++ >= 100) return changed
      try {
        let artifact = saved.get(`${runId}\0${artifactName(basename(path))}`)
        if (!artifact) {
          const canonical = await realpath(path)
          if (!inside(outputRoot, canonical)) continue
          const name = basename(canonical)
          artifact = saved.get(`${runId}\0${artifactName(name)}`) ?? await store.publishFile({ workspaceId: workspace.id, conversationId: conversation.id, runId }, {
            path: canonical, title: name, kind: imageExtensions.has(extname(canonical).toLowerCase()) ? 'image' : 'file',
          }, { allowedRoots: [workspace.path] })
          saved.set(`${runId}\0${artifact.name}`, artifact)
        }
        if (!(turn.artifacts ?? []).some((item) => item.id === artifact.id)) { (turn.artifacts ??= []).push(artifact); changed = true }
      } catch { /* Missing, incomplete, unsupported or unauthorized files never become claimed artifacts. */ }
    }
  }
  return changed
}

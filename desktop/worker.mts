import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runAgent } from './agent.mjs'
import { applyEvent, type Reply, type Request, type Turn } from './protocol.js'

const parent = process.parentPort
if (!parent || !process.argv[2]) throw new Error('请从店知应用启动 Agent。')

const profile = process.argv[2]
const workspace = join(profile, 'workspace')
const configDir = join(profile, 'agent-profile')
const historyFile = join(profile, 'conversation.json')
type Conversation = { sessionId?: string; turns: Turn[] }
let active: { id: string; controller: AbortController } | undefined

function reply(value: Reply) {
  parent!.postMessage(value)
}

async function load(): Promise<Conversation> {
  let raw: string
  try {
    raw = await readFile(historyFile, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { turns: [] }
    throw error
  }
  const saved: Conversation = JSON.parse(raw)
  for (const turn of saved.turns) {
    if (!turn.finished && !turn.error) turn.error = '上次回复尚未完成，可以重新提问。'
  }
  return saved
}

async function save(conversation: Conversation) {
  const temporary = historyFile + '.tmp'
  await writeFile(temporary, JSON.stringify(conversation), 'utf8')
  await rename(temporary, historyFile)
}

async function archiveConversation() {
  const archive = join(profile, 'conversations')
  await mkdir(archive, { recursive: true })
  try {
    await rename(historyFile, join(archive, `${randomUUID()}.json`))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function send(request: Extract<Request, { action: 'send' }>) {
  if (active) throw new Error('当前对话正在回复。')
  const controller = new AbortController()
  active = { id: request.runId, controller }
  const timeout = setTimeout(() => controller.abort(new Error('等待模型回复超时。')), 180_000)
  try {
    const conversation = await load()
    const previous = conversation.turns.slice(-12)
    const turn: Turn = { question: request.message, answer: '', tools: [], finished: false }
    const sessionId = conversation.sessionId
    conversation.sessionId = undefined
    conversation.turns = [...conversation.turns.slice(-49), turn]
    await save(conversation)
    try {
      await mkdir(workspace, { recursive: true })
      await mkdir(configDir, { recursive: true })
      conversation.sessionId = await runAgent({
        sessionId, workspace, configDir, controller, previous,
        message: request.message,
        emit(event) {
          applyEvent(turn, event)
          reply({ runId: request.runId, event })
        },
      })
      turn.finished = true
    } catch (error) {
      turn.error = controller.signal.aborted
        ? String(controller.signal.reason?.message ?? '已停止回复。')
        : error instanceof Error ? error.message : 'Agent 执行失败。'
      for (const tool of turn.tools) {
        if (tool.result === undefined) {
          tool.ok = false
          tool.result = { error: '调用已中断。' }
        }
      }
    }
    await save(conversation)
    if (turn.error) throw new Error(turn.error)
  } finally {
    clearTimeout(timeout)
    active = undefined
  }
}

parent.on('message', async ({ data }: { data: Request }) => {
  try {
    switch (data.action) {
      case 'history':
        reply({ id: data.id, value: (await load()).turns })
        return
      case 'send':
        await send(data)
        break
      case 'cancel':
        if (active?.id === data.runId) active.controller.abort(new Error('已停止回复。'))
        break
      case 'reset':
        if (active) throw new Error('请先停止当前回复。')
        await archiveConversation()
        break
    }
    reply({ id: data.id })
  } catch (error) {
    reply({ id: data.id, error: error instanceof Error ? error.message : '本地 Agent 请求失败。' })
  }
})

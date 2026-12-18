import type { TaskDefinition, TaskRunStatus } from '../task-contract.js'
import { scheduleLabel } from '../scheduler/schedule.js'

export type FeishuCommand =
  | { kind: 'chat' }
  | { kind: 'help' }
  | { kind: 'status' }
  | { kind: 'tasks' }
  | { kind: 'run'; ref: string }
  | { kind: 'stop'; ref: string }

const runStatusNames: Record<TaskRunStatus, string> = {
  queued: '等待执行', running: '执行中', succeeded: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断',
}

/** A deliberately small command surface: everything else is a normal question for the agent. */
export function parseCommand(raw: string): FeishuCommand {
  const clean = raw.trim().replace(/^[/／]+/, '')
  const [head = '', ...rest] = clean.split(/\s+/)
  const word = head.toLowerCase()
  const ref = rest.join(' ').trim()
  if (['帮助', 'help', '?', '？', '菜单', '使用说明'].includes(word)) return { kind: 'help' }
  if (['状态', 'status', '连接'].includes(word)) return { kind: 'status' }
  if (['任务', '任务列表', 'tasks', 'list', '定时任务'].includes(word)) return { kind: 'tasks' }
  if (['运行', '执行', 'run', 'start'].includes(word)) return { kind: 'run', ref }
  if (['停止', '取消', 'stop', 'cancel'].includes(word)) return { kind: 'stop', ref }
  return { kind: 'chat' }
}

export function helpText(): string {
  return [
    '我在飞书里接着店知干活：',
    '· 直接说需求，例如「分析本周冰拿铁销量为什么下降」',
    '· 查看定时任务：任务',
    '· 立即执行任务：运行 <任务编号前 8 位>',
    '· 取消执行：停止 <任务编号前 8 位>',
    '· 查看连接状态：状态',
    '',
    '结果较长时会分段发送；生成的文件和图表可以在桌面端查看。',
  ].join('\n')
}

export function resolveTask(tasks: TaskDefinition[], ref: string): { task?: TaskDefinition; error?: string } {
  const key = ref.trim().toLowerCase()
  if (!key) return { error: '请带上任务编号，例如：运行 a1b2c3d4。发送「任务」可以查看编号。' }
  const byId = tasks.filter((task) => task.id.toLowerCase().startsWith(key))
  if (byId.length === 1) return { task: byId[0] }
  if (byId.length > 1) return { error: '有多个任务的编号以这段字符开头，请多写几位。' }
  const byTitle = tasks.filter((task) => task.title.toLowerCase().includes(key))
  if (byTitle.length === 1) return { task: byTitle[0] }
  if (byTitle.length > 1) return { error: '匹配到多个任务，请改用任务编号。' }
  return { error: '没有找到这个任务，发送「任务」查看列表。' }
}

export function taskListText(tasks: TaskDefinition[], now = new Date()): string {  if (!tasks.length) return '还没有定时任务。可以在桌面端的「定时任务」页面创建。'
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const format = (value: string | undefined) => {
    if (!value) return '未安排'
    const at = new Date(value)
    return Number.isNaN(at.getTime()) ? '未安排' : formatter.format(at)
  }
  const lines = tasks.slice(0, 20).flatMap((task, index) => {
    const next = task.enabled ? `下次 ${format(task.nextRunAt)}` : '已暂停'
    const last = task.lastStatus ? runStatusNames[task.lastStatus] : '还没执行过'
    return [
      `${index + 1}. ${task.title}  [${task.id.slice(0, 8)}]`,
      `   ${scheduleLabel(task.schedule)} · ${next} · 上次 ${last}`,
    ]
  })
  const more = tasks.length > 20 ? ['', `还有 ${tasks.length - 20} 个任务，请在桌面端查看。`] : []
  return [`定时任务（${tasks.length}）`, ...lines, ...more, '', '回复「运行 编号」立即执行，「停止 编号」取消执行中的记录。'].join('\n')
}

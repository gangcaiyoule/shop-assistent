import { isAbsolute, join, relative, resolve } from 'node:path'
import type { TaskInput } from './task-contract.js'
import { builtinTools } from './shell-environment.mjs'

/** Unreferenced market research has no reason to discover local business files. */
export function taskResearchOnly(task: Pick<TaskInput, 'prompt' | 'references'>) {
  if (task.references?.length) return false
  const localRequest = /(?:读取|查看|检查|分析|结合|使用|根据|对比|比较)[^，。；\n]{0,20}(?:本地|工作目录|工作文件夹|附件|采购记录|进货记录|经营数据|表格)|(?:本地|工作目录|工作文件夹|附件|采购记录|进货记录|经营数据|表格)[^，。；\n]{0,12}(?:读取|分析|对比|比较)/
  return /调研|行情|市场|竞品|research/i.test(task.prompt) && !localRequest.test(task.prompt.replace(/(?:不要|无需|不必|禁止|不用|不需要)[^，。；\n]*/g, ''))
}

export function taskExecutionMessage(task: TaskInput, workspace: string) {
  const researchOnly = taskResearchOnly(task)
  return [
    `这是定时任务「${task.title}」。`,
    researchOnly
      ? '本次为网络调研。通过联网搜索、网页阅读和已接入渠道获取资料，不搜索或读取本地文件，不以本地采购记录替代市场行情。没有历史可比价格时明确说明，不能编造本店涨价事实。'
      : `仅当任务明确需要本地资料时，才读取原始工作文件夹 ${JSON.stringify(workspace)} 中与请求直接相关的资料；已附数据优先通过引用查询，不为市场调研遍历目录。`,
    '先说明调研范围，执行中简短汇报已取得的证据和正在核实的问题；网络渠道失败时继续其他可用来源并说明缺口。比较价格须核对日期、规格、单位和零售/批发条件，给出可回查来源。',
    '先完成用户要求的结论和建议。用户没有要求报告文件、数据底表或图表时直接用文字交付，不主动编写脚本或生成成套文件。需要文件时保存在当前独立执行目录的 outputs 内，并通过产物工具发布。',
    task.prompt,
  ].join('\n\n')
}

export function agentBuiltinTools(webEnabled = true, researchOnly = false) {
  return [...(researchOnly ? ['Write'] : builtinTools), ...(webEnabled ? ['WebSearch', 'WebFetch'] : [])]
}

export function sdkFailureMessage(event: { subtype: string; errors?: string[] }) {
  switch (event.subtype) {
    case 'success': return '模型返回了错误结果，任务未完成。已保留执行过程，可查看执行记录后重试。'
    case 'error_max_turns': return '已达到本轮工具调用轮数上限，任务未完成。已取得的文字和工具记录已保留，可据此缩小范围后重试。'
    case 'error_max_budget_usd': return '已达到本轮费用上限，任务未完成。已取得的文字和工具记录已保留。'
    case 'error_max_structured_output_retries': return '模型多次未能生成有效的结构化结果，已保留执行过程。'
    default: return `模型执行失败（${event.subtype}），已保留执行过程，可查看下方执行记录后重试。`
  }
}


export function researchOutputAllowed(workspace: string, filePath: unknown) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false
  const destination = relative(join(workspace, 'outputs'), resolve(workspace, filePath))
  return !!destination && destination !== '..' && !destination.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(destination)
}

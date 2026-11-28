import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
export const operations = ['add', 'subtract', 'multiply', 'divide'] as const
type Operation = typeof operations[number]

const script = `
const [operation, left, right] = process.argv.slice(1);
const a = Number(left), b = Number(right);
const result = { add: a + b, subtract: a - b, multiply: a * b, divide: a / b }[operation];
if (!Number.isFinite(result)) process.exit(2);
console.log(JSON.stringify({ value: result }));
`

export async function runCalculation(operation: Operation, left: number, right: number, signal: AbortSignal) {
  if (!operations.includes(operation) || !Number.isFinite(left) || !Number.isFinite(right)) {
    throw new Error('运算参数无效。')
  }
  if (operation === 'divide' && right === 0) throw new Error('除数不能为零。')
  const proc = await execute(process.execPath, ['-e', script, '--', operation, String(left), String(right)], {
    env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot },
    windowsHide: true,
    timeout: 5_000,
    maxBuffer: 4096,
    signal,
  }).catch(() => { throw new Error(signal.aborted ? '本地命令已取消。' : '本地运算失败。') })
  return JSON.parse(proc.stdout) as { value: number }
}

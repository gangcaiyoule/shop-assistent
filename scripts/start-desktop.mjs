import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

// Harness terminals inject ELECTRON_RUN_AS_NODE=1, block Chromium's Windows sandbox,
// and may not allow Electron to write its normal user-data directory.
const harnessTerminal = process.platform === 'win32' && (env.DSH_SHELL === '1' || Boolean(env.DSH_SESSION_ID))
const worktree = /[\\/]\.agents[\\/]worktrees[\\/]/.test(root)
const forwarded = process.argv.slice(2)
const args = []
let devProfile

function copyMissingTree(source, target) {
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = resolve(source, entry.name)
    const to = resolve(target, entry.name)
    if (entry.isDirectory()) copyMissingTree(from, to)
    else if (entry.isFile() && !existsSync(to)) copyFileSync(from, to)
  }
}

if (harnessTerminal || env.LANTERN_ELECTRON_NO_SANDBOX === '1') args.push('--no-sandbox')

if ((harnessTerminal || worktree) && !forwarded.some((arg) => arg.startsWith('--user-data-dir'))) {
  const profile = resolve(root, 'output', 'desktop-dev-profile')
  const source = resolve(env.APPDATA ?? '', 'shop-assistent', 'workbooks')
  const workbooks = resolve(profile, 'workbooks')
  mkdirSync(profile, { recursive: true })
  if (existsSync(source)) {
    try { copyMissingTree(source, workbooks) } catch { /* The empty dashboard still explains how to import a workbook. */ }
  }
  devProfile = profile
}

// Electron options must precede the application path. Keep non-option arguments
// after the path so they remain available to the application.
if (devProfile) args.push(`--user-data-dir=${devProfile}`)
args.push(...forwarded.filter((arg) => arg.startsWith('--')))
args.push(root)
args.push(...forwarded.filter((arg) => !arg.startsWith('--')))

const child = spawn(electron, args, { env, stdio: 'inherit', windowsHide: false })
child.on('error', (error) => {
  console.error(`无法启动 Lantern：${error.message}`)
  process.exitCode = 1
})
child.on('exit', (code) => {
  process.exit(code ?? 1)
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}

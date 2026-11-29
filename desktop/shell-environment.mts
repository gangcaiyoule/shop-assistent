import { access, mkdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

export const builtinTools = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'TaskOutput', 'TaskStop']

export async function findGitBash(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const configured = env.CLAUDE_CODE_GIT_BASH_PATH
  const path = env.PATH ?? env.Path ?? ''
  const candidates = configured ? [configured] : [
    ...path.split(delimiter).filter(Boolean).flatMap((entry) => {
      const directory = entry.replace(/^"|"$/g, '')
      return [join(directory, '..', 'bin', 'bash.exe'), join(directory, 'bash.exe')]
        .filter((candidate) => /[\\/]git[\\/]/i.test(candidate))
    }),
    join(env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'Git', 'bin', 'bash.exe'),
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      if ((await stat(candidate)).isFile()) return resolve(candidate)
    } catch { /* Try the next Git installation, never Windows' WSL bash.exe. */ }
  }
  throw new Error(configured
    ? 'CLAUDE_CODE_GIT_BASH_PATH 指向的 Bash 不可用，请检查路径后重启应用。'
    : '本机命令需要 Git Bash。请安装 Git for Windows，或在 .env 设置 CLAUDE_CODE_GIT_BASH_PATH 后重启应用。')
}

export async function prepareShell(workspace: string) {
  const bash = process.platform === 'win32' ? await findGitBash() : undefined
  if (!(await stat(workspace)).isDirectory()) throw new Error('工作文件夹不可用。')
  await Promise.all(['inputs', 'outputs'].map(async (directory) => {
    const path = join(workspace, directory)
    try { await mkdir(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await stat(path)).isDirectory()) throw error
    }
  }))
  return {
    ...process.env,
    ...(bash ? { CLAUDE_CODE_GIT_BASH_PATH: bash, PATH: `${dirname(bash)}${delimiter}${process.env.PATH ?? process.env.Path ?? ''}` } : {}),
    // The SDK may launch its CLI with Electron's executable in a packaged app.
    ELECTRON_RUN_AS_NODE: '1',
    // Redirected Python output on Windows otherwise uses the legacy code page.
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    // A desktop turn owns its commands: cancellation must not leave detached jobs.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  }
}

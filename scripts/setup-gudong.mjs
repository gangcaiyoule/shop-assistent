import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const profileIndex = process.argv.indexOf('--profile')
const environment = profileIndex >= 0 ? join(resolve(process.argv[profileIndex + 1]), 'gudong-xianyu', 'venv') : join(root, '.gudong-venv')
const python = join(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }

function run(file, args, quiet = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: root, env, windowsHide: true, stdio: quiet ? 'ignore' : 'inherit' })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${file} exited with ${code}`)))
  })
}
try {
  mkdirSync(dirname(environment), { recursive: true })
  if (!existsSync(python)) {
    console.log('正在准备 Python 3.12 独立环境…')
    let created = false
    try { await run('uv', ['venv', '--python', '3.12', environment]); created = true } catch { /* Fall back to an installed Python. */ }
    if (!created) {
      const candidates = process.env.GUDONG_PYTHON ? [[process.env.GUDONG_PYTHON, []]] : process.platform === 'win32' ? [['py', ['-3.12']], ['py', ['-3.13']], ['python', []]] : [['python3', []]]
      for (const [file, prefix] of candidates) {
        try {
          await run(file, [...prefix, '-c', 'import sys; assert sys.version_info >= (3, 11)'], true)
          await run(file, [...prefix, '-m', 'venv', environment]); created = true; break
        } catch { /* Try the next installed interpreter. */ }
      }
      if (!created) throw new Error('请先安装 Python 3.12 或 uv，然后重新准备服务。')
    }
  }
  console.log('正在安装固定版本的闲鱼后端依赖…')
  const requirements = join(root, 'integrations/gudong/requirements.lock')
  try { await run('uv', ['pip', 'sync', '--python', python, requirements]) }
  catch {
    await run(python, ['-m', 'ensurepip', '--upgrade'])
    await run(python, ['-m', 'pip', 'install', '-r', requirements])
  }
  await run(python, [join(root, 'integrations/gudong/install_node.py'), environment])
  const nodePath = join(environment, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
  env.PLAYWRIGHT_NODEJS_PATH = nodePath
  console.log('正在准备登录浏览器…')
  await run(python, ['-m', 'playwright', 'install', 'chromium', '--no-shell'])
  writeFileSync(join(environment, 'dianzhi-ready.json'), JSON.stringify({ version: 1, python, node: nodePath }))
  console.log('闲鱼服务已准备完成。')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

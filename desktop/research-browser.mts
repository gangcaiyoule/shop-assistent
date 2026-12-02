import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isPlaywrightSource, sourceLabels, researchLoginUrls, type ConnectedResearchSource } from './research-sources.js'

export const RESEARCH_EXTENSION_URL = 'https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk'

/** Explicit UI setup only: an isolated browser profile, with no account/cookie copying. */
export function researchBrowserExecutable() {
  const candidates = [
    process.env.SHOP_RESEARCH_BROWSER_PATH,
    process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)']!, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ...(process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : []),
    ...(process.platform === 'linux' ? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'] : []),
  ]
  const executable = candidates.find((entry): entry is string => !!entry && existsSync(entry))
  if (!executable) throw new Error('未找到 Chrome。请安装 Google Chrome，或在应用环境中配置 SHOP_RESEARCH_BROWSER_PATH。')
  return executable
}

export async function openResearchBrowser(profile: string, page: 'login' | 'extension', source: ConnectedResearchSource = 'xiaohongshu') {
  if (isPlaywrightSource(source)) throw new Error(sourceLabels[source] + '浏览器由调研服务管理，请使用对应渠道登录入口。')
  const executable = researchBrowserExecutable()
  const directory = join(profile, 'research', 'browser')
  await mkdir(directory, { recursive: true })
  const url = page === 'extension' ? RESEARCH_EXTENSION_URL : researchLoginUrls[source]
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ['--user-data-dir=' + directory, '--no-first-run', '--no-default-browser-check', '--new-window', url], {
      windowsHide: true, stdio: 'ignore',
    })
    child.once('error', () => reject(new Error('未能打开调研浏览器，请检查 Chrome 是否安装正确。')))
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

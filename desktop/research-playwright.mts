import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { researchBrowserExecutable } from './research-browser.mjs'
import { ResearchError } from './research-runtime.mjs'
import { researchLoginUrls, sourceLabels } from './research-sources.js'

export const SUNING_PROFILE_ID = 'playwright-suning'
export const XIANYU_PROFILE_ID = 'playwright-xianyu'
export type PlaywrightResearchSource = 'suning' | 'xianyu'
const hosts: Record<PlaywrightResearchSource, string[]> = {
  suning: ['www.suning.com', 'search.suning.com', 'product.suning.com', 'review.suning.com', 'passport.suning.com', 'loginst.suning.com'],
  xianyu: ['www.goofish.com', 'goofish.com', 'passport.goofish.com'],
}
export interface ResearchBrowserRuntime {
  connected(): boolean
  openLogin(url?: string): Promise<void>
  withPage<T>(signal: AbortSignal, task: (page: Page) => Promise<T>): Promise<T>
  disconnect(): Promise<void>
  dispose(): Promise<void>
}

/** One owner per persistent profile. No cookie export, extension, or CDP port. */
export function createResearchPlaywright(profile: string, options: {
  launch?: typeof chromium.launchPersistentContext
  executable?: () => string
  headless?: boolean
  source?: PlaywrightResearchSource
} = {}): ResearchBrowserRuntime {
  const source = options.source ?? 'suning'
  const label = sourceLabels[source]
  const home = researchLoginUrls[source]
  let context: BrowserContext | undefined
  let opening: Promise<BrowserContext> | undefined
  let loginPage: Page | undefined
  let resumeChallenge = false
  let disposed = false
  async function ensureContext() {
    if (disposed) throw new ResearchError('CANCELLED', '调研浏览器已关闭。')
    if (context) return context
    return opening ??= (async () => {
      try {
        const executablePath = (options.executable ?? researchBrowserExecutable)()
        const directory = join(profile, 'research', 'playwright', source)
        await mkdir(directory, { recursive: true })
        const env = { ...process.env }
        for (const key of Object.keys(env)) if (/ANTHROPIC|OPENAI|AUTH_TOKEN|API_KEY|COOKIE/i.test(key)) delete env[key]
        // Chrome is a separate program; it must not inherit Electron's Node mode.
        delete env.ELECTRON_RUN_AS_NODE
        const launched = await (options.launch ?? chromium.launchPersistentContext.bind(chromium))(directory, {
          executablePath, headless: options.headless ?? false, viewport: null,
          acceptDownloads: false, timeout: 25_000, env,
          // Let Chrome restore its own session cookies as well as persistent
          // cookies. No credential export/import is needed across app restarts.
          args: ['--restore-last-session'],
        })
        if (disposed) { await launched.close(); throw new ResearchError('CANCELLED', '调研浏览器已关闭。') }
        context = launched
        launched.once('close', () => { if (context === launched) { context = undefined; loginPage = undefined; resumeChallenge = false } })
        // Restoring a session must not accumulate a fresh home tab on each run.
        const restored = launched.pages()
        loginPage = restored.find((page) => page.url() !== 'about:blank') ?? restored[0]
        for (const page of restored) if (page !== loginPage) await page.close().catch(() => undefined)
        launched.setDefaultTimeout(8000)
        launched.setDefaultNavigationTimeout(20_000)
        return launched
      } catch (error) {
        if (error instanceof ResearchError) throw error
        throw new ResearchError('NEED_SETUP', '无法启动' + label + '专用 Chrome，请确认已安装 Chrome，且该浏览器资料未被其他进程占用。')
      } finally { opening = undefined }
    })()
  }
  async function disconnect() {
    const current = context ?? await opening?.catch(() => undefined)
    context = undefined
    loginPage = undefined
    resumeChallenge = false
    await current?.close()
  }
  return {
    connected: () => !!context,
    async openLogin(url = home) {
      const current = await ensureContext()
      if (!loginPage || loginPage.isClosed()) loginPage = current.pages().find((page) => page.url() === 'about:blank') ?? await current.newPage()
      await loginPage.bringToFront()
      // Preserve an existing challenge/login page when the user asks to resume it.
      if (url !== home || (!resumeChallenge && !/^https:\/\/(?:passport|loginst)\.(?:suning|goofish)\.com\//.test(loginPage.url()))) {
        try { await loginPage.goto(url, { waitUntil: 'domcontentloaded' }) }
        catch { throw new ResearchError('UPSTREAM_BROKEN', label + '页面未能打开，请检查浏览器中的页面和网络。') }
      }
    },
    async withPage(signal, task) {
      signal.throwIfAborted()
      let stopOpening: (() => void) | undefined
      let current: BrowserContext
      try {
        current = await Promise.race([ensureContext(), new Promise<never>((_, reject) => {
          stopOpening = () => reject(new ResearchError('CANCELLED', '调研已停止。'))
          signal.addEventListener('abort', stopOpening, { once: true })
          if (signal.aborted) stopOpening()
        })])
      } finally { if (stopOpening) signal.removeEventListener('abort', stopOpening) }
      signal.throwIfAborted()
      const page = await current.newPage()
      const close = () => { void page.close().catch(() => undefined) }
      signal.addEventListener('abort', close, { once: true })
      if (signal.aborted) close()
      page.on('popup', (popup) => { void popup.close().catch(() => undefined) })
      page.on('dialog', (dialog) => { void dialog.dismiss().catch(() => undefined) })
      // Subresources may use CDNs; only top-level automated navigation is constrained.
      try {
        await page.route('**/*', (route) => {
          const request = route.request()
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
            const url = new URL(request.url())
            if (url.protocol !== 'https:' || !hosts[source].includes(url.hostname) || url.port || url.username || url.password) return route.abort()
          }
          return route.continue()
        })
        signal.throwIfAborted()
        const result = await task(page)
        signal.throwIfAborted()
        return result
      } catch (error) {
        if (!signal.aborted && error instanceof ResearchError && ['NEED_LOGIN', 'PLATFORM_BLOCKED'].includes(error.code)) {
          if (loginPage && loginPage !== page) await loginPage.close().catch(() => undefined)
          loginPage = page
          resumeChallenge = true
          page.removeAllListeners('popup')
          await page.unrouteAll({ behavior: 'wait' })
        }
        throw error
      }
      finally {
        signal.removeEventListener('abort', close)
        if (loginPage !== page) await page.close().catch(() => undefined)
      }
    },
    disconnect,
    async dispose() { disposed = true; await disconnect() },
  }
}

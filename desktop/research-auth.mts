import { randomUUID } from 'node:crypto'
import type { ConnectedResearchSource, ResearchState } from './research-contract.js'
import { researchLoginUrls } from './research-sources.js'
import type { CliRun } from './research-runtime.mjs'
import type { ResearchBrowserRuntime } from './research-playwright.mjs'

export type AuthState = Extract<ResearchState, 'ready' | 'needs_login' | 'verification_required' | 'unknown' | 'rate_limited'>

/** Only a fixed reader runs in the page. Never returns names, cookies or API payloads. */
export async function readResearchAuth(source: ConnectedResearchSource): Promise<AuthState> {
  const visible = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].some((node) => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
  if (/频控|访问过于频繁|请求太频繁/.test(document.title)) return 'rate_limited'
  if (/安全验证|安全校验|验证中心/.test(document.title) || visible('#JDJRV-wrap, .JDJRV-wrap, #nc_1_wrapper, #baxia-dialog-content, iframe[src*="captcha"], iframe[src*="punish"]')) return 'verification_required'
  if (source === 'bilibili') {
    try {
      const response = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include', signal: AbortSignal.timeout(7000) })
      if (response.status === 412) return 'verification_required'
      if (response.status === 429) return 'rate_limited'
      if (!response.ok) return 'unknown'
      const result = await response.json()
      if (result.code === 0 && result.data?.isLogin === true) return 'ready'
      if (result.code === -101 || result.data?.isLogin === false) return 'needs_login'
      return 'unknown'
    } catch { return 'unknown' }
  }
  if (/^(passport|loginst)\./.test(location.hostname) || /\/login(?:\/|\.aspx|$)/.test(location.pathname)) return 'needs_login'
  const loggedIn: Record<string, string> = {
    xiaohongshu: '.user.side-bar-component a[href^="/user/profile/"]',
    jd: '#ttbar-login .nickname, #ttbar-login .link-logout, #ttbar-login a[href*="logout"], .ttbar-login .nickname',
    suning: 'span#username, a#username, .username-bar .username, a[href*="passport.suning.com"][href*="logout"]',
    xianyu: 'header a[href*="logout"], header [class*="userName"], [class*="header"] a[href*="logout"]',
  }
  if ([...document.querySelectorAll<HTMLElement>(loggedIn[source])].some((node) => node.getClientRects().length && node.innerText.trim() && !/^(?:请登录|登录|注册|游客)$/.test(node.innerText.trim()))) return 'ready'
  const gates: Record<string, string> = {
    xiaohongshu: '.login-container, .login-modal, .login-btn',
    jd: '#ttbar-login .link-login, #ttbar-login a[href*="passport.jd.com/new/login"]',
    suning: '#unlogin, .login-link[href*="passport"], .login a[href*="loginst"]',
    xianyu: '#alibaba-login-box, iframe[src*="passport.goofish.com/mini_login"], header [class*="loginButton"]',
  }
  return visible(gates[source]) ? 'needs_login' : 'unknown'
}

export async function checkResearchAuth(source: ConnectedResearchSource, options: { run: CliRun; profileId: string; browser?: ResearchBrowserRuntime }): Promise<AuthState> {
  const signal = AbortSignal.timeout(20_000)
  if (options.browser) {
    if (!options.browser.connected()) return 'unknown'
    return options.browser.withPage(signal, async (page) => {
      await page.goto(researchLoginUrls[source], { waitUntil: 'domcontentloaded', timeout: 12_000 })
      await page.waitForTimeout(1000)
      return page.evaluate(readResearchAuth, source)
    })
  }
  const scope = ['browser', '--session', 'shop-auth-' + randomUUID(), '--window', 'background']
  try {
    await options.run([...scope, 'open', researchLoginUrls[source]], { profileId: options.profileId, source, signal, timeout: 12_000 })
    const result = await options.run([...scope, 'eval', `async () => (${readResearchAuth.toString()})(${JSON.stringify(source)})`], { profileId: options.profileId, source, signal, timeout: 12_000 })
    return ['ready', 'needs_login', 'verification_required', 'rate_limited', 'unknown'].includes(String(result)) ? result as AuthState : 'unknown'
  } finally {
    await options.run([...scope, 'close'], { profileId: options.profileId, source, timeout: 3000 }).catch(() => undefined)
  }
}

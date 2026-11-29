import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk'

/** Own the SDK CLI's process tree, including Bash's Windows grandchildren. */
export function createSdkProcessOwner(signal: AbortSignal) {
  const children = new Set<ChildProcessWithoutNullStreams>()

  function stop() {
    for (const child of children) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue
      if (process.platform === 'win32') {
        // Run before the SDK kills its root; taskkill needs that root alive to
        // discover descendants. No shell interpolation or unrelated PID scan.
        spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000, stdio: 'ignore' })
      } else {
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* Already exited. */ }
      }
      if (child.exitCode === null) child.kill('SIGKILL')
    }
  }

  // Listener order matters on Windows: capture the tree before SDK cancellation.
  signal.addEventListener('abort', stop, { once: true })
  return {
    spawn(options: SpawnOptions) {
      signal.throwIfAborted()
      const child = spawn(options.command, options.args, {
        cwd: options.cwd, env: options.env, signal: options.signal,
        windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
      })
      children.add(child)
      return child
    },
    dispose() {
      signal.removeEventListener('abort', stop)
      children.clear()
    },
  }
}

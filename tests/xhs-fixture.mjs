export function fakeXhs(responder = async () => ({ feeds: [] }), options = {}) {
  let enabled = options.enabled ?? true
  let connected = enabled
  return {
    async status() { return { enabled, connected, message: '测试小红书 MCP', loginQrCode: options.qr } },
    async connect() { enabled = connected = true },
    async login() { enabled = connected = true },
    async check() { return options.check ? options.check() : 'ready' },
    async call(name, args, signal) {
      const value = await responder(name, args, signal)
      return value?.content ? value : { content: [{ type: 'text', text: JSON.stringify(value) }] }
    },
    async agentConfig() { return enabled ? { type: 'http', url: 'http://127.0.0.1:18060/mcp' } : undefined },
    async disconnect() { enabled = connected = false },
    async dispose() {},
    async cancelConnection() {},
    rememberReference() {}, clearReferences() {},
  }
}
export const xhsFeeds = () => ({ feeds: [{ id: 'note-1', xsecToken: 'PRIVATE_ACCESS_TOKEN', noteCard: { displayTitle: '探店笔记', user: { nickname: '作者' }, interactInfo: { likedCount: '12' } } }] })

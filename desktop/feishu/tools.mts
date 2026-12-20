import { tool } from '@anthropic-ai/claude-agent-sdk'

export function createFeishuContextTool(context: string | undefined) {
  return tool('feishu_get_current_context', '读取当前飞书会话最近的消息上下文。当前请求来自飞书时，先用这个工具核对“刚才、上面、这个、那个、继续”等指代，以及当前问题缺失的群聊背景。工具只返回当前绑定会话的消息，不发送消息。', {}, async () => ({
    content: [{ type: 'text' as const, text: context || '当前没有可用的飞书历史上下文。请基于当前消息回答，并说明必要的上下文缺口。' }],
  }))
}

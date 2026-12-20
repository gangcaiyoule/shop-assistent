export type FeishuTaskDecision =
  | { action: 'ignore'; reason: string }
  | { action: 'ask'; question: string }
  | { action: 'create'; goal: string; category: FeishuTaskCategory; confidence: number }

export type FeishuTaskCategory = 'sales' | 'product' | 'channel' | 'inventory' | 'operation'

const businessTerms: Record<FeishuTaskCategory, string[]> = {
  sales: ['销售额', '销售', '销量', '营业额', 'gmv', '订单', '成交'],
  product: ['商品', '单品', '品项', '冰拿铁', '咖啡豆'],
  channel: ['渠道', '外卖', '到店', '抖音', '小红书', '京东'],
  inventory: ['库存', '缺货', '备货', '存量', '原料'],
  operation: ['经营', '数据', '报表', '日报', '周报', '月报', '季度', '门店'],
}
const requestTerms = ['多少', '怎么样', '分析', '查询', '看看', '找找', '汇总', '统计', '对比', '比较', '为什么', '下降', '上升', '变化', '趋势', '情况', '整理', '复盘']
const casualPatterns = [/^(好的|好|收到|谢谢|感谢|哈哈|嗯|对|是的|明白|ok|okay)[！!。．.，, ]*$/i, /^(早上好|晚上好|大家好|辛苦了)[！!。．.，, ]*$/i]

export function evaluateFeishuMessage(text: string, chatType: string): FeishuTaskDecision {
  const clean = text.trim()
  if (!clean || casualPatterns.some((pattern) => pattern.test(clean))) return { action: 'ignore', reason: '普通寒暄' }
  if (chatType !== 'group') return { action: 'create', goal: clean, category: classify(clean), confidence: 1 }
  if (clean.length < 5) return { action: 'ignore', reason: '消息过短' }
  const category = classify(clean)
  const hasBusiness = Object.values(businessTerms).some((terms) => terms.some((term) => clean.toLowerCase().includes(term.toLowerCase())))
  const hasRequest = requestTerms.some((term) => clean.includes(term))
  if (!hasBusiness) return { action: 'ignore', reason: '不属于经营数据范围' }
  if (/发给|发送给|导出并发送|删除|修改|下单|退款/.test(clean)) return { action: 'ask', question: '这个动作涉及外发或业务变更。请明确确认目标对象和操作范围。' }
  if (!hasRequest) return { action: 'ignore', reason: '没有识别到待处理请求' }
  return { action: 'create', goal: clean, category, confidence: 0.9 }
}

function classify(text: string): FeishuTaskCategory {
  for (const [category, terms] of Object.entries(businessTerms) as [FeishuTaskCategory, string[]][]) {
    if (terms.some((term) => text.toLowerCase().includes(term.toLowerCase()))) return category
  }
  return 'operation'
}

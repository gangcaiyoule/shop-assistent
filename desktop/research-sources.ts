/** Shared channel metadata, safe to import in the renderer without validators. */
export const researchSources = ['taobao', 'jd', 'xiaohongshu', 'dianping', 'suning', 'xianyu', 'bilibili'] as const
export type ResearchSource = typeof researchSources[number]
export const sourceLabels: Record<ResearchSource, string> = { taobao: '淘宝', jd: '京东', xiaohongshu: '小红书', dianping: '大众点评', suning: '苏宁易购', xianyu: '闲鱼', bilibili: 'B站' }
export const connectedResearchSources = ['xiaohongshu', 'jd', 'suning', 'xianyu', 'bilibili'] as const
export type ConnectedResearchSource = typeof connectedResearchSources[number]
export const researchLoginUrls: Record<ConnectedResearchSource, string> = { xiaohongshu: 'https://www.xiaohongshu.com/explore', jd: 'https://www.jd.com', suning: 'https://www.suning.com/', xianyu: 'https://www.goofish.com/', bilibili: 'https://www.bilibili.com/' }
export const researchBackends: Record<ConnectedResearchSource, 'opencli' | 'playwright' | 'mcp'> = { xiaohongshu: 'mcp', jd: 'opencli', suning: 'playwright', xianyu: 'playwright', bilibili: 'opencli' }
export const isPlaywrightSource = (source?: ConnectedResearchSource) => !!source && researchBackends[source] === 'playwright'

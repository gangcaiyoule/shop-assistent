# B站调研接入

基于 `desktop` 创建 `feat/bilibili`。采用项目已有的 `@jackwener/opencli@2.0.3`，不新增 Python 或 Agent Reach 运行依赖。实现参考 Agent Reach 的按动作调度、渠道独立状态、登录复用及有界错误处理。

## 使用

在输入框的“对话工具”→“调研渠道”选择“B站”，按已有指南打开专用 Chrome、安装 OpenCLI 扩展、绑定浏览器。需要登录或验证时，由用户本人在该浏览器完成，再通过“登录或处理验证”恢复查询。登录资料保留在本机浏览器，不导出到模型和工具记录。

工具仍为 `research`，使用 `sources=["bilibili"]`、`kind="video"`：

| action | 输入 | 结果 |
| --- | --- | --- |
| search | query、可选 limit（默认5，上限20） | 当前首个搜索页的标题、作者、链接、发布时间、时长、实际取得的统计 |
| read | target、可选 page（默认链接中的p或1） | 视频元信息和简介；不是逐字稿 |
| comments | target、可选 limit（默认20，上限50）、parentCommentId | 首个接口页评论样本；指定父评论时返回楼中楼样本 |
| subtitle | target、可选 page、language、limit（默认50，上限50）、subtitleOffset（默认0） | 单个分P、单条轨道的字幕片段及时间轴、语言、AI/CC类型 |

`target` 支持搜索返回的本地 `refId`、完整 HTTPS 视频链接及12位 BV 号。完整链接保留 `p`，清除无关查询参数。不支持 `b23.tv` 短链、用户主页和番剧链接，请使用展开后的普通视频链接。

字幕返回 `totalSegments`，仍有后续片段时返回 `nextSubtitleOffset`。将其作为下一次 `subtitleOffset` 继续读取。每次调用仍请求该字幕轨道，再截取所需片段；这不是上游增量分页。请求指定语言时，不接受上游自动回退的其他语言。不同调用间如视频字幕发生变化，片段偏移可能变化。

B站暂不支持 `sort`、`publishTime`、`withReplies`。评论回复需显式指定 `parentCommentId`，不承诺自动读完整回复树。未读到的统计和时间留空；发布时间不以采集时间代替。字幕和简介都不代表已理解视频画面。

## 实现

- `desktop/research-bilibili.mts`：链接与参数校验，搜索、详情、评论、字幕数据规范化。
- 搜索使用 OpenCLI `browser open/eval/close`，复用上游 `clis/bilibili/utils.js` 的 WBI 签名函数，校验原始 HTTP 状态和 API code。上游 search 适配器直接映射 `data.result`，可能把非零 code 误变成空列表，本项目不采用该行为。
- 匿名 `/nav` 返回 `-101` 时可能仍提供公开 WBI 密钥，不能据此断言搜索必须登录。搜索接口本身的登录错误仍正常返回 `NEED_LOGIN`。
- 详情、评论和字幕使用现有 OpenCLI B站只读命令，固定参数数组调用，JSON输出，短生命周期页面。搜索关闭自己创建的随机会话，取消后清理有独立的5秒上限。
- B站渠道独立绑定、限流冷却和失败状态，遵守联网开关；各请求留10秒间隔。验证或登录错误后停止该渠道自动尝试，待本人恢复；限流冷却跨应用重启保存。
- 绑定变化后清除该渠道引用。正文与工具事件仅返回选定字段，不透传原始接口对象、Cookie 或签名链接。
- 上游签名助手通过固定安装路径加载，依赖已锁定的 OpenCLI 2.0.3 包布局；升级 OpenCLI 时需重新验收。

## 验证记录（2026-12-01，Asia/Shanghai）

- `npm ci` 和 `frontend` 下 `pnpm install --frozen-lockfile` 完成。
- 调研回归63项通过，其中新增B站13项；覆盖匿名签名、错误不冒充空结果、详情身份核对、评论父子关系、字幕分段续读、语言回退拒绝、联网关闭、取消清理、独立绑定和冷却持久化。
- `npm run desktop:build`：桌面 TypeScript 与前端生产打包通过。
- `node tests/research-bilibili-ui.mjs`：生产前端配合模拟IPC，验证渠道选择、指南、本人登录和检测入口、字幕流程节点、来源打开和600px窄窗口；截图位于 `output/bilibili-smoke/`。这不是实际Electron IPC在线验收。
- `node tests/research-bilibili-live.mjs`：通过一个已连接的真实 OpenCLI 浏览器，搜索“商用咖啡机 评测”取得2条，读取首条视频简介成功，评论取得3条。该视频字幕返回 `NEED_LOGIN`，已停止，没有代登录、切换后端或重试该登录限制。规范化结果记录在 `output/bilibili-live/results.json`。
- 登录后字幕在线读取、真实楼中楼读取、多P在线读取、完整Electron交互与Windows安装包运行尚未验收。

在线探测脚本要求恰好一个已连接、版本兼容的 OpenCLI 浏览器；使用独立临时绑定，不改店知现有渠道设置。可通过 `BILIBILI_TEST_QUERY` 指定搜索词。所有调用错误均停止后续业务探测，脚本以非零码表示未全部通过，具体结果以记录为准。默认不在 `test:research` 自动运行在线探测。

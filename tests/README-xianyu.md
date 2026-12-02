# 闲鱼浏览器调研

分支：`feat/xianyu`，基于 `desktop`。

## 使用方式

在店知输入框的“调研渠道”选择“闲鱼”，打开专用 Chrome，由本人完成登录，再回到店知提问，例如“查一下闲鱼上的商用制冰机，先看 5 个商品”。

工具仍为 `research`，`sources=["xianyu"]`，`kind="product"`。支持 `sources`、`search` 和 `read`；详情读取使用搜索结果中的 `refId`，也可输入 `https://www.goofish.com/item?id=数字`。暂不支持评价、留言、排序、日期或地域筛选。

AI 从本次页面观察提供的候选操作中选择搜索、滚动、展开描述或结束；程序验证候选入口，再由 Playwright 执行。关键词来自工具输入，模型不能生成任意 JavaScript、选择器或站外导航。商品详情由外层 Agent 通过 `read` 打开。

每个站点独立保存浏览器资料。闲鱼目录为 `<profile>/research/playwright/xianyu`，苏宁旧目录保持不变。断开渠道关闭连接并使引用过期，但保留本地登录资料；登录过期、验证和限流会返回相应状态。一个渠道的错误不会使其他渠道的查询结果丢失。

结果仅代表采集时网页显示的标价和文字。未知价格、成色、卖家或运费字段不补猜；不把想要数视为销量，也不把标价视为成交价。推荐商品不应混入搜索结果，登录／验证弹窗优先于“无结果”判断。模型不读取账号 Cookie 或登录表单值。

## 验证命令

```powershell
npm ci
pnpm --dir frontend install --frozen-lockfile
npm run desktop:build
npm run test:research
npm run test:research:browser
node tests/research-desktop-smoke.mjs
```

`research-xianyu.test.mjs` 验证服务接入、输入限制、独立状态、冷却与连接生命周期；`research-xianyu-browser.test.mjs` 使用合成页面验证 DOM 提取、候选操作、登录／验证识别、推荐排除与取消。合成页面测试不能替代账号登录后的真实页面验收，尤其详情页面的选择器仍需要在线核实。

真实模型决策检查（调用配置好的模型，不访问闲鱼）：

```powershell
node --env-file=本人的本地配置文件 tests/research-xianyu-agent-live.mjs
```

显式运行网站验收，使用独立的验收浏览器资料：

```powershell
node --env-file=本人的本地配置文件 tests/research-xianyu-live.mjs --login --ai --keep-open
```

本人登录完成后，在终端按回车。脚本搜索“商用制冰机”，若取得商品则读取首个详情；记录输出到 `output/xianyu-live/results.json`。遇到登录或验证即停止该次请求，需本人处理后重新运行，不绕过验证。去掉 `--ai` 会使用固定候选顺序，仅用于区分页面适配问题和模型决策问题，不代表已验证 AI 全链路。

## 当前证据边界

2026-12-01 已人工核查未登录的公开首页与搜索跳转，观察到搜索地址、搜索框类名前缀、商品卡片结构、推荐区域，以及登录 iframe 与验证 iframe。未登录时的推荐商品不作为搜索成功证据。账号登录后的搜索、详情与会话重启复用，需要用上述在线验收补充真实结果；未取得记录前不得宣称在线闭环已通过。

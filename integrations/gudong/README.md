# GuDong2003 闲鱼服务接入

店知复用 `GuDong2003/xianyu-auto-reply-fix` 的完整 Python 后端与管理页面，不再维护自己的闲鱼 WebSocket、AI 回复循环或发货执行器。固定源码版本 `7dd6fc253b9c0e6dda3eca46fce9a9adfdebc9b8`，来源与下载校验值见 `upstream.json`。上游源码位于 `vendor/gudong-xianyu`，保留原版权和 AGPL 许可证；未带入 GitHub 工作流。

## 首次使用

1. 安装 Python 3.12，或安装 `uv`（可自动准备 Python 3.12）。
2. 在店知进入「闲鱼托管」，点击「准备闲鱼服务」。首次下载 Python 依赖、独立 Node 24.22.3 和 Playwright Chromium；准备期间可以继续使用其他模块。
3. 准备完成后点击「启动闲鱼服务」。工作台会建立一次性本机会话，无需输入上游默认的 admin 密码。
4. 在上游工作台的账号管理中扫码登录闲鱼。配置 AI 模型、商品回复、卡券内容和发货规则；核对规则后再启用账号。
5. 单个账号的接待、暂停和发货在工作台中管理。「停止服务」会停止整个闲鱼后端；关闭店知也会停止后端。

开发环境可以在仓库根目录执行 `npm run gudong:setup`，将独立环境安装到被 Git 忽略的 `.gudong-venv`。桌面中的准备按钮会安装到应用资料目录 `gudong-xianyu/venv`，无需修改系统 Python/Node。`GUDONG_PYTHON` 可以指定创建虚拟环境所用的 Python 可执行文件。

「服务已启动」只表示本地后台可用，不能代表某个闲鱼账号已连接或自动回复已开启。后者以工作台内的账号状态为准。退出后台登录后，可使用外层「刷新工作台」重新建立会话。

## 数据与生命周期

- 所有新数据位于应用资料目录 `gudong-xianyu`。SQLite 数据库为 `data/xianyu_data.db`，加密密钥由上游管理；备份时应保留整个资料目录。
- 固定版本源码复制到资料目录 `source/<commit>` 后运行，上传、日志和可编辑配置不写入安装目录。服务启动日志为 `gudong-xianyu/service.log`，上游自身的详细日志位于运行副本的 `logs`。
- 服务仅监听 `127.0.0.1` 的动态端口。店知控制接口使用随机进程密钥；进入页面的票据有效期 60 秒且只能用一次。密钥不写入 IPC 状态或日志。
- 每次启动都将保存的闲鱼账号设为暂停，不自动恢复交易任务。上游默认管理员密码被替换为随机值，店知通过一次性票据建立上游原生会话。
- 原 `xianyu-store`、`managed-stores/xianyu`、`store-runtime` 资料保留，不导入 Cookie、不回放旧消息，也不自动启用新引擎。旧配置与交付记录未自动迁移；已有订单应先在闲鱼核对交付情况，再配置新引擎。
- 闲鱼调研功能继续使用独立的原有 `research-*` 读取链路。新后端与旧调研不共享 Cookie 或账号状态。
- 旧版本店知若仍在运行，测试新引擎前应先暂停旧版托管，避免两个应用同时回复同一账号。

## 上游和接入边界

`serve.py` 只负责本地服务、桌面会话、初始暂停、退出清理和运行配置。账号管理、二维码登录、AI 配置、消息收发、订单、交付和确认发货均使用上游实现。上游启动器 `Start.py` 没有运行，避免其启动前自动安装或自动恢复账号；复用的是其 `CookieManager` 与 FastAPI 应用。

## 嵌入模式

店知把上游页面嵌在工作台内容区里，外壳（侧栏、页头标题、版本与更新入口）由店知提供。`?embed=1` 时 `serve.py` 注入 `embed.css` 与 `embed.js`，不修改 `vendor/gudong-xianyu` 的源文件：

- `embed.css` 隐藏上游侧栏、移动端菜单、暗色开关和 section 标题，并把颜色、字体、圆角、阴影对齐店知的设计 token。
- `embed.js` 包一层 `showSection()`，只放行「概览、接待、订单、商品、交付、账号」六个 section；父窗口通过 `postMessage` 切页，iframe 就绪后回报 `ready` 与当前 `section`。
- 「在浏览器打开」不带 `embed=1`，保留上游完整导航；否则独立标签页里无法操作。
- 上游升级时需同步检查这两份注入资产：section id、`.content-header` 与 `.content-section` 的结构都可能变化。


依赖锁定在 `requirements.lock`。独立 Node 的 Windows x64 下载采用固定 SHA-512 校验。浏览器由锁定版本的 Playwright 安装。运行副本默认关闭上游外部商品详情服务；商品资料在工作台中配置。工作台原有的阻塞式 Chart.js CDN 脚本替换为本地固定版本 4.5.1，保留其 MIT 许可证；不修改上游 HTML 源文件。

升级时应更新 `vendor/gudong-xianyu`、`upstream.json`、`gudong-runtime.mts` 与 `serve.py` 的固定版本常量，重新锁定依赖并执行真实后台集成验证。上游热更新/重启写接口在桌面宿主中返回明确提示，防止修改固定版本或启动脱离店知管理的进程。不要从多个项目拼接消息或发货核心，也不要在启动时自动拉取上游最新代码。

## 验证

```powershell
npm run gudong:setup
npm run test:xianyu-store
npm run desktop:build
npm run test:xianyu-store:ui
```

后台集成测试使用临时资料目录，真实启动固定版本的 Python 后端，验证会话票据、鉴权、接口、数据库持久化、重启暂停与服务退出；不登录真实闲鱼账号或发消息。未准备开发环境时，后台集成用例会明确跳过。UI 测试运行真实 Electron 与后端，检查嵌入工作台、账号/回复/交付页面以及窗口尺寸变化。

真实闲鱼接收消息、AI 回复、付款后交付和确认发货需要本人扫码及测试买家验收。仅通过本地启动和页面检查不代表平台端交付已验证。

## 许可证

上游采用 AGPL-3.0，全文见 `vendor/gudong-xianyu/LICENSE`。桌面集成脚本直接导入上游，按 AGPL-3.0 提供源代码。分发集成版、修改版，或通过网络提供其功能时，应保留版权和许可证并提供对应源码。本仓库原有模块的版权与原始许可声明继续保留；集成发行时不能仅使用根 `package.json` 的 ISC 字段描述整个发行物。见根目录 `THIRD_PARTY_NOTICES.md`。

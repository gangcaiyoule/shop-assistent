# 店知 · 小店经营诊断助手

## Windows 桌面版

桌面版沿用现有的诊断对话和工具卡片。应用在本机启动 TypeScript Agent，把会话和工具记录保存在本机，并通过配置的模型网关获取回复。销量区域目前显示空态。

开发运行需要 Node.js 22.12+ 和 pnpm。在仓库根目录执行：

```powershell
npm ci --include=optional
pnpm --dir frontend install --frozen-lockfile
npm run desktop:start
```

开发版支持读取仓库根目录的 `.env`。首次配置可复制根目录的 `.env.example` 为 `.env`，再填入模型网关配置和凭据。修改配置后重新打开应用。

输入「请调用本地计算工具计算 37 乘以 19」，可查看真实调用及结果。当前执行入口只接受四则运算及两个数字参数。关闭并重开窗口后，最近的对话和工具记录从本机恢复。

## Windows 打包

运行 `npm run desktop:pack`，Windows x64 安装包输出到 `release/`。运行打包版时，将模型配置放在 `%APPDATA%\shop-assistent\.env`。如果启动时指定了 Electron 用户数据目录，就把配置放到指定目录。

## 技术结构

```text
frontend/      React 界面、聊天和工具卡片
desktop/       Electron 主进程、本地 Agent、进程通信和会话记录
desktop-dist/  桌面端编译产物
release/       Windows 打包产物
```

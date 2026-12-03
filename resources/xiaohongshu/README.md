# 小红书 MCP Windows 兼容构建

上游：https://github.com/xpzouying/xiaohongshu-mcp

上游版本：v2.8.0（795641f9ef051d8514b0ded54caf5a1658ce01b2）。本地构建版本：v2.8.0-dianzhi.1。

许可证：上游 Apache-2.0 见 LICENSE；修改的 headless_browser v0.4.0 为 MIT，见 headless-browser.LICENSE。修改声明见 NOTICE。

Windows x64 文件：v2.8.0-dianzhi.1/xiaohongshu-mcp-windows-amd64.exe

SHA-256：254a1a390f838bac8c17b5afbd7d629d5a6fd336ccbf2ffec898fd1caab84dd7

## 兼容修复

上游 leakless v0.9.0 在启动浏览器前绑定固定端口 2978，失败后无限循环。当 Windows 保留端口范围覆盖 2978（本机为 2881–2980）时，MCP 能正常启动和列工具，但无法打开浏览器、取二维码或调研。

在 headless_browser 的 launcher.New() 后增加 Leakless(false)，由店知已有的进程树管理负责取消、断开和退出清理。不修改操作系统设置、不改动浏览器本身。具体补丁见 windows-compat.patch。

## 重建与打包

有兼容二进制时，npm run xhs:install 仅校验它。缺少时，需要 Git 和支持自动下载 Go 1.27.4 工具链的 Go，脚本克隆固定上游 commit、go mod vendor，通过 Go overlay 对 vendor 副本施加补丁，使用 CGO_ENABLED=0、-trimpath、空 buildid 构建。不会修改全局模块缓存。

强制重建：node scripts/build-xhs.mjs

构建产物不提交 Git，通过 electron-builder 的 extraResources 附带。普通用户无需安装 Go。安装包缺少兼容程序时报告重新安装，不再下载已知在该 Windows 环境挂起的原版作为替代。

上游首次运行仍会下载并校验自己的专用浏览器，账号资料通过 COOKIES_PATH 保存在店知应用资料目录。

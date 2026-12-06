# 闲鱼托管验证

本分支使用固定版本的 GuDong2003 后端，旧托管引擎及对应模拟协议测试已删除。

```powershell
npm run gudong:setup
npm run test:xianyu-store
npm run test:xianyu-store:ui
```

`gudong-runtime.test.mjs` 验证服务契约、旧资料保留、真实 Python 后端的会话与鉴权、账号/规则/订单接口、重启暂停与进程退出。完整后端用例需要先准备开发环境，否则明确跳过，不将跳过视为后端已验证。

`gudong-desktop-smoke.mjs` 使用临时 Electron 用户目录，验证实际 preload/main/worker、上游嵌入页面、桌面会话刷新、窄窗口与停止操作。截图位于 `output/gudong-desktop`。测试不登录真实闲鱼、不调用模型或发送顾客消息。

真实平台验收另行完成：本人扫码、测试买家发咨询、AI 回复、付款后一次交付和平台订单确认发货。执行真实测试前先暂停其他版本的同账号托管。

详见 [接入说明](../integrations/gudong/README.md)。

# 闲鱼托管接入

闲鱼托管已替换为 GuDong2003 的本地 Python 后端与原生工作台。店知不再运行原有的 `store-service`、WebSocket、AI 决策或浏览器发送执行器。

- `gudong-contract.ts`：仅开放 status、prepare、start、stop、session、openBrowser 六个服务命令；没有任意 URL、Python 命令或平台消息发送的 IPC。
- `gudong-runtime.mts`：准备独立环境、启动固定版本副本、校验健康状态、建立桌面会话、停止进程树与退出清理。
- `integrations/gudong/serve.py`：启动上游 CookieManager 与 FastAPI，附加受保护的本机控制接口，账号初始暂停。
- `frontend/src/desktop/xianyu`：本机服务控制和隔离的工作台页面。页面使用上游接口管理账号、规则、消息、订单和交付。
- `vendor/gudong-xianyu`：固定 commit 的上游源码与原许可证；核心业务没有跨语言重写。

主进程只对运行时返回并校验的本机地址执行浏览器打开。工作台 iframe 不获得 Electron preload 或 Node 能力。Python 仅监听回环地址，控制密钥不返回页面，桌面进入票据短期且单次有效。

原账号资料、规则和已交付订单记录保留，但不自动迁移到新数据库。启动不恢复旧消息、不导入 Cookie、不启用账号；新规则启用前需人工核对已有订单。原 `research-*` 闲鱼读取链路独立保留。淘宝、苏宁托管尚未接入。

安装、资料位置、许可证、升级与测试细节见 [接入说明](../integrations/gudong/README.md)。

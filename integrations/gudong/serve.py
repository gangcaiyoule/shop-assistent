"""Local desktop host for an unmodified, pinned GuDong2003 backend.

Only lifecycle and desktop sign-in are adapted here. Account, chat, AI and
delivery execution remain in the upstream source tree.
"""
import asyncio
import hmac
import json
import os
from pathlib import Path
import secrets
import sys
import time


async def serve():
    source = Path(sys.argv[1]).resolve()
    port = int(sys.argv[2])
    control = os.environ.pop("DIANZHI_GUDONG_CONTROL")
    parent_pid = int(os.environ.pop("DIANZHI_GUDONG_PARENT", str(os.getppid())))
    sys.path.insert(0, str(source))
    from utils.node_runtime import configure_playwright_node
    configure_playwright_node()

    from config import config
    # Runtime-only overrides: never write into the vendored source or import an
    # old account automatically. Desktop service listens only on loopback.
    config.set("AUTO_REPLY.api.host", "127.0.0.1")
    config.set("AUTO_REPLY.api.port", port)
    config.set("AUTO_REPLY.api.url", f"http://127.0.0.1:{port}/xianyu/reply")
    config.set("ITEM_DETAIL.auto_fetch.enabled", False)

    from db_manager import db_manager
    # Every app launch starts paused; upstream's UI explicitly enables accounts.
    for account in db_manager.get_all_cookies():
        db_manager.save_cookie_status(account, False)
    db_manager.update_user_password("admin", secrets.token_urlsafe(48))
    db_manager.set_system_setting("registration_enabled", "false")

    import cookie_manager
    cookie_manager.manager = cookie_manager.CookieManager(asyncio.get_running_loop())
    import reply_server
    from fastapi import HTTPException, Request
    from fastapi.responses import HTMLResponse, FileResponse, JSONResponse
    from fastapi.routing import APIRoute
    import uvicorn

    # FastAPI inspects route annotations in module globals.
    globals()["Request"] = Request
    app = reply_server.app
    tickets = {}
    server = None

    # Embedded mode keeps upstream's content area only: 店知 supplies the shell,
    # the section header, and the navigation. Assets stay outside the vendored
    # source tree so upgrades never merge into them.
    embed_root = Path(__file__).parent
    embed_style = (embed_root / "embed.css").read_text(encoding="utf-8")
    embed_script = (embed_root / "embed.js").read_text(encoding="utf-8")

    # Upstream's blocking Chart.js CDN script prevents the entire UI loading
    # without CDN access. Serve a pinned local copy; keep source files unchanged.
    async def desktop_index(request: Request):
        html = (source / "static/index.html").read_text(encoding="utf-8")
        html = html.replace("https://cdn.jsdelivr.net/npm/chart.js", "/dianzhi/chart.js")
        if request.query_params.get("embed") == "1":
            html = html.replace("</head>", f"<style data-dianzhi-embed>{embed_style}</style></head>")
            html = html.replace("</body>", f"<script data-dianzhi-embed>{embed_script}</script></body>")
        return HTMLResponse(html, headers={"Cache-Control": "no-store"})
    app.router.routes.insert(0, APIRoute("/", desktop_index, methods=["GET"], include_in_schema=False))

    @app.get("/dianzhi/chart.js", include_in_schema=False)
    async def chart_script():
        return FileResponse(Path(__file__).parent / "assets/chart.umd.js", media_type="application/javascript")

    def authorize(request):
        if not hmac.compare_digest(request.headers.get("x-dianzhi-control", ""), control):
            raise HTTPException(status_code=401, detail="Desktop authorization required")

    @app.get("/dianzhi/health", include_in_schema=False)
    async def health(request: Request):
        authorize(request)
        return {"ready": True, "engine": "gudong2003", "commit": "7dd6fc253b9c0e6dda3eca46fce9a9adfdebc9b8"}

    @app.post("/dianzhi/session", include_in_schema=False)
    async def create_session(request: Request):
        authorize(request)
        now = time.monotonic()
        for value, entry in list(tickets.items()):
            if entry[0] < now:
                tickets.pop(value, None)
        ticket = secrets.token_urlsafe(32)
        # The embedded workbench hides upstream's navigation; the browser escape
        # hatch keeps it so a standalone tab stays usable.
        tickets[ticket] = (now + 60, request.query_params.get("embed") == "1")
        return {"url": f"http://127.0.0.1:{port}/dianzhi/enter?ticket={ticket}"}

    @app.get("/dianzhi/enter", include_in_schema=False)
    async def enter(request: Request):
        ticket = request.query_params.get("ticket", "")
        entry = tickets.pop(ticket, None)
        if entry is None or time.monotonic() > entry[0]:
            raise HTTPException(status_code=401, detail="请从店知重新打开闲鱼工作台。")
        user = db_manager.get_user_by_username("admin")
        token = reply_server.generate_token()
        session = {"user_id": user["id"], "username": user["username"], "is_admin": True}
        reply_server.SESSION_TOKENS[token] = {**session, "timestamp": time.time()}
        # Values are generated identifiers only; script escaping prevents future
        # account/profile changes from turning this bootstrap into HTML injection.
        state = json.dumps({"token": token, "user": session}).replace("<", "\\u003c")
        target = json.dumps("/?embed=1" if entry[1] else "/")
        return HTMLResponse(
            "<!doctype html><html lang='zh-CN'><meta charset='utf-8'>"
            "<title>正在打开闲鱼工作台</title><script>const s=" + state + ";"
            "localStorage.setItem('auth_token',s.token);"
            "localStorage.setItem('user_info',JSON.stringify(s.user));"
            "location.replace(" + target + ");</script></html>",
            headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
        )

    @app.post("/dianzhi/shutdown", include_in_schema=False)
    async def shutdown(request: Request):
        authorize(request)
        server.should_exit = True
        return {"stopping": True}

    @app.middleware("http")
    async def desktop_boundary(request: Request, call_next):
        # Reject DNS rebinding and browser cross-origin writes. The renderer is
        # file://, while the embedded upstream UI and all its API calls are local.
        if request.headers.get("host") != f"127.0.0.1:{port}":
            return HTMLResponse("Invalid local host", status_code=403)
        origin = request.headers.get("origin")
        if origin and origin != f"http://127.0.0.1:{port}":
            return HTMLResponse("Invalid local origin", status_code=403)
        # Upstream hot-update/restart would alter the pinned copy or spawn an
        # unmanaged Start.py process. Desktop upgrades own this lifecycle.
        if request.method != "GET" and request.url.path.startswith("/api/update/"):
            return JSONResponse({"success": False, "message": "店知使用固定版本的闲鱼服务，请通过店知更新后端。"}, status_code=409)
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, access_log=False, log_level="warning"))
    # Parent death/forced worker termination must not leave trading tasks running.
    async def watch_parent():
        import psutil
        try:
            # Windows venv launchers may be the immediate OS parent. Watch the
            # actual desktop worker instead, including its process identity.
            parent = psutil.Process(parent_pid)
            while parent.is_running():
                await asyncio.sleep(2)
        except psutil.NoSuchProcess:
            pass
        server.should_exit = True
    watcher = asyncio.create_task(watch_parent())
    try:
        await server.serve()
    finally:
        watcher.cancel()
        tasks = list(cookie_manager.manager.tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        db_manager.conn.close()


if __name__ == "__main__":
    asyncio.run(serve())

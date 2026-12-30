"""Capture the built Murmur UI without starting the API server."""
import argparse
import html
import threading
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, urljoin

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "apps/web/dist"
OUTPUT = ROOT / "preview-captures"
CASES = [
    *[(f"{device}-proxies-{kind}{theme}", "代理与网络 · "+("新建代理" if kind else "分流规则"), "proxies","none",".proxy-admin .setting-row")
      for device in ("mobile","tablet","desktop") for theme in ("dark","light") for kind in ("","modal-")],
    ("mobile-settings-probe-light","全部测速","settings","none",".servers-panel"),
    ("mobile-proxies-test-dark","代理连通性","proxies","none",".proxy-admin .setting-row"),
    ("desktop-proxies-edit-light","编辑代理","proxies","none",".proxy-admin .setting-row"),
    ("tablet-settings-light","服务器档案 · 浅色","settings","mini",".servers-panel"),
    ("desktop-settings-modal-light","媒体桥代理","settings","none",".servers-panel"),
    ("mobile-settings-modal-dark","新增档案","settings","none",".servers-panel"),
    *[(f"{device}-sources-{theme}", "源管理 · "+label, "sources", "mini", ".source-card")
      for device in ("mobile","tablet","desktop") for theme,label in (("dark","深色"),("light","浅色"))],
    ("mobile-source-scan-dark", "扫描进度", "sources", "none", ".source-card"),
    ("mobile-source-add-light", "添加源", "sources", "none", ".source-card"),
    ("desktop-source-switch-dark", "切换在线源", "sources", "none", ".source-card"),
    ("mobile-source-off-dark", "全部停用", "sources", "none", ".source-card"),
    ("mobile-home-dark", "首页", "home", "mini", "article img"),
    ("mobile-discover-dark", "在线发现", "discover", "mini", ".discovery-cards img"),
    ("mobile-player-cover-dark", "全屏播放 · 封面", "home", "cover", ".artwork img"),
    ("mobile-player-lyrics-dark", "全屏播放 · 双语字幕", "home", "lyrics", ".lines button small"),
    ("mobile-me-dark", "我的", "me", "mini", ".profile"),
    ("mobile-auth-error-dark", "登录报错", "auth-error", "none", ".auth .error-box"),
    ("desktop-home-dark", "桌面首页 · 深色", "home", "mini", "article img"),
    ("desktop-home-light", "桌面首页 · 浅色", "home", "mini", "article img"),
    *[(f"{device}-users-{theme}", "用户与权限 · "+label, "users", "mini", ".users-admin .entity-row")
      for device, theme, label in (("mobile","dark","深色"),("mobile","light","浅色"),("tablet","dark","深色"),
                                   ("desktop","dark","深色"),("desktop","light","浅色"))],
    ("desktop-users-invite-dark", "生成邀请码 · 一次性明文", "users", "none", ".users-admin .entity-row"),
    ("mobile-users-create-light", "创建用户弹窗", "users", "none", ".users-admin .entity-row"),
    *[(f"{device}-settings-{theme}", "账号与设备 · "+label, "settings", "mini", ".devices .entity-row")
      for device, theme, label in (("mobile","dark","深色"),("mobile","light","浅色"),("tablet","dark","深色"),
                                   ("desktop","dark","深色"),("desktop","light","浅色"))],
    *[(f"{device}-register-{theme}", "邀请码注册 · "+label, "register", "none", ".auth input[name=inviteCode]")
      for device, theme, label in (("mobile","dark","深色"),("mobile","light","浅色"),("tablet","dark","深色"),
                                   ("desktop","light","浅色"))],
]
ACCOUNT_SCENES = ("-proxies-","-users-", "-settings-", "-register-")


class StaticHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
    }


@contextmanager
def serve(url):
    if url:
        yield urljoin(url, "/")
        return
    if not (DIST / "preview.html").is_file():
        raise SystemExit("请先运行 pnpm build")
    handler = partial(StaticHandler, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/"
        finally:
            server.shutdown()
            thread.join()


def capture(browser, base):
    cards = []
    for name, label, scene, player, selector in CASES:
        mobile = name.startswith("mobile")
        width, height = (390, 844) if mobile else (900, 1024) if name.startswith("tablet") else (1440, 900)
        theme = name.split("-")[-1]
        params = urlencode(dict(preview=1, desktop=int(width==1440), mobile=int(mobile), scene=scene, player=player, theme=theme))
        page = browser.new_page(viewport=dict(width=width, height=height),
                                reduced_motion="reduce", service_workers="block")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda req: errors.append(req.url) if "/api/v1/" in req.url else None)
        page.goto(base + "?" + params)
        page.locator(selector).first.wait_for(timeout=10000)
        page.wait_for_function("""theme => document.documentElement.dataset.theme === theme &&
            [...document.images].every(img => img.complete && img.naturalWidth > 0)""", arg=theme, timeout=8000)
        if "-modal-" in name:
            page.get_by_role("button",name="新建代理" if scene=="proxies" else "新增档案").click()
            page.locator("dialog[open] input[name=name]" if scene=="proxies" else "dialog[open] input[type=url]").first.wait_for()
            if scene=="settings" and width==1440:
                page.get_by_role("combobox",name="媒体桥代理").click()
                page.get_by_role("option",name="自定义 HTTP(S) 代理").click()
            assert page.locator("dialog[open]").evaluate("el=>el.scrollWidth<=el.clientWidth"),name
        elif name=="mobile-settings-probe-light":
            page.get_by_role("button",name="全部测速").click()
            page.get_by_role("button",name="全部测速").wait_for()
            assert page.locator(".servers-panel mark").filter(has_text="ms").count()==3
        elif name=="mobile-proxies-test-dark":
            page.get_by_role("button",name="测试连接").first.click()
            page.get_by_text("42 ms").wait_for()
        elif name=="desktop-proxies-edit-light":
            page.get_by_role("button",name="编辑").nth(1).click()
            page.locator("dialog[open] input[name=clearPassword]").wait_for()
        elif name == "mobile-source-scan-dark":
            card = page.locator(".source-card").first
            card.get_by_role("button", name="测试连接").click()
            page.get_by_text("连接正常", exact=False).first.wait_for()
            card.get_by_role("button", name="扫描入库").click()
            card.locator(".vm-beacon").wait_for()
        elif name == "mobile-source-add-light":
            page.get_by_role("button", name="添加源").click()
            page.get_by_text("ASMR.one 在线源", exact=True).wait_for()
        elif name == "desktop-source-switch-dark":
            page.get_by_role("button", name="WebDAV", exact=True).click()
            assert page.locator(".source-card").count() == 1
            page.get_by_role("button", name="全部", exact=True).click()
            page.get_by_role("button", name="启用", exact=True).click()
            page.locator(".source-card").nth(1).get_by_role("link", name="在线浏览").click()
            page.locator(".discovery-cards img").first.wait_for()
            assert "sourceId=" in page.url
        elif name == "mobile-source-off-dark":
            page.locator(".source-card").first.get_by_role("button", name="停用").click()
            page.locator(".source-card").first.get_by_role("button", name="启用").wait_for()
            page.locator('nav a[href="#discover"]').click()
            page.get_by_text("当前未启用 ASMR.one 源").wait_for()
        elif name == "desktop-users-invite-dark":
            page.get_by_role("button", name="生成邀请码").click()
            page.locator(".invite-code code").wait_for()
            assert page.locator(".invite-code code").inner_text().startswith("MRM-")
            page.locator(".invite-code").scroll_into_view_if_needed()
        elif name == "mobile-users-create-light":
            page.get_by_role("button", name="创建用户").click()
            page.locator("dialog[open] input[name=login]").wait_for()
        page.wait_for_function("[...document.images].every(img => img.complete && img.naturalWidth > 0)")
        page.evaluate("document.fonts.ready")
        account = any(part in name for part in ACCOUNT_SCENES)
        if "source" in name or account:
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
        full = account and "-edit-" not in name and "-modal-" not in name and "register" not in name and name not in ("desktop-users-invite-dark", "mobile-users-create-light")
        if full and scene in ("proxies","settings"):
            # Keep fixed navigation and playback controls at the end of long captures.
            page.set_viewport_size(dict(width=width,height=max(height,page.evaluate("document.documentElement.scrollHeight"))))
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"),name
        page.screenshot(path=OUTPUT / (name + ".png"), animations="disabled", full_page=full)
        if name == "mobile-source-scan-dark":
            card.get_by_role("button", name="取消扫描").click()
            card.locator(".vm-beacon").wait_for(state="hidden")
        if errors:
            raise RuntimeError((name, errors))
        page.close()
        cards.append(f'<a class="{name.split("-")[0]}" href="{name}.png">'
                     f'<img src="{name}.png" alt="{html.escape(label)}">{label} · {width} × {height}</a>')
        print(name)
    (OUTPUT / "gallery.html").write_text("""<!doctype html><html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Murmur · UI 审核</title><style>
body{margin:4vw auto;padding:0 4vw;max-width:1440px;background:#101114;color:#fff;font:16px system-ui}
main{display:grid;grid-template-columns:repeat(3,1fr);gap:32px 20px}
a{color:#ddd;text-decoration:none}img{display:block;width:100%;border-radius:16px;margin-bottom:12px}
.desktop{grid-column:1/-1}@media(max-width:720px){main{grid-template-columns:1fr}}
</style><h1>Murmur · UI 审核</h1><main>""" + "".join(cards) + "</main></html>", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", help="已启动的 Murmur 站点地址")
    OUTPUT.mkdir(exist_ok=True)
    with serve(parser.parse_args().url) as origin, sync_playwright() as playwright:
        chromium = playwright.chromium.launch(channel="chromium" if Path(playwright.chromium.executable_path).is_file() else None)
        try:
            capture(chromium, origin)
        finally:
            chromium.close()

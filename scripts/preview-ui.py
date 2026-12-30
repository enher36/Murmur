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
    ("mobile-home-dark", "首页", "home", "mini", "article img"),
    ("mobile-discover-dark", "在线发现", "discover", "mini", ".discovery-cards img"),
    ("mobile-player-cover-dark", "全屏播放 · 封面", "home", "cover", ".artwork img"),
    ("mobile-player-lyrics-dark", "全屏播放 · 双语字幕", "home", "lyrics", ".lines button small"),
    ("mobile-me-dark", "我的", "me", "mini", ".profile"),
    ("mobile-auth-error-dark", "登录报错", "auth-error", "none", ".auth .error-box"),
    ("desktop-home-dark", "桌面首页 · 深色", "home", "mini", "article img"),
    ("desktop-home-light", "桌面首页 · 浅色", "home", "mini", "article img"),
]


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
        width, height = (390, 844) if mobile else (1440, 900)
        theme = name.split("-")[-1]
        params = urlencode(dict(preview=1, mobile=int(mobile), scene=scene, player=player, theme=theme))
        page = browser.new_page(viewport=dict(width=width, height=height),
                                reduced_motion="reduce", service_workers="block")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda req: errors.append(req.url) if "/api/v1/" in req.url else None)
        page.goto(base + "?" + params)
        page.locator(selector).first.wait_for(timeout=10000)
        page.wait_for_function("""theme => document.documentElement.dataset.theme === theme &&
            [...document.images].every(img => img.complete && img.naturalWidth > 0)""", arg=theme, timeout=8000)
        page.evaluate("document.fonts.ready")
        page.screenshot(path=OUTPUT / (name + ".png"), animations="disabled")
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

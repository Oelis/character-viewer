"""Local preview server with the import page's "Save to site" enabled.

Usage: python tools/serve.py [port]      (default port 8000)
Then open http://127.0.0.1:8000/

Only listens on 127.0.0.1. Besides serving the files it offers:
  GET  /api/ping                          -> {"ok": true}
  PUT  /api/file?path=characters/<...>    -> writes the request body to that file
  POST /api/rebuild                       -> regenerates characters.json
"""
import json
import re
import sys
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_catalog  # noqa: E402

ROOT = build_catalog.ROOT
CHARACTERS = build_catalog.CHARACTERS
SAFE_PATH = re.compile(r"^characters(/[a-z0-9][a-z0-9-]*)+/[A-Za-z0-9][A-Za-z0-9._-]*$")
MAX_UPLOAD = 1024 * 1024 * 1024  # 1 GB


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".glb": "model/gltf-binary", ".webp": "image/webp"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlparse(self.path).path == "/api/ping":
            return self.send_json(200, {"ok": True})
        return super().do_GET()

    def do_PUT(self):
        url = urlparse(self.path)
        if url.path != "/api/file":
            return self.send_json(404, {"error": "not found"})
        rel = (parse_qs(url.query).get("path") or [""])[0]
        target = (ROOT / rel).resolve()
        if not SAFE_PATH.match(rel) or CHARACTERS.resolve() not in target.parents:
            return self.send_json(400, {"error": f"refused path: {rel}"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_UPLOAD:
            return self.send_json(400, {"error": "bad size"})
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(target.suffix + ".part")
        remaining = length
        with open(tmp, "wb") as f:
            while remaining:
                chunk = self.rfile.read(min(remaining, 1 << 20))
                if not chunk:
                    break
                f.write(chunk)
                remaining -= len(chunk)
        if remaining:
            tmp.unlink(missing_ok=True)
            return self.send_json(400, {"error": "upload interrupted"})
        tmp.replace(target)
        print(f"  saved {rel} ({length:,} bytes)")
        return self.send_json(200, {"ok": True})

    def do_POST(self):
        if urlparse(self.path).path != "/api/rebuild":
            return self.send_json(404, {"error": "not found"})
        entries, problems = build_catalog.build()
        return self.send_json(200, {"count": len(entries), "problems": problems})


def main():
    port = next((int(a) for a in sys.argv[1:] if a.isdigit()), 8000)
    CHARACTERS.mkdir(exist_ok=True)
    build_catalog.build()
    server = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(ROOT)))
    url = f"http://127.0.0.1:{port}/"
    print(f"Serving {ROOT} at {url}  (Ctrl+C to stop)")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

"""
Zero-dependency local preview server (Python 3.9+), for machines without Node.

    python dev_server.py        ->  http://localhost:4280

Serves ./src and mimics the Azure Functions API (/api/fpl/*, /api/health) closely
enough to develop the front end. For a faithful run of the real Functions code,
install Node 20 and use the Static Web Apps CLI instead (see README).
"""
import json
import re
import time
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent / "src"
UPSTREAM = "https://fantasy.premierleague.com/api/"
PORT = 4280

ROUTES = [  # same allowlist as api/src/lib/fplProxy.js
    (r"^bootstrap-static$", 300),
    (r"^fixtures$", 600),
    (r"^event-status$", 60),
    (r"^event/\d{1,2}/live$", 60),
    (r"^element-summary/\d{1,4}$", 600),
    (r"^entry/\d{1,10}$", 120),
    (r"^entry/\d{1,10}/history$", 300),
    (r"^entry/\d{1,10}/transfers$", 300),
    (r"^entry/\d{1,10}/event/\d{1,2}/picks$", 300),
]
QUERY = {"event": r"^\d{1,2}$", "future": r"^[01]$"}
CACHE = {}
STATS = {"hits": 0, "misses": 0, "start": time.time(), "last_ms": None}


def fetch(path_qs):
    req = urllib.request.Request(UPSTREAM + path_qs, headers={"User-Agent": "Mozilla/5.0 (FantasyPremLab dev)"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=8) as r:
        body = r.read()
    STATS["last_ms"] = round((time.time() - t0) * 1000)
    return body


class Handler(SimpleHTTPRequestHandler):
    def send_json(self, status, body, headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == "/api/health":
            return self.send_json(200, {
                "status": "ok", "region": "local (python dev server)", "runtime": "python",
                "uptimeSec": round(time.time() - STATS["start"]),
                "cache": {"entries": len(CACHE), "hits": STATS["hits"], "misses": STATS["misses"]},
                "probe": {"ok": True, "ms": STATS["last_ms"]},
            })
        if url.path.startswith("/api/fpl/"):
            return self.proxy(url)
        if url.path.startswith("/api/"):
            return self.send_json(404, {"error": "Unknown API route"})
        if url.path == "/":
            self.path = "/index.html"
        if not (ROOT / url.path.lstrip("/")).exists() and url.path != "/":
            self.path = "/404.html"
        return super().do_GET()

    def proxy(self, url):
        path = url.path[len("/api/fpl/"):].strip("/")
        ttl = next((t for pattern, t in ROUTES if re.match(pattern, path)), None)
        if ttl is None:
            return self.send_json(404, {"error": "Unknown or disallowed endpoint"})
        params = urllib.parse.parse_qs(url.query)
        qs = urllib.parse.urlencode({k: params[k][0] for k, rx in QUERY.items() if k in params and re.match(rx, params[k][0])})
        key = path + ("?" + qs if qs else "")
        hit = CACHE.get(key)
        if hit and hit[0] > time.time():
            STATS["hits"] += 1
            return self.send_json(200, hit[1], {"X-Cache": "HIT", "Server-Timing": 'cache;desc="HIT";dur=0'})
        STATS["misses"] += 1
        try:
            body = fetch(f"{path}/" + ("?" + qs if qs else ""))
        except urllib.error.HTTPError as e:
            return self.send_json(404 if e.code == 404 else 502, {"error": "Not found on FPL (check the ID)" if e.code == 404 else "The FPL API is unavailable right now."})
        except Exception:
            return self.send_json(502, {"error": "The FPL API is unavailable right now."})
        CACHE[key] = (time.time() + ttl, body)
        return self.send_json(200, body, {"X-Cache": "MISS", "Server-Timing": f"upstream;dur={STATS['last_ms']}"})


if __name__ == "__main__":
    print(f"Fantasy Prem Lab dev server on http://localhost:{PORT}  (Ctrl+C to stop)")
    ThreadingHTTPServer(("127.0.0.1", PORT), partial(Handler, directory=str(ROOT))).serve_forever()

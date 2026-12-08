# -*- coding: utf-8 -*-
"""
岛仔「环境音」插件配套的本机音频服务（原声版）。

行为说明：
    声音不再由本程序合成，而是直接驱动 Wallpaper Engine 壁纸
    （Still，workshop 3829782620）自带的 soundscape.js 里的 scapeEngine，
    由它在 Node 里实时算出 PCM，再经本程序的 sounddevice 输出到声卡。
    也就是说听到的就是你在壁纸「环境音」胶囊里听到的那套声音。

    程序不会复制或分发壁纸素材：每次启动都从你本地已装的
    soundscape.js 现读函数源码，通过 stdin/stdout 传递 PCM。

用法：
    python ambient_server.py [--port 48765] [--scape <soundscape.js 路径>] [--node <node.exe>]
接口：
    GET  /state
    POST /set     {"id":"rain","on":true,"gain":0.5}
    POST /master  {"gain":0.8}
    POST /play    {"playing":true}
    POST /stop            退出服务
    GET  /engine          引擎信息（node 路径、壁纸路径、运行状态）
"""

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(BASE, "lib"))

import numpy as np  # noqa: E402

try:
    import sounddevice as sd
except Exception as exc:  # pragma: no cover
    print("sounddevice 不可用:", exc, file=sys.stderr)
    sd = None

HOST_JS = os.path.join(BASE, "scape_host.js")
SR = 48000
BLOCK = 480
BYTES_PER_BLOCK = BLOCK * 2 * 4
# 队列上限：只留 1.5 秒左右的余量。超了直接丢最旧的块。
# 之前没有上限，声卡一断（换耳机、独占、休眠）队列就无限长，几分钟吃掉近 1G 内存，
# 表现就是「没声音、点几下就卡死、服务掉线」。
MAX_QUEUE_FRAMES = int(SR * 1.5)

SOURCE_IDS = ["rain", "stream", "wind", "waves", "fire", "brown"]
LABELS = {
    "rain": "雨",
    "stream": "溪流",
    "wind": "风",
    "waves": "海浪",
    "fire": "炉火",
    "brown": "布朗噪声",
}
ALIAS = {"wave": "waves"}


def find_scape():
    """在 Steam 创意工坊里找带 scapeEngine 的 soundscape.js。"""
    roots = [
        r"H:\software\steam\steamapps\workshop\content\431960",
        r"D:\steam\steamapps\workshop\content\431960",
        r"C:\Program Files (x86)\Steam\steamapps\workshop\content\431960",
        r"E:\steam\steamapps\workshop\content\431960",
    ]
    for root in roots:
        for p in glob.glob(os.path.join(root, "*", "soundscape.js")):
            try:
                with open(p, "r", encoding="utf-8", errors="ignore") as f:
                    head = f.read(400000)
                if "function scapeEngine" in head:
                    return p
            except Exception:
                continue
    return None


def find_node():
    cands = [
        os.path.join(BASE, "runtime", "node.exe"),  # 内置运行时，优先
        shutil.which("node"),
        r"C:\Program Files\nodejs\node.exe",
        r"H:\nodejs\node.exe",
        r"H:\software\nodejs\node.exe",
        os.path.expanduser(r"~\AppData\Roaming\npm\node.exe"),
    ]
    base = os.path.join(
        os.path.expanduser("~"),
        r"AppData\Local\Doubao\User Data\sandbox_runtime\bases",
    )
    cands += glob.glob(os.path.join(base, "*", "node", "node.exe"))
    for c in cands:
        if c and os.path.isfile(c):
            return c
    return None


class Engine:
    def __init__(self, scape_path, node_path):
        self.scape_path = scape_path
        self.node_path = node_path
        self.target = {k: 0.0 for k in SOURCE_IDS}
        self.gain = {k: 0.75 for k in SOURCE_IDS}
        self.master = 0.8
        self.playing = True
        self.lock = threading.Lock()
        self.q = deque()
        self.q_frames = 0
        self.underruns = 0
        self.proc = None
        self.stream = None
        self.reader = None
        self.alive = False
        self.err = ""
        self.drops = 0
        self.started_at = 0.0
        self.stream_err = ""
        self.level = 0.0

    # ---------- node 子进程 ----------
    def _spawn(self):
        flags = 0
        if os.name == "nt":
            flags = 0x08000000  # CREATE_NO_WINDOW
        self.proc = subprocess.Popen(
            [self.node_path, HOST_JS, self.scape_path, str(SR)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
            creationflags=flags,
        )
        self.alive = True
        self.reader = threading.Thread(target=self._read_loop, daemon=True)
        self.reader.start()

    def _read_loop(self):
        buf = b""
        try:
            while True:
                chunk = self.proc.stdout.read(BYTES_PER_BLOCK)
                if not chunk:
                    break
                buf += chunk
                while len(buf) >= BYTES_PER_BLOCK:
                    blk = buf[:BYTES_PER_BLOCK]
                    buf = buf[BYTES_PER_BLOCK:]
                    arr = np.frombuffer(blk, dtype="<f4").reshape(-1, 2).copy()
                    with self.lock:
                        self.q.append(arr)
                        self.q_frames += arr.shape[0]
                        # 声卡没在取数据时不能让它无限堆积。
                        while self.q_frames > MAX_QUEUE_FRAMES and len(self.q) > 1:
                            old = self.q.popleft()
                            self.q_frames -= old.shape[0]
                            self.drops += 1
        except Exception as exc:
            self.err = str(exc)
        finally:
            self.alive = False

    def _send(self, obj):
        if not self.proc or self.proc.poll() is not None:
            return
        try:
            self.proc.stdin.write((json.dumps(obj) + "\n").encode("utf-8"))
            self.proc.stdin.flush()
        except Exception:
            pass

    def _push_levels(self):
        with self.lock:
            playing = self.playing
            levels = {
                k: (self.gain[k] if (playing and self.target[k] > 0.5) else 0.0)
                for k in SOURCE_IDS
            }
        self._send({"levels": levels})

    # ---------- 音频回调 ----------
    def callback(self, outdata, frames, time_info, status):
        self.started_at = time.monotonic()
        need = frames
        pieces = []
        with self.lock:
            while need > 0 and self.q:
                head = self.q[0]
                if head.shape[0] <= need:
                    pieces.append(head)
                    need -= head.shape[0]
                    self.q_frames -= head.shape[0]
                    self.q.popleft()
                else:
                    pieces.append(head[:need])
                    self.q[0] = head[need:]
                    self.q_frames -= need
                    need = 0
        if pieces:
            data = np.concatenate(pieces, axis=0) if len(pieces) > 1 else pieces[0]
        else:
            data = np.zeros((0, 2), dtype=np.float32)
        if data.shape[0] < frames:
            self.underruns += 1
            pad = np.zeros((frames - data.shape[0], 2), dtype=np.float32)
            data = np.concatenate([data, pad], axis=0) if data.shape[0] else pad
        with self.lock:
            master = self.master
        out = np.clip(data * master, -1.0, 1.0)
        outdata[:] = out
        self.level = float(np.sqrt(np.mean(out * out))) if out.size else 0.0

    # ---------- 查询 / 修改 ----------
    def state(self):
        with self.lock:
            return {
                "engine": "wallpaper-scape",
                "playing": self.playing,
                "master": round(self.master, 2),
                "alive": self.alive,
                "underruns": self.underruns,
                "drops": self.drops,
                "audio_ok": self.started_at > 0 and (time.monotonic() - self.started_at) < 1.5,
                "stream_error": self.stream_err,
                "buffered_frames": self.q_frames,
                "level": round(self.level, 5),
                "sources": {
                    k: {
                        "on": self.target[k] > 0.5,
                        "gain": round(self.gain[k], 2),
                        "label": LABELS[k],
                    }
                    for k in SOURCE_IDS
                },
            }

    def info(self):
        return {
            "engine": "wallpaper-scape",
            "scape": self.scape_path,
            "node": self.node_path,
            "alive": self.alive,
            "error": self.err,
            "underruns": self.underruns,
        }

    def set_source(self, sid, on=None, gain=None):
        if sid in ALIAS:
            sid = ALIAS[sid]
        if sid not in self.target:
            return False
        with self.lock:
            if gain is not None:
                self.gain[sid] = float(np.clip(gain, 0.0, 1.0))
            if on is not None:
                self.target[sid] = 1.0 if on else 0.0
                if on:
                    # 打开任意一路就恢复播放：界面不再有单独的播放/暂停按钮。
                    self.playing = True
        self._push_levels()
        return True

    def set_master(self, gain):
        with self.lock:
            self.master = float(np.clip(gain, 0.0, 1.0))

    def set_playing(self, playing):
        with self.lock:
            self.playing = bool(playing)
        self._push_levels()

    def start(self):
        if sd is None:
            raise RuntimeError("缺少 sounddevice")
        if not self.scape_path:
            raise RuntimeError("没找到壁纸的 soundscape.js")
        if not self.node_path:
            raise RuntimeError("没找到 node.exe")
        self._spawn()
        self._push_levels()
        self.open_stream()

    def open_stream(self):
        """打开（或重开）声卡输出。设备被拔、独占、休眠后 stream 会静默死掉，靠看门狗重开。"""
        if sd is None:
            return
        self.close_stream()
        try:
            self.stream = sd.OutputStream(
                samplerate=SR,
                channels=2,
                dtype="float32",
                blocksize=BLOCK * 2,
                callback=self.callback,
            )
            self.stream.start()
            self.started_at = time.monotonic()
            self.stream_err = ""
        except Exception as exc:  # 设备暂时不可用：留着服务，等下一次重试
            self.stream = None
            self.stream_err = str(exc)

    def close_stream(self):
        if self.stream is not None:
            try:
                self.stream.stop()
                self.stream.close()
            except Exception:
                pass
            self.stream = None

    def stalled(self):
        """声卡回调超过 1.2 秒没来，认为输出流已经死了。"""
        return self.stream is None or (self.started_at > 0 and time.monotonic() - self.started_at > 1.2)

    def watchdog(self, stop):
        while not stop.is_set():
            stop.wait(1.0)
            if stop.is_set():
                break
            try:
                if self.stream is None or self.stalled():
                    self.open_stream()
                if self.proc is None or self.proc.poll() is not None:
                    self._spawn()
                    self._push_levels()
            except Exception as exc:
                self.err = str(exc)

    def stop(self):
        self.close_stream()
        if self.proc and self.proc.poll() is None:
            try:
                self._send({"quit": True})
                self.proc.terminate()
            except Exception:
                pass


ENGINE = None
TOKEN = None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _auth(self):
        if not TOKEN:
            return True
        got = self.headers.get("Authorization", "")
        return got == f"Bearer {TOKEN}"

    def _send(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "authorization,content-type")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.end_headers()

    def do_GET(self):
        if not self._auth():
            return self._send({"error": "unauthorized"}, 401)
        if self.path.startswith("/state"):
            return self._send(ENGINE.state())
        if self.path.startswith("/engine"):
            return self._send(ENGINE.info())
        if self.path.startswith("/health"):
            return self._send({"ok": True})
        return self._send({"error": "not found"}, 404)

    def do_POST(self):
        if not self._auth():
            return self._send({"error": "unauthorized"}, 401)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return self._send({"error": "bad json"}, 400)

        path = self.path.split("?")[0]
        if path == "/set":
            ok = ENGINE.set_source(
                payload.get("id"), payload.get("on"), payload.get("gain")
            )
            return self._send({"ok": ok, **ENGINE.state()})
        if path == "/master":
            ENGINE.set_master(payload.get("gain", 0.8))
            return self._send(ENGINE.state())
        if path == "/play":
            ENGINE.set_playing(payload.get("playing", True))
            return self._send(ENGINE.state())
        if path == "/stop":
            ENGINE.set_playing(False)
            threading.Timer(0.3, lambda: os._exit(0)).start()
            return self._send({"ok": True})
        return self._send({"error": "not found"}, 404)


def main():
    global TOKEN, ENGINE
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=48765)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--token", default="")
    ap.add_argument("--scape", default="")
    ap.add_argument("--node", default="")
    args = ap.parse_args()
    TOKEN = args.token or None

    scape = args.scape or find_scape()
    node = args.node or find_node()
    if not scape:
        print("没找到壁纸的 soundscape.js", file=sys.stderr)
        return 2
    if not node:
        print("没找到 node.exe", file=sys.stderr)
        return 3

    ENGINE = Engine(scape, node)
    try:
        ENGINE.start()
    except Exception as exc:
        # 声卡暂时不可用也要把 HTTP 服务撑起来，看门狗会一直重试。
        print("启动音频失败:", exc, file=sys.stderr)
        ENGINE.err = str(exc)
    stop = threading.Event()
    threading.Thread(target=ENGINE.watchdog, args=(stop,), daemon=True).start()
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.daemon_threads = True
    print(f"ambient server on http://{args.host}:{args.port}", flush=True)
    print(f"scape: {scape}", flush=True)
    print(f"node:  {node}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        ENGINE.stop()


if __name__ == "__main__":
    raise SystemExit(main())
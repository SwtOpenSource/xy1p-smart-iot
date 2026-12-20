"""ADAM-6051 DI/DO 控制 — Web 版（FastAPI）

與桌面版 adam6051_gui.py 相同的 Modbus 位址慣例：DI = discrete input 0~11，DO = coil 16~17。
差異：輪詢、排程、log 都在伺服器端常駐執行（不需開著瀏覽器）；語音改由瀏覽器 Web Speech API 播報。
"""
import asyncio
import datetime
import ipaddress
import json
import os
import re
import secrets
import socket

# 後端版本：改後端就手動加；BUILD 由 GitHub Actions 帶入 commit 短碼
APP_VERSION = "1.4.0"
APP_BUILD = os.environ.get("APP_BUILD", "dev")[:7]
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles
from pymodbus.client import AsyncModbusTcpClient

MODBUS_PORT = int(os.environ.get("MODBUS_PORT", "502"))  # 測試假模組時可改
DI_COUNT = 12
DO_COUNT = 2
DO_BASE_ADDR = int(os.environ.get("DO_BASE_ADDR", "16"))  # ADAM-6000 系列 DO coil 從 16 開始
POLL_INTERVAL_SEC = 1.0
SCAN_TIMEOUT_SEC = 0.15
LOG_FLUSH_INTERVAL_SEC = 600
SCHEDULE_CHECK_INTERVAL_SEC = 20

DATA_DIR = os.environ.get("DATA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
CONFIG_PATH = os.path.join(DATA_DIR, "config.json")
LOG_PATH = os.path.join(DATA_DIR, "log.txt")
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

# 帳密由環境變數給；沒設就拒絕啟動控制功能（控制排風扇不可裸奔）
AUTH_USER = os.environ.get("APP_USER", "")
AUTH_PASS = os.environ.get("APP_PASSWORD", "")

DEFAULT_CONFIG = {
    "title": "智慧社區",  # 最上面顯示的社區名稱，可在「設備設定」改
    "scan_prefix": "192.168.186.",
    "ip": "192.168.186.78",
    "auto_connect": True,
    "di_names": [f"DI{i}" for i in range(DI_COUNT)],
    "do_names": [f"DO{i}" for i in range(DO_COUNT)],
    "di_tts_on": [f"DI{i} 已開啟" for i in range(DI_COUNT)],
    "di_tts_off": [f"DI{i} 已關閉" for i in range(DI_COUNT)],
    "do_tts_on": [f"DO{i} 已開啟" for i in range(DO_COUNT)],
    "do_tts_off": [f"DO{i} 已關閉" for i in range(DO_COUNT)],
    "di_icons": ["sensor"] * DI_COUNT,
    "do_icons": ["fan"] * DO_COUNT,
    "di_enabled": [True] * DI_COUNT,  # 沒接線的通道可以隱藏
    "do_enabled": [True] * DO_COUNT,
    "tts_enabled": True,
    "theme": "light",
    "schedules": [],  # [{channel: 0/1, action: "on"/"off", time: "HH:MM", days: [0..6]}]
    # 圖控：平面圖檔存在 DATA_DIR/floors/（不進 git），標記位置用百分比
    "floors": [],   # [{id, name, file}]
    "markers": [],  # [{kind: "di"/"do", ch, floor, x: 0~100, y: 0~100}]
}
LIST_LENS = {"di_names": DI_COUNT, "di_tts_on": DI_COUNT, "di_tts_off": DI_COUNT,
             "do_names": DO_COUNT, "do_tts_on": DO_COUNT, "do_tts_off": DO_COUNT,
             "di_icons": DI_COUNT, "do_icons": DO_COUNT}
FLOOR_DIR = os.path.join(DATA_DIR, "floors")
FLOOR_ID_RE = re.compile(r"[a-z0-9]{8,32}")
FLOOR_FILE_RE = re.compile(r"[a-z0-9]{8,32}\.(png|jpg|webp)")
MAX_FLOOR_BYTES = 15 * 1024 * 1024
BOOL_LENS = {"di_enabled": DI_COUNT, "do_enabled": DO_COUNT}
ICONS = {"fan", "light", "door", "pump", "alarm", "ac", "plug", "sensor", "smoke", "water",
         "gate", "motion", "power", "temp", "camera", "valve"}


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                saved = json.load(f)
            cfg.update({k: v for k, v in saved.items() if k in cfg})
        except (OSError, json.JSONDecodeError):
            pass
    for k, n in {**LIST_LENS, **BOOL_LENS}.items():
        if not isinstance(cfg.get(k), list) or len(cfg[k]) != n:
            cfg[k] = DEFAULT_CONFIG[k]
    return cfg


def validate_config(new):
    cfg = load_config()
    for k in DEFAULT_CONFIG:
        if k in new:
            cfg[k] = new[k]
    for k, n in LIST_LENS.items():
        if not isinstance(cfg[k], list) or len(cfg[k]) != n:
            raise HTTPException(400, f"{k} 必須是 {n} 筆")
        cfg[k] = [str(x)[:100] for x in cfg[k]]
    for k in ("di_icons", "do_icons"):
        cfg[k] = [x if x in ICONS else DEFAULT_CONFIG[k][0] for x in cfg[k]]
    for k, n in BOOL_LENS.items():
        if not isinstance(cfg[k], list) or len(cfg[k]) != n:
            raise HTTPException(400, f"{k} 必須是 {n} 筆")
        cfg[k] = [bool(x) for x in cfg[k]]
    rules = []
    for r in cfg["schedules"]:
        try:
            ch = int(r["channel"])
            hh, mm = str(r["time"]).split(":")
            hh, mm = int(hh), int(mm)
            days = sorted({int(d) for d in r["days"]})
            assert 0 <= ch < DO_COUNT and 0 <= hh <= 23 and 0 <= mm <= 59
            assert days and all(0 <= d <= 6 for d in days) and r["action"] in ("on", "off")
        except (KeyError, ValueError, TypeError, AssertionError):
            raise HTTPException(400, f"排程格式錯誤: {r}")
        rules.append({"channel": ch, "action": r["action"], "time": f"{hh:02d}:{mm:02d}", "days": days})
    cfg["schedules"] = rules
    floors = []
    for f in cfg["floors"]:
        try:
            fid, fname = str(f["id"]), str(f["file"])
            assert FLOOR_ID_RE.fullmatch(fid) and FLOOR_FILE_RE.fullmatch(fname)
            floors.append({"id": fid, "name": str(f.get("name") or fid)[:20], "file": fname,
                           # 牆面立體化：開關與「牆線最小粗細」（px，濾掉細線稿）
                           "walls": bool(f.get("walls", True)),
                           "wall_r": min(max(int(f.get("wall_r", 2)), 0), 6)})
        except (KeyError, TypeError, ValueError, AssertionError):
            raise HTTPException(400, f"樓層格式錯誤: {f}")
    cfg["floors"] = floors
    fids = {f["id"] for f in floors}
    markers = []
    for m in cfg["markers"]:
        try:
            kind, ch = m["kind"], int(m["ch"])
            assert kind in ("di", "do") and 0 <= ch < (DI_COUNT if kind == "di" else DO_COUNT)
            if m["floor"] not in fids:
                continue  # 樓層已刪除，標記一併丟掉
            x, y = min(max(float(m["x"]), 0), 100), min(max(float(m["y"]), 0), 100)
            markers.append({"kind": kind, "ch": ch, "floor": m["floor"], "x": round(x, 2), "y": round(y, 2)})
        except (KeyError, TypeError, ValueError, AssertionError):
            raise HTTPException(400, f"標記格式錯誤: {m}")
    cfg["markers"] = markers
    cfg["title"] = str(cfg["title"])[:100]
    cfg["theme"] = "dark" if cfg["theme"] == "dark" else "light"
    return cfg


def save_config(cfg):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    os.replace(tmp, CONFIG_PATH)


class State:
    def __init__(self):
        self.cfg = load_config()
        self.client: AsyncModbusTcpClient | None = None
        self.ip = ""
        self.connected = False
        self.di = [False] * DI_COUNT
        self.do = [False] * DO_COUNT
        self.log_buf: list[str] = []
        self.recent_log: list[str] = []
        self.sockets: set[WebSocket] = set()
        self.lock = asyncio.Lock()
        self.last_fired: dict[int, str] = {}
        self.scanning = False

    def log(self, msg):
        line = f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
        self.log_buf.append(line)
        self.recent_log = (self.recent_log + [line])[-200:]
        asyncio.get_event_loop().create_task(self.broadcast({"type": "log", "line": line}))

    def flush_log(self):
        if not self.log_buf:
            return
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write("\n".join(self.log_buf) + "\n")
        self.log_buf.clear()

    def snapshot(self):
        return {"type": "state", "connected": self.connected, "ip": self.ip,
                "di": self.di, "do": self.do, "scanning": self.scanning}

    async def broadcast(self, msg):
        dead = []
        for ws in list(self.sockets):
            try:
                await ws.send_json(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.sockets.discard(ws)

    def speak(self, text):
        if self.cfg.get("tts_enabled") and text:
            asyncio.get_event_loop().create_task(self.broadcast({"type": "speak", "text": text}))

    async def connect(self, ip):
        await self.disconnect(quiet=True)
        client = AsyncModbusTcpClient(ip, port=MODBUS_PORT, timeout=2, retries=1)
        ok = await client.connect()
        if not ok:
            client.close()
            self.log(f"連線失敗 {ip}")
            return False
        self.client, self.ip, self.connected = client, ip, True
        self.log(f"已連線 {ip}")
        await self.broadcast(self.snapshot())
        return True

    async def disconnect(self, quiet=False):
        if self.client:
            self.client.close()
        was = self.connected
        self.client, self.connected = None, False
        if was and not quiet:
            self.log("已斷線")
        await self.broadcast(self.snapshot())

    async def set_do(self, ch, value, source):
        name = self.cfg["do_names"][ch]
        if not self.connected:
            self.log(f"[{source}] {name} (DO{ch}) 失敗：尚未連線")
            return False
        try:
            async with self.lock:
                rr = await self.client.write_coil(DO_BASE_ADDR + ch, value)
            ok = not rr.isError()
        except Exception as e:
            ok = False
            self.log(f"寫入 DO{ch} 例外: {e}")
        if ok:
            self.do[ch] = value
            self.log(f"[{source}] {name} (DO{ch}) -> {'開' if value else '關'}")
            self.speak(self.cfg["do_tts_on" if value else "do_tts_off"][ch])
            await self.broadcast(self.snapshot())
        else:
            self.log(f"[{source}] {name} (DO{ch}) 寫入失敗")
        return ok


S = State()


async def poll_loop():
    while True:
        if S.connected and S.client:
            try:
                async with S.lock:
                    di = await S.client.read_discrete_inputs(0, count=DI_COUNT)
                    do = await S.client.read_coils(DO_BASE_ADDR, count=DO_COUNT)
                if not di.isError() and not do.isError():
                    new_di = [bool(b) for b in di.bits[:DI_COUNT]]
                    new_do = [bool(b) for b in do.bits[:DO_COUNT]]
                    for i in range(DI_COUNT):
                        if new_di[i] != S.di[i]:
                            name = S.cfg["di_names"][i]
                            S.log(f"{name} (DI{i}) 狀態變化 -> {'開啟' if new_di[i] else '關閉'}")
                            S.speak(S.cfg["di_tts_on" if new_di[i] else "di_tts_off"][i])
                    changed = new_di != S.di or new_do != S.do
                    S.di, S.do = new_di, new_do
                    if changed:
                        await S.broadcast(S.snapshot())
            except Exception as e:
                S.log(f"輪詢錯誤: {e}")
                if not S.client.connected:
                    await S.disconnect()
        elif S.cfg.get("auto_connect") and S.cfg.get("ip") and not S.scanning:
            # 斷線自動重連（每 10 秒試一次）
            await S.connect(S.cfg["ip"])
            if not S.connected:
                await asyncio.sleep(9)
        await asyncio.sleep(POLL_INTERVAL_SEC)


async def schedule_loop():
    while True:
        await asyncio.sleep(SCHEDULE_CHECK_INTERVAL_SEC)
        now = datetime.datetime.now()
        cur_time, wd, key = now.strftime("%H:%M"), now.weekday(), now.strftime("%Y-%m-%d %H:%M")
        for idx, r in enumerate(S.cfg["schedules"]):
            if r["time"] != cur_time or wd not in r["days"] or S.last_fired.get(idx) == key:
                continue
            S.last_fired[idx] = key
            await S.set_do(r["channel"], r["action"] == "on", "排程")


async def flush_loop():
    while True:
        await asyncio.sleep(LOG_FLUSH_INTERVAL_SEC)
        S.flush_log()


@asynccontextmanager
async def lifespan(app):
    tasks = [asyncio.create_task(f()) for f in (poll_loop, schedule_loop, flush_loop)]
    S.log("服務啟動")
    yield
    for t in tasks:
        t.cancel()
    await S.disconnect(quiet=True)
    S.log("服務停止")
    S.flush_log()


app = FastAPI(lifespan=lifespan)
security = HTTPBasic()


def check_auth(cred: HTTPBasicCredentials):
    if not AUTH_USER or not AUTH_PASS:
        raise HTTPException(503, "尚未設定 APP_USER / APP_PASSWORD 環境變數")
    ok = secrets.compare_digest(cred.username.encode(), AUTH_USER.encode()) and \
        secrets.compare_digest(cred.password.encode(), AUTH_PASS.encode())
    if not ok:
        raise HTTPException(401, "帳密錯誤", headers={"WWW-Authenticate": "Basic"})


def auth(cred: HTTPBasicCredentials = Depends(security)):
    check_auth(cred)


@app.get("/", dependencies=[Depends(auth)])
async def index():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"), headers={"Cache-Control": "no-cache"})


class NoCacheStatic(StaticFiles):
    """更新版本後瀏覽器要重新驗證，避免一直吃到舊的 JS/CSS。"""
    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        resp.headers["Cache-Control"] = "no-cache"
        return resp


app.mount("/static", NoCacheStatic(directory=STATIC_DIR), name="static")


@app.get("/api/version")
async def get_version(_=Depends(auth)):
    return {"version": APP_VERSION, "build": APP_BUILD}


@app.get("/api/config", dependencies=[Depends(auth)])
async def get_config():
    return S.cfg


@app.put("/api/config", dependencies=[Depends(auth)])
async def put_config(req: Request):
    try:
        body = await req.json()
        assert isinstance(body, dict)
    except (ValueError, UnicodeDecodeError, AssertionError):
        raise HTTPException(400, "設定格式錯誤（需 UTF-8 JSON 物件）")
    cfg = validate_config(body)
    save_config(cfg)
    S.cfg = cfg
    S.last_fired.clear()
    S.log("設定已更新")
    await S.broadcast({"type": "config", "config": cfg})
    return cfg


@app.post("/api/connect", dependencies=[Depends(auth)])
async def api_connect(req: Request):
    ip = str((await req.json()).get("ip", "")).strip()
    try:
        ipaddress.ip_address(ip)
    except ValueError:
        raise HTTPException(400, "IP 格式錯誤")
    ok = await S.connect(ip)
    if ok and S.cfg["ip"] != ip:
        S.cfg["ip"] = ip
        save_config(S.cfg)
    return {"ok": ok}


@app.post("/api/disconnect", dependencies=[Depends(auth)])
async def api_disconnect():
    S.cfg["auto_connect"] = False  # 手動斷線就不自動重連，避免馬上又連回去
    save_config(S.cfg)
    await S.disconnect()
    return {"ok": True}


@app.post("/api/do/{ch}", dependencies=[Depends(auth)])
async def api_do(ch: int, req: Request):
    if not 0 <= ch < DO_COUNT:
        raise HTTPException(404)
    value = bool((await req.json()).get("on"))
    if not S.connected:
        raise HTTPException(409, "尚未連線模組")
    if not await S.set_do(ch, value, "手動"):
        raise HTTPException(502, "寫入失敗，請確認連線")
    return {"ok": True}


def _image_ext(head: bytes):
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


@app.post("/api/floors", dependencies=[Depends(auth)])
async def upload_floor(req: Request, name: str = "樓層"):
    """上傳平面圖：body 直接是圖檔位元組（png/jpg/webp）。圖存 DATA_DIR/floors，不進 git。"""
    body = await req.body()
    if len(body) > MAX_FLOOR_BYTES:
        raise HTTPException(413, "圖檔超過 15MB")
    ext = _image_ext(body[:16])
    if not ext:
        raise HTTPException(400, "只接受 PNG / JPG / WebP")
    fid = secrets.token_hex(6)
    os.makedirs(FLOOR_DIR, exist_ok=True)
    with open(os.path.join(FLOOR_DIR, f"{fid}.{ext}"), "wb") as f:
        f.write(body)
    cfg = dict(S.cfg)
    cfg["floors"] = S.cfg["floors"] + [{"id": fid, "name": name[:20] or "樓層", "file": f"{fid}.{ext}"}]
    cfg = validate_config(cfg)
    save_config(cfg)
    S.cfg = cfg
    S.log(f"新增平面圖「{name}」")
    await S.broadcast({"type": "config", "config": cfg})
    return cfg


@app.delete("/api/floors/{fid}", dependencies=[Depends(auth)])
async def delete_floor(fid: str):
    f = next((x for x in S.cfg["floors"] if x["id"] == fid), None)
    if not f:
        raise HTTPException(404)
    cfg = dict(S.cfg)
    cfg["floors"] = [x for x in S.cfg["floors"] if x["id"] != fid]
    cfg = validate_config(cfg)  # 該樓層的標記一起清掉
    save_config(cfg)
    S.cfg = cfg
    try:
        os.remove(os.path.join(FLOOR_DIR, f["file"]))
    except OSError:
        pass
    S.log(f"刪除平面圖「{f['name']}」")
    await S.broadcast({"type": "config", "config": cfg})
    return cfg


@app.get("/floors/{fname}", dependencies=[Depends(auth)])
async def floor_image(fname: str):
    if not FLOOR_FILE_RE.fullmatch(fname) or not os.path.exists(os.path.join(FLOOR_DIR, fname)):
        raise HTTPException(404)
    return FileResponse(os.path.join(FLOOR_DIR, fname), headers={"Cache-Control": "private, max-age=86400"})


async def _probe(ip):
    try:
        _, w = await asyncio.wait_for(asyncio.open_connection(ip, MODBUS_PORT), SCAN_TIMEOUT_SEC * 4)
        w.close()
        return ip
    except Exception:
        return None


@app.post("/api/scan", dependencies=[Depends(auth)])
async def api_scan(req: Request):
    prefix = str((await req.json()).get("prefix", S.cfg["scan_prefix"])).strip()
    if not prefix.endswith("."):
        prefix += "."
    try:
        ipaddress.ip_address(prefix + "1")
    except ValueError:
        raise HTTPException(400, "網段格式錯誤，例如 192.168.186.")
    if S.scanning:
        raise HTTPException(409, "掃描進行中")
    S.scanning = True
    await S.broadcast(S.snapshot())
    try:
        sem = asyncio.Semaphore(64)

        async def one(i):
            async with sem:
                return await _probe(f"{prefix}{i}")

        found = [ip for ip in await asyncio.gather(*(one(i) for i in range(1, 255))) if ip]
    finally:
        S.scanning = False
        await S.broadcast(S.snapshot())
    S.log(f"掃描 {prefix}0/24 完成，找到 {len(found)} 台")
    return {"found": found}


@app.get("/api/subnets", dependencies=[Depends(auth)])
async def api_subnets():
    out = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127."):
                out.add(ip.rsplit(".", 1)[0] + ".")
    except OSError:
        pass
    return sorted(out)


WS_TOKENS: dict[str, float] = {}


@app.post("/api/ws-token", dependencies=[Depends(auth)])
async def ws_token():
    # 瀏覽器 WebSocket 不一定帶 Basic auth，改由已驗證的 API 發一次性 token（60 秒內有效）
    now = datetime.datetime.now().timestamp()
    for k, t in list(WS_TOKENS.items()):
        if t < now:
            WS_TOKENS.pop(k, None)
    tok = secrets.token_urlsafe(24)
    WS_TOKENS[tok] = now + 60
    return {"token": tok}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    exp = WS_TOKENS.pop(ws.query_params.get("token", ""), 0)
    if exp < datetime.datetime.now().timestamp():
        await ws.close(code=4401)
        return
    await ws.accept()
    S.sockets.add(ws)
    await ws.send_json(S.snapshot())
    await ws.send_json({"type": "logs", "lines": S.recent_log[-50:]})
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        S.sockets.discard(ws)

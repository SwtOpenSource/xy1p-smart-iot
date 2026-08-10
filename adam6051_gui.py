"""
ADAM-6051 DI/DO 本地控制小工具 (Modbus TCP)
- DI0~DI11 狀態顯示（唯讀，自動輪詢），DO0~DO1 開關控制
- IP 可手動輸入，或掃描區網找 502 port 的模組
- 設定：程式標題、預設掃描網段、每個 DI/DO 自訂名稱（存 config.json，跟 exe 同目錄）
- 排程：時間到自動開/關指定 DO（背景執行緒，程式需保持開啟）
- Log：操作記錄先存記憶體，每 10 分鐘才寫入一次 log.txt（同目錄），關閉程式時也會補寫一次
- TTS：DI/DO 狀態變化時用 Windows SAPI 唸出「{名稱} 已開啟/關閉」，也可手動輸入文字唸

Modbus 位址對照（Advantech ADAM-6000 系列共通慣例，參考 agmlego/adam-6xxx 開源專案 + 官方手冊範例確認）：
- Discrete Input 0~11   -> DI0~DI11 (Function 02, Read Discrete Inputs)
- Coil 16~17            -> DO0~DO1  (Function 01 讀 / 05 寫, Read/Write Coil)
  注意：DO 的 coil 位址固定從 16 開始，不是從 0 開始！這是 ADAM-6000 系列的共通設計。
- Input Register 0~1    -> Counter0~1 (32-bit, 未使用於本工具，先保留)
若實測發現對不上，先用官方 Utility 開著同時對照，再回報調整 DO_BASE_ADDR 即可。
"""

import json
import os
import queue
import socket
import sys
import threading
import time
import datetime
import tkinter as tk
from tkinter import ttk, messagebox

from pymodbus.client import ModbusTcpClient
import sv_ttk

MODBUS_PORT = 502
DI_COUNT = 12
DO_COUNT = 2
DO_BASE_ADDR = 16  # ADAM-6000 系列 DO coil 固定從 16 開始，不是 0；若對不上請在此調整
POLL_INTERVAL_SEC = 1.0
SCAN_TIMEOUT_SEC = 0.15
LOG_FLUSH_INTERVAL_SEC = 600  # 10 分鐘才寫一次檔
SCHEDULE_CHECK_INTERVAL_SEC = 20

WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"]  # 對應 datetime.weekday() 0~6


def app_dir():
    """取得 exe（或 .py）所在目錄，用來放 config.json / log.txt。"""
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


CONFIG_PATH = os.path.join(app_dir(), "config.json")
LOG_PATH = os.path.join(app_dir(), "log.txt")

DEFAULT_CONFIG = {
    "title": "ADAM-6051 DI/DO 控制",
    "scan_prefix": "192.168.186.",
    "ip": "192.168.186.78",
    "di_names": [f"DI{i}" for i in range(DI_COUNT)],
    "do_names": [f"DO{i}" for i in range(DO_COUNT)],
    "di_tts_on": [f"DI{i} 已開啟" for i in range(DI_COUNT)],
    "di_tts_off": [f"DI{i} 已關閉" for i in range(DI_COUNT)],
    "do_tts_on": [f"DO{i} 已開啟" for i in range(DO_COUNT)],
    "do_tts_off": [f"DO{i} 已關閉" for i in range(DO_COUNT)],
    "tts_enabled": True,
    "theme": "light",  # "light" 或 "dark"
    "schedules": [],  # [{id, channel: 0/1, action: "on"/"off", time: "HH:MM", days: [0..6]}]
}


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))  # deep copy
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                saved = json.load(f)
            cfg.update({k: v for k, v in saved.items() if k in cfg})
        except (OSError, json.JSONDecodeError):
            pass
    if len(cfg["di_names"]) != DI_COUNT:
        cfg["di_names"] = [f"DI{i}" for i in range(DI_COUNT)]
    if len(cfg["do_names"]) != DO_COUNT:
        cfg["do_names"] = [f"DO{i}" for i in range(DO_COUNT)]
    if len(cfg.get("di_tts_on", [])) != DI_COUNT:
        cfg["di_tts_on"] = [f"{cfg['di_names'][i]} 已開啟" for i in range(DI_COUNT)]
    if len(cfg.get("di_tts_off", [])) != DI_COUNT:
        cfg["di_tts_off"] = [f"{cfg['di_names'][i]} 已關閉" for i in range(DI_COUNT)]
    if len(cfg.get("do_tts_on", [])) != DO_COUNT:
        cfg["do_tts_on"] = [f"{cfg['do_names'][i]} 已開啟" for i in range(DO_COUNT)]
    if len(cfg.get("do_tts_off", [])) != DO_COUNT:
        cfg["do_tts_off"] = [f"{cfg['do_names'][i]} 已關閉" for i in range(DO_COUNT)]
    return cfg


def save_config(cfg):
    try:
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    except OSError as e:
        messagebox.showerror("錯誤", f"設定檔寫入失敗: {e}")


# ---------------- Log（緩衝，每 10 分鐘才落地寫檔）----------------
class BufferedLogger:
    def __init__(self, path, flush_interval):
        self.path = path
        self.flush_interval = flush_interval
        self.buffer = []
        self.lock = threading.Lock()
        self.stop_flag = threading.Event()
        self.thread = threading.Thread(target=self._worker, daemon=True)
        self.thread.start()

    def log(self, msg: str):
        line = f"[{datetime.datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
        print(line)
        with self.lock:
            self.buffer.append(line)

    def _worker(self):
        while not self.stop_flag.wait(self.flush_interval):
            self.flush()

    def flush(self):
        with self.lock:
            if not self.buffer:
                return
            lines = self.buffer
            self.buffer = []
        try:
            with open(self.path, "a", encoding="utf-8") as f:
                f.write("\n".join(lines) + "\n")
        except OSError:
            with self.lock:
                self.buffer = lines + self.buffer  # 寫檔失敗就放回去，下次再試

    def shutdown(self):
        self.stop_flag.set()
        self.flush()


# ---------------- TTS（Windows SAPI，透過 pywin32，獨立執行緒序列播放）----------------
class TtsEngine:
    def __init__(self, enabled=True):
        self.enabled = enabled
        self._queue = queue.Queue()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._worker, daemon=True)
        self._thread.start()

    def speak(self, text: str):
        if self.enabled and text:
            self._queue.put(text)

    def set_enabled(self, enabled: bool):
        self.enabled = enabled

    def _worker(self):
        try:
            import pythoncom
            import win32com.client
        except ImportError:
            return
        pythoncom.CoInitialize()
        try:
            voice = win32com.client.Dispatch("SAPI.SpVoice")
        except Exception:
            voice = None
        try:
            while not self._stop.is_set():
                try:
                    text = self._queue.get(timeout=0.5)
                except queue.Empty:
                    continue
                if voice is not None:
                    try:
                        voice.Speak(text)
                    except Exception:
                        pass
        finally:
            pythoncom.CoUninitialize()

    def shutdown(self):
        self._stop.set()


def get_local_subnets():
    """抓本機所有 IPv4 網卡的 /24 網段前綴，例如 192.168.186."""
    subnets = set()
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip.startswith("127."):
                continue
            parts = ip.split(".")
            if len(parts) == 4:
                subnets.add(".".join(parts[:3]) + ".")
    except OSError:
        pass
    return sorted(subnets)


def scan_subnet(prefix: str, on_found, on_progress, stop_flag):
    for i in range(1, 255):
        if stop_flag.is_set():
            return
        ip = f"{prefix}{i}"
        on_progress(i)
        try:
            with socket.create_connection((ip, MODBUS_PORT), timeout=SCAN_TIMEOUT_SEC):
                on_found(ip)
        except OSError:
            pass


# ---------------- 排程設定視窗 ----------------
class ScheduleDialog(tk.Toplevel):
    def __init__(self, parent, cfg, on_saved):
        super().__init__(parent)
        self.title("排程設定")
        self.geometry("520x420")
        self.cfg = cfg
        self.on_saved = on_saved
        self.transient(parent)
        self.grab_set()

        self.tree = ttk.Treeview(self, columns=("channel", "action", "time", "days"),
                                  show="headings", height=10)
        for col, label, w in [("channel", "DO", 90), ("action", "動作", 60),
                               ("time", "時間", 70), ("days", "星期", 200)]:
            self.tree.heading(col, text=label)
            self.tree.column(col, width=w, anchor="center")
        self.tree.pack(fill="both", expand=True, padx=10, pady=10)
        self._reload_tree()

        btn_frm = ttk.Frame(self)
        btn_frm.pack(fill="x", padx=10)
        ttk.Button(btn_frm, text="新增", command=self.on_add).pack(side="left", padx=4)
        ttk.Button(btn_frm, text="刪除選取", command=self.on_delete).pack(side="left", padx=4)
        ttk.Button(btn_frm, text="關閉", command=self.destroy).pack(side="right", padx=4)

    def _reload_tree(self):
        self.tree.delete(*self.tree.get_children())
        for idx, rule in enumerate(self.cfg["schedules"]):
            do_name = self.cfg["do_names"][rule["channel"]]
            action = "開啟" if rule["action"] == "on" else "關閉"
            days = "每天" if len(rule["days"]) == 7 else "".join(WEEKDAY_LABELS[d] for d in sorted(rule["days"]))
            self.tree.insert("", "end", iid=str(idx),
                              values=(do_name, action, rule["time"], days))

    def on_add(self):
        RuleEditDialog(self, self.cfg, None, self._after_change)

    def on_delete(self):
        sel = self.tree.selection()
        if not sel:
            return
        idx = int(sel[0])
        del self.cfg["schedules"][idx]
        self._after_change()

    def _after_change(self):
        self._reload_tree()
        self.on_saved()


class RuleEditDialog(tk.Toplevel):
    def __init__(self, parent, cfg, rule_index, on_done):
        super().__init__(parent)
        self.title("新增排程")
        self.geometry("320x260")
        self.cfg = cfg
        self.rule_index = rule_index
        self.on_done = on_done
        self.transient(parent)
        self.grab_set()

        frm = ttk.Frame(self, padding=10)
        frm.pack(fill="both", expand=True)

        ttk.Label(frm, text="通道：").grid(row=0, column=0, sticky="w", pady=4)
        self.channel_var = tk.StringVar(value=cfg["do_names"][0])
        ttk.Combobox(frm, textvariable=self.channel_var, values=cfg["do_names"],
                     state="readonly", width=16).grid(row=0, column=1, pady=4)

        ttk.Label(frm, text="動作：").grid(row=1, column=0, sticky="w", pady=4)
        self.action_var = tk.StringVar(value="開啟")
        ttk.Combobox(frm, textvariable=self.action_var, values=["開啟", "關閉"],
                     state="readonly", width=16).grid(row=1, column=1, pady=4)

        ttk.Label(frm, text="時間 (HH:MM)：").grid(row=2, column=0, sticky="w", pady=4)
        self.time_var = tk.StringVar(value="07:00")
        ttk.Entry(frm, textvariable=self.time_var, width=18).grid(row=2, column=1, pady=4)

        ttk.Label(frm, text="星期：").grid(row=3, column=0, sticky="nw", pady=4)
        self.day_vars = [tk.BooleanVar(value=True) for _ in range(7)]
        day_frm = ttk.Frame(frm)
        day_frm.grid(row=3, column=1, sticky="w")
        for i, label in enumerate(WEEKDAY_LABELS):
            ttk.Checkbutton(day_frm, text=label, variable=self.day_vars[i]).grid(
                row=i // 4, column=i % 4, sticky="w")

        btn_frm = ttk.Frame(frm)
        btn_frm.grid(row=4, column=0, columnspan=2, pady=16)
        ttk.Button(btn_frm, text="儲存", command=self.on_save).pack(side="left", padx=6)
        ttk.Button(btn_frm, text="取消", command=self.destroy).pack(side="left", padx=6)

    def on_save(self):
        t = self.time_var.get().strip()
        try:
            hh, mm = t.split(":")
            assert 0 <= int(hh) <= 23 and 0 <= int(mm) <= 59
            t = f"{int(hh):02d}:{int(mm):02d}"
        except (ValueError, AssertionError):
            messagebox.showwarning("提醒", "時間格式錯誤，請用 HH:MM，例如 07:00")
            return

        days = [i for i, v in enumerate(self.day_vars) if v.get()]
        if not days:
            messagebox.showwarning("提醒", "至少要選一個星期")
            return

        channel = self.cfg["do_names"].index(self.channel_var.get())
        rule = {
            "channel": channel,
            "action": "on" if self.action_var.get() == "開啟" else "off",
            "time": t,
            "days": days,
        }
        if self.rule_index is None:
            self.cfg["schedules"].append(rule)
        else:
            self.cfg["schedules"][self.rule_index] = rule
        self.on_done()
        self.destroy()


# ---------------- 設定視窗（標題 / 掃描網段 / DI DO 命名 / TTS）----------------
class ScrollableFrame(ttk.Frame):
    """帶垂直捲軸的容器，內容放進 self.body。"""
    def __init__(self, parent, height=360):
        super().__init__(parent)
        canvas = tk.Canvas(self, height=height, highlightthickness=0)
        scrollbar = ttk.Scrollbar(self, orient="vertical", command=canvas.yview)
        self.body = ttk.Frame(canvas)

        self.body.bind("<Configure>", lambda e: canvas.configure(scrollregion=canvas.bbox("all")))
        canvas.create_window((0, 0), window=self.body, anchor="nw")
        canvas.configure(yscrollcommand=scrollbar.set)

        canvas.pack(side="left", fill="both", expand=True)
        scrollbar.pack(side="right", fill="y")

        def _on_mousewheel(event):
            canvas.yview_scroll(int(-1 * (event.delta / 120)), "units")
        canvas.bind_all("<MouseWheel>", _on_mousewheel)


class SettingsDialog(tk.Toplevel):
    def __init__(self, parent, cfg, on_saved):
        super().__init__(parent)
        self.title("設定")
        self.geometry("640x560")
        self.cfg = cfg
        self.on_saved = on_saved
        self.transient(parent)
        self.grab_set()

        nb = ttk.Notebook(self)
        nb.pack(fill="both", expand=True, padx=8, pady=8)

        general = ttk.Frame(nb, padding=10)
        naming = ttk.Frame(nb, padding=10)
        nb.add(general, text="基本設定")
        nb.add(naming, text="通道命名 / 語音文字")

        # --- 基本設定 ---
        ttk.Label(general, text="程式標題：").grid(row=0, column=0, sticky="w", pady=6)
        self.title_var = tk.StringVar(value=cfg["title"])
        ttk.Entry(general, textvariable=self.title_var, width=28).grid(row=0, column=1, pady=6)

        ttk.Label(general, text="預設掃描網段前綴：").grid(row=1, column=0, sticky="w", pady=6)
        self.prefix_var = tk.StringVar(value=cfg["scan_prefix"])
        ttk.Entry(general, textvariable=self.prefix_var, width=28).grid(row=1, column=1, pady=6)
        ttk.Label(general, text="例如 192.168.186.（結尾要有小數點）",
                  foreground="grey").grid(row=2, column=1, sticky="w")

        self.tts_var = tk.BooleanVar(value=cfg["tts_enabled"])
        ttk.Checkbutton(general, text="啟用語音播報（DI/DO 狀態變化時唸出）",
                        variable=self.tts_var).grid(row=3, column=0, columnspan=2, sticky="w", pady=10)

        # --- 通道命名 / 語音文字：每個 DI/DO 都可分開設定名稱 + 開啟/關閉要唸的內容 ---
        scroll = ScrollableFrame(naming, height=380)
        scroll.pack(fill="both", expand=True)
        table = scroll.body

        headers = ["通道", "名稱", "開啟時唸", "關閉時唸"]
        for c, h in enumerate(headers):
            ttk.Label(table, text=h, font=("Segoe UI", 9, "bold")).grid(
                row=0, column=c, padx=4, pady=4, sticky="w")

        self.di_name_vars, self.di_on_vars, self.di_off_vars = [], [], []
        for i in range(DI_COUNT):
            r = i + 1
            ttk.Label(table, text=f"DI{i}").grid(row=r, column=0, padx=4, pady=2, sticky="w")
            name_v = tk.StringVar(value=cfg["di_names"][i])
            on_v = tk.StringVar(value=cfg["di_tts_on"][i])
            off_v = tk.StringVar(value=cfg["di_tts_off"][i])
            ttk.Entry(table, textvariable=name_v, width=10).grid(row=r, column=1, padx=4, pady=2)
            ttk.Entry(table, textvariable=on_v, width=18).grid(row=r, column=2, padx=4, pady=2)
            ttk.Entry(table, textvariable=off_v, width=18).grid(row=r, column=3, padx=4, pady=2)
            self.di_name_vars.append(name_v)
            self.di_on_vars.append(on_v)
            self.di_off_vars.append(off_v)

        self.do_name_vars, self.do_on_vars, self.do_off_vars = [], [], []
        for i in range(DO_COUNT):
            r = DI_COUNT + i + 1
            ttk.Label(table, text=f"DO{i}").grid(row=r, column=0, padx=4, pady=2, sticky="w")
            name_v = tk.StringVar(value=cfg["do_names"][i])
            on_v = tk.StringVar(value=cfg["do_tts_on"][i])
            off_v = tk.StringVar(value=cfg["do_tts_off"][i])
            ttk.Entry(table, textvariable=name_v, width=10).grid(row=r, column=1, padx=4, pady=2)
            ttk.Entry(table, textvariable=on_v, width=18).grid(row=r, column=2, padx=4, pady=2)
            ttk.Entry(table, textvariable=off_v, width=18).grid(row=r, column=3, padx=4, pady=2)
            self.do_name_vars.append(name_v)
            self.do_on_vars.append(on_v)
            self.do_off_vars.append(off_v)

        btn_frm = ttk.Frame(self)
        btn_frm.pack(fill="x", padx=10, pady=8)
        ttk.Button(btn_frm, text="儲存", command=self.on_save).pack(side="right", padx=4)
        ttk.Button(btn_frm, text="取消", command=self.destroy).pack(side="right", padx=4)

    def on_save(self):
        self.cfg["title"] = self.title_var.get().strip() or DEFAULT_CONFIG["title"]
        prefix = self.prefix_var.get().strip()
        if prefix and not prefix.endswith("."):
            prefix += "."
        self.cfg["scan_prefix"] = prefix or DEFAULT_CONFIG["scan_prefix"]
        self.cfg["tts_enabled"] = self.tts_var.get()
        self.cfg["di_names"] = [v.get().strip() or f"DI{i}" for i, v in enumerate(self.di_name_vars)]
        self.cfg["do_names"] = [v.get().strip() or f"DO{i}" for i, v in enumerate(self.do_name_vars)]
        self.cfg["di_tts_on"] = [v.get().strip() or f"{self.cfg['di_names'][i]} 已開啟"
                                  for i, v in enumerate(self.di_on_vars)]
        self.cfg["di_tts_off"] = [v.get().strip() or f"{self.cfg['di_names'][i]} 已關閉"
                                   for i, v in enumerate(self.di_off_vars)]
        self.cfg["do_tts_on"] = [v.get().strip() or f"{self.cfg['do_names'][i]} 已開啟"
                                  for i, v in enumerate(self.do_on_vars)]
        self.cfg["do_tts_off"] = [v.get().strip() or f"{self.cfg['do_names'][i]} 已關閉"
                                   for i, v in enumerate(self.do_off_vars)]
        save_config(self.cfg)
        self.on_saved()
        self.destroy()


class Adam6051App:
    def __init__(self, root):
        self.root = root
        self.cfg = load_config()
        self.logger = BufferedLogger(LOG_PATH, LOG_FLUSH_INTERVAL_SEC)
        self.tts = TtsEngine(enabled=self.cfg["tts_enabled"])

        sv_ttk.set_theme(self.cfg.get("theme", "light"))

        root.title(self.cfg["title"])
        root.geometry("640x680")
        root.minsize(640, 680)
        root.resizable(False, False)

        self.client: ModbusTcpClient | None = None
        self.connected = False
        self.poll_stop = threading.Event()
        self.scan_stop = threading.Event()
        self.schedule_stop = threading.Event()
        self._last_fired = {}  # rule_key -> "YYYY-MM-DD HH:MM"
        self.prev_di_bits = None

        self._build_top_bar()
        self._build_connection_bar()
        self._build_di_panel()
        self._build_do_panel()
        self._build_tts_panel()
        self._build_status_bar()

        root.protocol("WM_DELETE_WINDOW", self.on_close)
        self._start_schedule_thread()

    # ---------- UI 組裝 ----------
    def _build_top_bar(self):
        frm = ttk.Frame(self.root, padding=(14, 12, 14, 4))
        frm.pack(fill="x")
        ttk.Button(frm, text="⚙ 設定", command=self.open_settings).pack(side="left")
        ttk.Button(frm, text="🕒 排程設定", command=self.open_schedule).pack(side="left", padx=6)
        self.theme_btn = ttk.Button(frm, text=self._theme_icon(), width=3, command=self.toggle_theme)
        self.theme_btn.pack(side="right")

    def _theme_icon(self):
        return "☀" if self.cfg.get("theme", "light") == "dark" else "🌙"

    def toggle_theme(self):
        new_theme = "dark" if self.cfg.get("theme", "light") == "light" else "light"
        self.cfg["theme"] = new_theme
        sv_ttk.set_theme(new_theme)
        self.theme_btn.config(text=self._theme_icon())
        self._render_di_labels()
        self._render_do_controls()
        save_config(self.cfg)

    def _build_connection_bar(self):
        frm = ttk.LabelFrame(self.root, text="連線", padding=14)
        frm.pack(fill="x", padx=14, pady=(6, 10))

        ttk.Label(frm, text="模組 IP").grid(row=0, column=0, sticky="w", padx=(0, 6))
        self.ip_var = tk.StringVar(value=self.cfg["ip"])
        self.ip_entry = ttk.Entry(frm, textvariable=self.ip_var, width=16)
        self.ip_entry.grid(row=0, column=1, padx=4)

        self.connect_btn = ttk.Button(frm, text="連線", style="Accent.TButton",
                                       command=self.on_connect_click)
        self.connect_btn.grid(row=0, column=2, padx=(12, 4))

        self.scan_btn = ttk.Button(frm, text="掃描網段", command=self.on_scan_click)
        self.scan_btn.grid(row=0, column=3, padx=4)

        self.scan_progress = ttk.Progressbar(frm, length=120, mode="determinate", maximum=254)
        self.scan_progress.grid(row=0, column=4, padx=(12, 0))

    def _build_di_panel(self):
        self.di_frame = ttk.LabelFrame(self.root, text="DI 狀態（唯讀，自動輪詢）", padding=16)
        self.di_frame.pack(fill="x", padx=14, pady=6)
        self._render_di_labels()

    def _render_di_labels(self):
        for w in self.di_frame.winfo_children():
            w.destroy()
        self.di_labels = []
        self.di_name_labels = []
        for i in range(DI_COUNT):
            r, c = divmod(i, 6)
            cell = ttk.Frame(self.di_frame)
            cell.grid(row=r, column=c, padx=10, pady=8)
            lbl = ttk.Label(cell, text=self.cfg["di_names"][i], font=("Segoe UI", 9))
            lbl.pack()
            self.di_name_labels.append(lbl)
            canvas = tk.Canvas(cell, width=22, height=22, highlightthickness=0,
                                bg=self._panel_bg(), bd=0)
            circle = canvas.create_oval(2, 2, 20, 20, fill="#9aa0a6", outline="")
            canvas.pack(pady=(4, 0))
            self.di_labels.append((canvas, circle))

    def _build_do_panel(self):
        self.do_frame = ttk.LabelFrame(self.root, text="DO 控制", padding=16)
        self.do_frame.pack(fill="x", padx=14, pady=6)
        self._render_do_controls()

    def _render_do_controls(self):
        for w in self.do_frame.winfo_children():
            w.destroy()
        self.do_state = [False] * DO_COUNT
        self.do_btns = []
        self.do_lamps = []
        self.do_name_labels = []
        for i in range(DO_COUNT):
            cell = ttk.Frame(self.do_frame)
            cell.grid(row=0, column=i, padx=28, pady=6)
            lbl = ttk.Label(cell, text=self.cfg["do_names"][i], font=("Segoe UI", 12, "bold"))
            lbl.pack()
            self.do_name_labels.append(lbl)

            canvas = tk.Canvas(cell, width=22, height=22, highlightthickness=0,
                                bg=self._panel_bg(), bd=0)
            circle = canvas.create_oval(2, 2, 20, 20, fill="#9aa0a6", outline="")
            canvas.pack(pady=6)
            self.do_lamps.append((canvas, circle))

            btn = ttk.Button(cell, text="開啟", width=12, style="Accent.TButton",
                              command=lambda ch=i: self.on_toggle_do(ch))
            btn.pack()
            self.do_btns.append(btn)

    @staticmethod
    def _panel_bg():
        return "#2b2b2b" if sv_ttk.get_theme() == "dark" else "#fbfbfb"

    def _build_tts_panel(self):
        frm = ttk.LabelFrame(self.root, text="語音播報", padding=16)
        frm.pack(fill="x", padx=14, pady=6)
        self.tts_text_var = tk.StringVar()
        ttk.Entry(frm, textvariable=self.tts_text_var, width=44).pack(side="left", padx=(0, 8))
        ttk.Button(frm, text="🔊 唸出", command=self.on_manual_speak).pack(side="left")

    def _build_status_bar(self):
        self.status_var = tk.StringVar(value="尚未連線")
        bar = ttk.Label(self.root, textvariable=self.status_var, anchor="w",
                         padding=(14, 6))
        bar.pack(fill="x", side="bottom")

    # ---------- 設定 / 排程視窗 ----------
    def open_settings(self):
        SettingsDialog(self.root, self.cfg, self._apply_settings_changes)

    def _apply_settings_changes(self):
        self.root.title(self.cfg["title"])
        self.tts.set_enabled(self.cfg["tts_enabled"])
        self._render_di_labels()
        self._render_do_controls()
        save_config(self.cfg)
        self.logger.log("設定已更新")

    def open_schedule(self):
        ScheduleDialog(self.root, self.cfg, lambda: save_config(self.cfg))

    def on_manual_speak(self):
        text = self.tts_text_var.get().strip()
        if text:
            self.tts.speak(text)
            self.logger.log(f"手動語音播報: {text}")

    # ---------- 掃描 ----------
    def on_scan_click(self):
        if self.scan_btn["text"] == "停止掃描":
            self.scan_stop.set()
            self.scan_btn.config(text="掃描網段")
            return

        subnets = set(get_local_subnets())
        subnets.add(self.cfg["scan_prefix"])
        subnets = sorted(subnets)
        self.status_var.set(f"掃描中... 網段：{', '.join(subnets)}")
        self.scan_progress["value"] = 0
        self.scan_stop.clear()
        self.scan_btn.config(text="停止掃描")

        def worker():
            found_ips = []

            def on_found(ip):
                found_ips.append(ip)
                self.root.after(0, lambda: self.status_var.set(f"找到模組：{ip}"))

            def on_progress(i):
                self.root.after(0, lambda: self.scan_progress.config(value=i))

            for prefix in subnets:
                if self.scan_stop.is_set():
                    break
                scan_subnet(prefix, on_found, on_progress, self.scan_stop)

            def finish():
                self.scan_btn.config(text="掃描網段")
                if found_ips:
                    self.ip_var.set(found_ips[0])
                    self.status_var.set(f"掃描完成，找到 {len(found_ips)} 台：{', '.join(found_ips)}")
                    self.logger.log(f"掃描找到模組: {found_ips}")
                else:
                    self.status_var.set("掃描完成，沒有找到 502 port 的模組")

            self.root.after(0, finish)

        threading.Thread(target=worker, daemon=True).start()

    # ---------- 連線 ----------
    def on_connect_click(self):
        if self.connected:
            self.disconnect()
            return

        ip = self.ip_var.get().strip()
        if not ip:
            messagebox.showwarning("提醒", "請先輸入 IP")
            return

        self.status_var.set(f"連線中 {ip} ...")
        self.connect_btn.config(state="disabled")

        def worker():
            client = ModbusTcpClient(ip, port=MODBUS_PORT, timeout=2)
            ok = client.connect()
            if ok:
                try:
                    rr = client.read_coils(DO_BASE_ADDR, count=DO_COUNT)
                    if rr.isError():
                        ok = False
                except Exception:
                    ok = False

            def finish():
                self.connect_btn.config(state="normal")
                if ok:
                    self.client = client
                    self.connected = True
                    self.connect_btn.config(text="斷線")
                    self.ip_entry.config(state="disabled")
                    self.status_var.set(f"已連線 {ip}")
                    self.cfg["ip"] = ip
                    save_config(self.cfg)
                    self.logger.log(f"連線成功 {ip}")
                    self.start_polling()
                else:
                    self.status_var.set(f"連線失敗 {ip}，請確認 IP / 網路 / port 502")
                    self.logger.log(f"連線失敗 {ip}")

            self.root.after(0, finish)

        threading.Thread(target=worker, daemon=True).start()

    def disconnect(self):
        self.poll_stop.set()
        if self.client:
            try:
                self.client.close()
            except Exception:
                pass
        self.client = None
        self.connected = False
        self.connect_btn.config(text="連線")
        self.ip_entry.config(state="normal")
        self.status_var.set("已斷線")
        self.logger.log("已斷線")

    # ---------- 輪詢 DI/DO 狀態 ----------
    def start_polling(self):
        self.poll_stop.clear()

        def worker():
            while not self.poll_stop.is_set():
                if self.client:
                    try:
                        di = self.client.read_discrete_inputs(0, count=DI_COUNT)
                        do = self.client.read_coils(DO_BASE_ADDR, count=DO_COUNT)
                        if not di.isError() and not do.isError():
                            self.root.after(0, lambda d=list(di.bits), o=list(do.bits): self.update_ui(d, o))
                    except Exception as e:
                        self.logger.log(f"輪詢錯誤: {e}")
                time.sleep(POLL_INTERVAL_SEC)

        threading.Thread(target=worker, daemon=True).start()

    def update_ui(self, di_bits, do_bits):
        for i in range(DI_COUNT):
            canvas, circle = self.di_labels[i]
            color = "#2ecc71" if di_bits[i] else "#9aa0a6"
            canvas.itemconfig(circle, fill=color)

        if self.prev_di_bits is not None:
            for i in range(DI_COUNT):
                if di_bits[i] != self.prev_di_bits[i]:
                    name = self.cfg["di_names"][i]
                    state_txt = "開啟" if di_bits[i] else "關閉"
                    tts_text = self.cfg["di_tts_on"][i] if di_bits[i] else self.cfg["di_tts_off"][i]
                    self.logger.log(f"{name} (DI{i}) 狀態變化 -> {state_txt}")
                    self.tts.speak(tts_text)
        self.prev_di_bits = di_bits

        for i in range(DO_COUNT):
            state = bool(do_bits[i])
            self.do_state[i] = state
            canvas, circle = self.do_lamps[i]
            canvas.itemconfig(circle, fill="#e74c3c" if state else "#9aa0a6")
            self.do_btns[i].config(text="關閉" if state else "開啟",
                                    style="TButton" if state else "Accent.TButton")

    # ---------- DO 控制 ----------
    def on_toggle_do(self, ch: int):
        if not self.connected or not self.client:
            messagebox.showwarning("提醒", "請先連線模組")
            return
        self.set_do(ch, not self.do_state[ch], source="手動")

    def set_do(self, ch: int, new_state: bool, source: str = "手動"):
        if not self.connected or not self.client:
            self.logger.log(f"排程觸發 DO{ch} 失敗：尚未連線")
            return

        def worker():
            try:
                rr = self.client.write_coil(DO_BASE_ADDR + ch, new_state)
                ok = not rr.isError()
            except Exception as e:
                ok = False
                self.logger.log(f"寫入 DO{ch} 例外: {e}")

            def finish():
                name = self.cfg["do_names"][ch]
                state_txt = "開" if new_state else "關"
                if ok:
                    self.logger.log(f"[{source}] {name} (DO{ch}) -> {state_txt}")
                    self.status_var.set(f"{name} 已設為 {state_txt}")
                    tts_text = self.cfg["do_tts_on"][ch] if new_state else self.cfg["do_tts_off"][ch]
                    self.tts.speak(tts_text)
                else:
                    self.status_var.set(f"{name} 寫入失敗")
                    self.logger.log(f"[{source}] {name} (DO{ch}) 寫入失敗")
                    if source == "手動":
                        messagebox.showerror("錯誤", f"{name} 寫入失敗，請確認連線")

            self.root.after(0, finish)

        threading.Thread(target=worker, daemon=True).start()

    # ---------- 排程執行緒 ----------
    def _start_schedule_thread(self):
        def worker():
            while not self.schedule_stop.wait(SCHEDULE_CHECK_INTERVAL_SEC):
                now = datetime.datetime.now()
                cur_time = now.strftime("%H:%M")
                cur_weekday = now.weekday()
                cur_minute_key = now.strftime("%Y-%m-%d %H:%M")
                for idx, rule in enumerate(self.cfg["schedules"]):
                    if rule["time"] != cur_time or cur_weekday not in rule["days"]:
                        continue
                    if self._last_fired.get(idx) == cur_minute_key:
                        continue
                    self._last_fired[idx] = cur_minute_key
                    ch = rule["channel"]
                    new_state = rule["action"] == "on"
                    self.root.after(0, lambda c=ch, s=new_state: self.set_do(c, s, source="排程"))

        threading.Thread(target=worker, daemon=True).start()

    def on_close(self):
        self.poll_stop.set()
        self.scan_stop.set()
        self.schedule_stop.set()
        if self.client:
            try:
                self.client.close()
            except Exception:
                pass
        self.logger.shutdown()
        self.tts.shutdown()
        self.root.destroy()


if __name__ == "__main__":
    root = tk.Tk()
    app = Adam6051App(root)
    root.mainloop()

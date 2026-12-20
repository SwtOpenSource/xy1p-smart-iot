# ADAM-6051 DI/DO 控制 — Web 版

桌面版 `adam6051_gui.py` 的瀏覽器版本：FastAPI 後端直接用 Modbus TCP 控制 ADAM-6051，前端是單頁網頁，手機、平板、電腦都能開。

## 跟桌面版的差異

| 項目 | 桌面版 | Web 版 |
|---|---|---|
| 輪詢／排程 | 程式要一直開著 | 伺服器常駐，不用開著瀏覽器 |
| 語音播報 | Windows SAPI | 開著頁面的瀏覽器用 Web Speech API（zh-TW）播報，可各台電腦自己開關 |
| 多人同時看 | 無 | 可，狀態用 WebSocket 即時推送 |
| 登入 | 無 | HTTP Basic（`APP_USER` / `APP_PASSWORD`，沒設就拒絕存取） |
| 斷線 | 手動重連 | 預設自動重連（按「斷線」後停用，再連線即恢復） |
| 區網掃描 | 掃本機網段 | 掃伺服器所在網段 |

Modbus 位址一樣：DI0~11 = discrete input 0~11，DO0~1 = coil 16~17（環境變數 `DO_BASE_ADDR` 可改）。

## 部署（Docker）

主機要能直連 ADAM-6051 的網段（502 port）。

```bash
cd web
cp .env.example .env   # 改帳密
docker compose up -d --build
```

開 `http://<主機IP>:8080/`。

**圖控**：「樓層管理」上傳平面圖（PNG/JPG/WebP），在「編輯標記」把 DI/DO 放到圖上；可切平面／立體，立體可看全部樓層堆疊。平面圖存在 `data/floors/`，**不進 git**。
Synology Container Manager 不會自動建 bind mount 資料夾，`data/` 必須先存在（repo 已附空資料夾）。設定和 `log.txt` 存在 `web/data/`。對外開放請放在 HTTPS 反向代理後面。

## 本機開發測試（不接真模組）

```bash
pip install -r requirements.txt
python fake_adam.py 5020 &          # 假模組，DI 會隨機跳
MODBUS_PORT=5020 APP_USER=t APP_PASSWORD=t uvicorn app:app --port 8765
```

連線 IP 填 `127.0.0.1`。

# xy1p-smart-iot

Advantech ADAM-6051（16-ch isolated digital I/O w/ counter module）本地 DI/DO 控制小工具，透過 Modbus TCP 直接控制，取代廠商 BA 系統排程失效時的手動應急方案，也可長期做為輕量開機自動排程 + 語音播報的控制端。

## 背景

社區地下室排風扇原本由第三方 BA 系統排程控制，某次系統設定跑掉後排程完全失效，且施工期間需要即時控制排風以避免有機廢氣（Epoxy 地坪施工）累積風險。因此改用 Advantech ADAM-6051 乾接點模組 + 本工具直接用 Modbus TCP 控制，繞過不穩定的 BA 軟體。

## 功能

- DI0~DI11 狀態即時顯示（自動輪詢）
- DO0~DO1 開關控制
- IP 可手動輸入，或一鍵掃描區網找開 502 port 的模組
- 設定：程式標題、預設掃描網段、每個 DI/DO 可自訂名稱
- 每個 DI/DO 的「開啟時」「關閉時」都可各自設定要播報的語音文字
- 排程：時間到自動開/關指定 DO（背景執行緒，程式需保持開啟，不做成 Windows Service）
- Log：操作記錄緩衝於記憶體，每 10 分鐘寫入一次 `log.txt`，避免持續佔用檔案
- 語音播報：使用 Windows 內建 SAPI（透過 pywin32），不需額外安裝語音引擎
- 現代化 UI：[sv_ttk](https://github.com/rdbende/Sun-Valley-ttk-theme)（Windows 11 Fluent 風格），支援亮/暗色切換

## Modbus 位址對照（ADAM-6051）

Advantech ADAM-6000 系列有一個容易踩雷的共通慣例：**DI 走 Discrete Input（Function 02），DO 走 Coil（Function 01 讀 / 05 寫），但 DO 的 coil 位址不是從 0 開始，是固定從 16 開始**（可能是預留給最大 16 路 DI 的位址空間）。

| 項目 | Modbus 類型 | 位址 |
|---|---|---|
| DI0~DI11 | Discrete Input | 0~11 |
| DO0~DO1 | Coil | 16~17 |
| Counter0~1 | Input Register (32-bit) | 0~1（本工具未使用） |

若接其他型號（DI/DO 數量不同），DO 起始位址請對照官方手冊或用 `DO_BASE_ADDR` 常數調整。

## 使用方式

直接下載 Release 的 `ADAM6051_Control.exe`，雙擊執行即可，不需要安裝 Python。

或從原始碼執行：

```bash
pip install -r requirements.txt
python adam6051_gui.py
```

## 自行打包 exe

```powershell
.\build.ps1
```

會在 `dist\ADAM6051_Control.exe` 產生單一執行檔（含所有相依套件，目標電腦不需裝 Python）。

## 排程 vs Windows Service

刻意選擇「程式常駐 + 內建排程執行緒」而非包成 Windows Service：

- Service 跑在 Session 0，沒有桌面/音效輸出，語音播報功能在 Service 裡幾乎沒辦法正常出聲
- 這支工具本來就要留給人手動看 DI 燈號、緊急手動開關，本來就得常駐開著
- 開機自動啟動：把 exe 捷徑丟到「啟動」資料夾即可

## 版更記錄

見 [CHANGELOG.md](CHANGELOG.md)（目前版本：v0.1）

## 作者

逆轉科技 Peter

## License

MIT License，詳見 [LICENSE](LICENSE)。

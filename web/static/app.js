const WD = ["一", "二", "三", "四", "五", "六", "日"];
let cfg = null, st = { connected: false, di: [], do: [] };
const busy = new Set();
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function api(method, url, body) {
  // 用 origin 組完整網址：網址列若帶 user:pass@，相對路徑 fetch 會被瀏覽器拒絕
  const r = await fetch(location.origin + url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || r.statusText);
  return data;
}
const status = (t) => { $("status").textContent = t; };

// ---- 語音：瀏覽器 Web Speech API，開關存在這台裝置（localStorage）----
const ttsLocal = () => localStorage.getItem("tts") !== "0";
function speak(text, force = false) {
  if ((!force && !ttsLocal()) || !text) return true;
  if (!("speechSynthesis" in window)) return false;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "zh-TW";
  const vs = speechSynthesis.getVoices();
  const v = vs.find((v) => /zh[-_]TW/i.test(v.lang)) || vs.find((v) => /^zh/i.test(v.lang));
  if (v) u.voice = v;
  speechSynthesis.cancel(); // iOS 有時卡在暫停狀態
  speechSynthesis.speak(u);
  return true;
}
if ("speechSynthesis" in window) speechSynthesis.getVoices(); // 預載語音清單
$("ttsTest").onclick = () => {
  // 手機／平板要使用者先點一下才能出聲，這顆按鈕同時當解鎖
  if (!speak("語音播報測試，聽得到代表這台裝置可以播報", true)) {
    alert("這個瀏覽器不支援語音播報");
    return;
  }
  const vs = speechSynthesis.getVoices();
  status(vs.some((v) => /^zh/i.test(v.lang)) ? "已送出測試語音" : "已送出測試語音（這台裝置沒有中文語音，可能用英文發音或沒聲音，請到系統設定安裝中文語音）");
};

function applyTheme() { document.body.classList.toggle("dark", (localStorage.getItem("theme") || cfg.theme) === "dark"); }

function devCard(kind, i) {
  const icon = cfg[kind + "_icons"][i];
  const ctl = kind === "do" ? `<button class="switch" id="sw${i}" data-ch="${i}" aria-label="開關"></button>` : "";
  return `<div class="dev ${kind}" id="${kind}${i}">
    <div class="ico-wrap">${iconSvg(icon)}</div>
    <div class="meta"><div class="name">${esc(cfg[kind + "_names"][i])}</div><div class="st"></div><div class="ch">${kind.toUpperCase()}${i}</div></div>
    ${ctl}<button class="edit" data-kind="${kind}" data-i="${i}" title="編輯">✎</button></div>`;
}

function renderStatic() {
  document.title = $("title").textContent = cfg.title;
  $("prefix").value ||= cfg.scan_prefix;
  if (!st.connected) $("ip").value ||= cfg.ip;
  const idx = (kind) => cfg[kind + "_names"].map((_, i) => i).filter((i) => cfg[kind + "_enabled"][i]);
  $("doList").innerHTML = idx("do").map((i) => devCard("do", i)).join("") || `<p class="hint">沒有顯示中的 DO，請到「設備設定」開啟。</p>`;
  $("diList").innerHTML = idx("di").map((i) => devCard("di", i)).join("") || `<p class="hint">沒有顯示中的 DI。</p>`;
  document.querySelectorAll(".switch").forEach((b) => (b.onclick = () => toggleDo(+b.dataset.ch)));
  document.querySelectorAll(".dev .edit").forEach((b) => (b.onclick = () => editChannel(b.dataset.kind, +b.dataset.i, true)));
  applyTheme();
  window.renderMap?.();
  renderState();
}

function renderState() {
  $("connChip").textContent = st.connected ? `已連線 ${st.ip}` : "未連線";
  $("connChip").className = "chip" + (st.connected ? " ok" : "");
  $("connBtn").textContent = st.connected ? "斷線" : "連線";
  $("ip").disabled = st.connected;
  if (st.connected) $("ip").value = st.ip;
  $("scanBtn").disabled = st.scanning;
  $("banner").hidden = st.connected;
  $("banner").innerHTML = `無法連到模組 ${esc(cfg?.ip || "")}，設備狀態不是即時的。<button id="bannerFix">連線設定</button>`;
  $("bannerFix").onclick = () => { $("connPanel").hidden = false; $("ip").focus(); };
  if (!cfg) return;
  let doOn = 0, diOn = 0, doN = 0, diN = 0;
  cfg.do_names.forEach((_, i) => {
    const el = $("do" + i); if (!el) return;
    const on = !!st.do[i]; doN++; if (on) doOn++;
    el.classList.toggle("on", on); el.classList.toggle("offline", !st.connected);
    el.querySelector(".st").textContent = !st.connected ? "未連線" : on ? "運轉中" : "已停止";
    const icon = el.querySelector(".ico"); icon.classList.toggle("spin", on && cfg.do_icons[i] === "fan");
    const sw = $("sw" + i); sw.classList.toggle("on", on); sw.classList.toggle("busy", busy.has(i)); sw.disabled = !st.connected || busy.has(i);
  });
  cfg.di_names.forEach((_, i) => {
    const el = $("di" + i); if (!el) return;
    const on = !!st.di[i]; diN++; if (on) diOn++;
    el.classList.toggle("on", on); el.classList.toggle("offline", !st.connected);
    el.querySelector(".st").textContent = !st.connected ? "—" : on ? "ON" : "OFF";
  });
  $("doSum").textContent = st.connected ? `${doOn} / ${doN} 運轉中` : "";
  $("diSum").textContent = st.connected ? `${diOn} / ${diN} ON` : "";
  window.renderMapState?.();
}

async function toggleDo(ch) {
  busy.add(ch); renderState();
  try { await api("POST", `/api/do/${ch}`, { on: !st.do[ch] }); }
  catch (e) { alert(`${cfg.do_names[ch]} 切換失敗：${e.message}`); }
  finally { busy.delete(ch); renderState(); }
}

// ---- 連線 ----
$("connToggle").onclick = () => { $("connPanel").hidden = !$("connPanel").hidden; };
$("connBtn").onclick = async () => {
  try {
    if (st.connected) { await api("POST", "/api/disconnect"); status("已斷線（已停用自動重連，重新連線後恢復）"); }
    else {
      status("連線中…");
      const r = await api("POST", "/api/connect", { ip: $("ip").value.trim() });
      if (r.ok) { status("已連線"); if (!cfg.auto_connect) { cfg.auto_connect = true; cfg = await api("PUT", "/api/config", cfg); } }
      else status("連線失敗，請確認 IP / 網路 / port 502");
    }
  } catch (e) { status(e.message); }
};
$("scanBtn").onclick = async () => {
  $("scanResult").textContent = "掃描中…（約數秒）";
  try {
    const r = await api("POST", "/api/scan", { prefix: $("prefix").value.trim() });
    $("scanResult").innerHTML = r.found.length
      ? "找到：" + r.found.map((ip) => `<a href="#" data-ip="${esc(ip)}">${esc(ip)}</a>`).join("、") + "（點一下帶入）"
      : "沒有找到開 502 port 的設備";
    document.querySelectorAll("#scanResult a").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); if (!st.connected) $("ip").value = a.dataset.ip; }));
  } catch (e) { $("scanResult").textContent = e.message; }
};

$("tts").checked = ttsLocal();
$("tts").onchange = () => localStorage.setItem("tts", $("tts").checked ? "1" : "0");
$("themeBtn").onclick = () => {
  const cur = document.body.classList.contains("dark") ? "dark" : "light";
  localStorage.setItem("theme", cur === "dark" ? "light" : "dark");
  applyTheme();
};

// ---- 排程 ----
function renderSched() {
  $("schedBody").innerHTML = cfg.schedules.map((r, i) =>
    `<tr><td>${esc(cfg.do_names[r.channel])}</td><td>${r.action === "on" ? "開啟" : "關閉"}</td><td>${r.time}</td>
     <td>${r.days.length === 7 ? "每天" : r.days.map((d) => WD[d]).join("")}</td><td><button data-i="${i}">刪除</button></td></tr>`).join("")
    || `<tr><td colspan="5" class="hint">尚無排程</td></tr>`;
  $("schedBody").querySelectorAll("button").forEach((b) => (b.onclick = async () => {
    const s = cfg.schedules.slice(); s.splice(+b.dataset.i, 1);
    cfg = await api("PUT", "/api/config", { schedules: s }); renderSched();
  }));
}
$("schedBtn").onclick = () => {
  $("rCh").innerHTML = cfg.do_names.map((n, i) => `<option value="${i}">${esc(n)}</option>`).join("");
  $("rDays").innerHTML = WD.map((w, i) => `<label class="chk"><input type="checkbox" value="${i}" checked>${w}</label>`).join("");
  renderSched(); $("schedDlg").showModal();
};
$("rAdd").onclick = async () => {
  const days = [...$("rDays").querySelectorAll("input:checked")].map((x) => +x.value);
  if (!$("rTime").value) return alert("請填時間");
  if (!days.length) return alert("至少要選一個星期");
  try {
    cfg = await api("PUT", "/api/config", { schedules: [...cfg.schedules, { channel: +$("rCh").value, action: $("rAct").value, time: $("rTime").value, days }] });
    renderSched();
  } catch (e) { alert(e.message); }
};
$("schedClose").onclick = () => $("schedDlg").close();

// ---- 設備設定（草稿 draft，按儲存才送出）----
let draft = null;
function renderSetLists() {
  const item = (kind, i) => `<div class="ch-item ${draft[kind + "_enabled"][i] ? "" : "hidden-ch"}" data-kind="${kind}" data-i="${i}">
    ${iconSvg(draft[kind + "_icons"][i])}<div class="nm">${esc(draft[kind + "_names"][i])}<small>${kind.toUpperCase()}${i}・${ICONS[draft[kind + "_icons"][i]]?.label || ""}</small></div>
    <label class="chk" onclick="event.stopPropagation()"><input type="checkbox" ${draft[kind + "_enabled"][i] ? "checked" : ""} data-en="${kind}" data-i="${i}">顯示</label></div>`;
  $("setDo").innerHTML = draft.do_names.map((_, i) => item("do", i)).join("");
  $("setDi").innerHTML = draft.di_names.map((_, i) => item("di", i)).join("");
  document.querySelectorAll(".ch-item").forEach((el) => (el.onclick = () => editChannel(el.dataset.kind, +el.dataset.i, false)));
  document.querySelectorAll("[data-en]").forEach((x) => (x.onchange = () => { draft[x.dataset.en + "_enabled"][+x.dataset.i] = x.checked; renderSetLists(); }));
}
$("setBtn").onclick = () => {
  draft = JSON.parse(JSON.stringify(cfg));
  $("sTitle").value = cfg.title; $("sPrefix").value = cfg.scan_prefix; $("sAuto").checked = cfg.auto_connect;
  renderSetLists();
  $("setDlg").showModal();
};
$("setSave").onclick = async () => {
  draft.title = $("sTitle").value.trim() || cfg.title; draft.scan_prefix = $("sPrefix").value.trim(); draft.auto_connect = $("sAuto").checked;
  try { cfg = await api("PUT", "/api/config", draft); renderStatic(); $("setDlg").close(); } catch (e) { alert(e.message); }
};
$("setClose").onclick = () => $("setDlg").close();

// ---- 單一通道編輯（名稱／圖示／播報文字／顯示）----
let chCtx = null;
function editChannel(kind, i, direct) {
  // direct=true：從主畫面點 ✎，套用後直接存；false：在設備設定裡，改草稿
  const src = direct ? JSON.parse(JSON.stringify(cfg)) : draft;
  chCtx = { kind, i, direct, src, icon: src[kind + "_icons"][i] };
  $("chTitle").textContent = `編輯 ${kind.toUpperCase()}${i}`;
  $("chName").value = src[kind + "_names"][i];
  $("chOn").value = src[kind + "_tts_on"][i];
  $("chOff").value = src[kind + "_tts_off"][i];
  $("chEn").checked = src[kind + "_enabled"][i];
  renderIconGrid();
  $("chDlg").showModal();
}
function renderIconGrid() {
  $("iconGrid").innerHTML = Object.entries(ICONS).map(([k, v]) =>
    `<button type="button" class="icon-opt ${k === chCtx.icon ? "sel" : ""}" data-k="${k}">${iconSvg(k)}${esc(v.label)}</button>`).join("");
  $("iconGrid").querySelectorAll(".icon-opt").forEach((b) => (b.onclick = () => {
    const oldLabel = ICONS[chCtx.icon]?.label;
    chCtx.icon = b.dataset.k;
    // 名稱還是預設值（DI0 / DO1 / 舊圖示名稱）就順便帶入新圖示名稱
    const nm = $("chName").value.trim();
    if (!nm || /^D[IO]\d+$/.test(nm) || nm === oldLabel) $("chName").value = ICONS[chCtx.icon].label;
    renderIconGrid();
  }));
}
$("chOnTest").onclick = () => speak($("chOn").value, true);
$("chOffTest").onclick = () => speak($("chOff").value, true);
$("chOk").onclick = async () => {
  const { kind, i, direct, src } = chCtx;
  const oldName = src[kind + "_names"][i], name = $("chName").value.trim() || `${kind.toUpperCase()}${i}`;
  src[kind + "_names"][i] = name;
  src[kind + "_icons"][i] = chCtx.icon;
  src[kind + "_enabled"][i] = $("chEn").checked;
  // 播報文字若還是「舊名稱 已開啟」的預設句，跟著改名
  const on = $("chOn").value, off = $("chOff").value;
  src[kind + "_tts_on"][i] = on === `${oldName} 已開啟` ? `${name} 已開啟` : on;
  src[kind + "_tts_off"][i] = off === `${oldName} 已關閉` ? `${name} 已關閉` : off;
  if (direct) {
    try { cfg = await api("PUT", "/api/config", src); renderStatic(); } catch (e) { return alert(e.message); }
  } else renderSetLists();
  $("chDlg").close();
};
$("chCancel").onclick = () => $("chDlg").close();

// ---- 即時更新 ----
function addLog(line) {
  const el = $("log"), atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
  el.textContent += line + "\n";
  if (atBottom) el.scrollTop = el.scrollHeight;
}
async function openWs() {
  try {
    const { token } = await api("POST", "/api/ws-token");
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?token=${encodeURIComponent(token)}`);
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "state") { st = m; renderState(); }
      else if (m.type === "log") addLog(m.line);
      else if (m.type === "logs") { $("log").textContent = ""; m.lines.forEach(addLog); }
      else if (m.type === "speak") speak(m.text);
      else if (m.type === "config") { cfg = m.config; renderStatic(); }
    };
    ws.onclose = () => { status("與伺服器斷線，3 秒後重試…"); setTimeout(openWs, 3000); };
    ws.onopen = () => status("");
  } catch (e) { status("無法連到伺服器：" + e.message); setTimeout(openWs, 5000); }
}

(async () => { cfg = await api("GET", "/api/config"); renderStatic(); openWs(); })();

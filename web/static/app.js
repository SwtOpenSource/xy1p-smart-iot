const WD = ["一", "二", "三", "四", "五", "六", "日"];
let cfg = null, st = { connected: false, di: [], do: [] };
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

// ---- 語音：瀏覽器 Web Speech API，是否播報存在這台電腦（localStorage）----
const ttsLocal = () => localStorage.getItem("tts") !== "0";
function speak(text) {
  if (!ttsLocal() || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "zh-TW";
  const v = speechSynthesis.getVoices().find((v) => v.lang.replace("_", "-").startsWith("zh-TW"));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

function applyTheme() { document.body.classList.toggle("dark", (localStorage.getItem("theme") || cfg.theme) === "dark"); }

function renderStatic() {
  document.title = $("title").textContent = cfg.title;
  $("prefix").value ||= cfg.scan_prefix;
  if (!st.connected) $("ip").value ||= cfg.ip;
  $("diList").innerHTML = cfg.di_names.map((n, i) => `<div class="di"><span class="dot" id="di${i}"></span><span>${esc(n)}</span></div>`).join("");
  $("doList").innerHTML = cfg.do_names.map((n, i) =>
    `<div class="do"><span class="dot" id="dol${i}"></span><span class="name">${esc(n)}</span><button id="dob${i}" data-ch="${i}">開啟</button></div>`).join("");
  document.querySelectorAll("#doList button").forEach((b) => (b.onclick = () => toggleDo(+b.dataset.ch)));
  applyTheme();
  renderState();
}

function renderState() {
  $("connDot").className = "dot" + (st.connected ? " on" : "");
  $("connBtn").textContent = st.connected ? "斷線" : "連線";
  $("ip").disabled = st.connected;
  if (st.connected) $("ip").value = st.ip;
  $("scanBtn").disabled = st.scanning;
  if (!cfg) return;
  cfg.di_names.forEach((_, i) => { const d = $("di" + i); if (d) d.className = "dot" + (st.di[i] ? " on" : ""); });
  cfg.do_names.forEach((_, i) => {
    const on = !!st.do[i], b = $("dob" + i);
    if (!b) return;
    $("dol" + i).className = "dot" + (on ? " doon" : "");
    b.textContent = on ? "關閉" : "開啟";
    b.className = on ? "" : "accent";
    b.disabled = !st.connected;
  });
}

async function toggleDo(ch) {
  try { await api("POST", `/api/do/${ch}`, { on: !st.do[ch] }); }
  catch (e) { alert(`${cfg.do_names[ch]} 寫入失敗：${e.message}`); }
}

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
  $("scanResult").textContent = "掃描中…";
  try {
    const r = await api("POST", "/api/scan", { prefix: $("prefix").value.trim() });
    $("scanResult").innerHTML = r.found.length
      ? "找到：" + r.found.map((ip) => `<a href="#" data-ip="${esc(ip)}">${esc(ip)}</a>`).join("、")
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

// ---- 設定 ----
$("setBtn").onclick = () => {
  $("sTitle").value = cfg.title; $("sPrefix").value = cfg.scan_prefix; $("sAuto").checked = cfg.auto_connect;
  const row = (kind, i) => `<tr><td>${kind.toUpperCase()}${i}</td>
    <td><input data-k="${kind}_names" data-i="${i}" value="${esc(cfg[kind + "_names"][i])}"></td>
    <td><input data-k="${kind}_tts_on" data-i="${i}" value="${esc(cfg[kind + "_tts_on"][i])}"></td>
    <td><input data-k="${kind}_tts_off" data-i="${i}" value="${esc(cfg[kind + "_tts_off"][i])}"></td></tr>`;
  $("setBody").innerHTML = cfg.di_names.map((_, i) => row("di", i)).join("") + cfg.do_names.map((_, i) => row("do", i)).join("");
  $("setDlg").showModal();
};
$("setSave").onclick = async () => {
  const n = JSON.parse(JSON.stringify(cfg));
  n.title = $("sTitle").value.trim() || cfg.title; n.scan_prefix = $("sPrefix").value.trim(); n.auto_connect = $("sAuto").checked;
  $("setBody").querySelectorAll("input").forEach((x) => (n[x.dataset.k][+x.dataset.i] = x.value));
  try { cfg = await api("PUT", "/api/config", n); renderStatic(); $("setDlg").close(); } catch (e) { alert(e.message); }
};
$("setClose").onclick = () => $("setDlg").close();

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

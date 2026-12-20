// 圖控：樓層平面圖＋設備標記，平面／立體顯示，編輯模式拖放
// 共用 app.js 的全域：cfg, st, $, esc, api, iconSvg, toggleDo, renderStatic
let mapFloor = localStorage.getItem("mapFloor") || "";   // 樓層 id 或 "all"
let mapView = localStorage.getItem("mapView") || "2d";
let editing = false, editMarkers = null, pick = null;      // pick = {kind, ch}

const markersNow = () => (editing ? editMarkers : cfg.markers);
const chName = (k, i) => cfg[k + "_names"][i];

function renderMap() {
  const floors = cfg.floors;
  $("mapEmpty").hidden = floors.length > 0;
  $("mapStage").hidden = !floors.length;
  $("viewSeg").hidden = $("mapEdit").hidden = !floors.length;
  if (floors.length && mapFloor !== "all" && !floors.some((f) => f.id === mapFloor)) mapFloor = floors[0].id;
  if (mapFloor === "all" && (mapView !== "3d" || editing)) mapFloor = floors[0]?.id || "";
  $("floorTabs").innerHTML = floors.map((f) => `<button data-f="${f.id}" class="${f.id === mapFloor ? "sel" : ""}">${esc(f.name)}</button>`).join("")
    + (floors.length > 1 && mapView === "3d" && !editing ? `<button data-f="all" class="${mapFloor === "all" ? "sel" : ""}">全部</button>` : "");
  $("floorTabs").hidden = !floors.length;
  $("floorTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { mapFloor = b.dataset.f; localStorage.setItem("mapFloor", mapFloor); renderMap(); }));
  $("viewSeg").querySelectorAll("button").forEach((b) => b.classList.toggle("sel", b.dataset.v === mapView));
  $("mapSec").classList.toggle("v3d", mapView === "3d");
  $("mapSec").classList.toggle("editing", editing);
  $("mapEditBar").hidden = !editing;
  $("mapEdit").hidden = editing || !floors.length;
  if (!floors.length) return;

  const plane = (f, i, n) => `<div class="map-plane" data-floor="${f.id}" style="${n ? `z-index:${n - i}` : ""}">
      <span class="flabel">${esc(f.name)}</span>
      <img src="/floors/${f.file}" alt="${esc(f.name)}">
      ${markersNow().map((m, mi) => (m.floor === f.id ? pinHtml(m, mi) : "")).join("")}
    </div>`;
  if (mapFloor === "all") {
    $("mapStage").innerHTML = `<div class="stack">${floors.map((f, i) => plane(f, i, floors.length)).join("")}</div>`;
    layoutStack();
  } else {
    const f = floors.find((x) => x.id === mapFloor);
    $("mapStage").innerHTML = plane(f);
  }
  bindPins();
  if (editing) renderPalette();
  renderMapState();
}

function pinHtml(m, mi) {
  return `<div class="pin ${m.kind}" data-mi="${mi}" style="left:${m.x}%;top:${m.y}%">
    <div class="pin-body"><div class="dotc">${iconSvg(cfg[m.kind + "_icons"][m.ch])}</div><div class="plabel">${esc(chName(m.kind, m.ch))}</div></div>
    <button class="rm" title="移除">✕</button></div>`;
}

// 立體全部樓層：每層往下錯開，圖片載入後才知道高度
function layoutStack() {
  const stack = $("mapStage").querySelector(".stack");
  const planes = [...stack.querySelectorAll(".map-plane")];
  const place = () => {
    const w = stack.clientWidth, gap = Math.max(110, w * 0.2);
    let maxH = 0;
    planes.forEach((p, i) => {
      p.style.top = `${i * gap}px`;
      maxH = Math.max(maxH, i * gap + p.offsetHeight * 0.55);
    });
    stack.style.height = `${maxH}px`;
  };
  planes.forEach((p) => p.querySelector("img").addEventListener("load", place));
  place();
  planes.forEach((p) => {
    p.onmouseenter = () => planes.forEach((q) => q.classList.toggle("dim", q !== p));
    p.onmouseleave = () => planes.forEach((q) => q.classList.remove("dim"));
  });
}

function renderMapState() {
  if (!cfg || !cfg.floors.length) return;
  document.querySelectorAll("#mapStage .pin").forEach((el) => {
    const m = markersNow()[+el.dataset.mi]; if (!m) return;
    const on = !!(m.kind === "do" ? st.do : st.di)[m.ch];
    el.classList.toggle("on", on);
    el.classList.toggle("offline", !st.connected);
    el.querySelector(".ico").classList.toggle("spin", on && m.kind === "do" && cfg.do_icons[m.ch] === "fan");
    el.title = `${chName(m.kind, m.ch)}（${m.kind.toUpperCase()}${m.ch}）${!st.connected ? "未連線" : on ? (m.kind === "do" ? "運轉中" : "ON") : (m.kind === "do" ? "已停止" : "OFF")}`;
  });
}

function bindPins() {
  document.querySelectorAll("#mapStage .pin").forEach((el) => {
    const mi = +el.dataset.mi;
    el.querySelector(".rm").onclick = (ev) => { ev.stopPropagation(); editMarkers.splice(mi, 1); renderMap(); };
    if (!editing) {
      el.querySelector(".pin-body").onclick = () => {
        const m = cfg.markers[mi];
        if (m.kind !== "do") return;
        if (!st.connected) return alert("尚未連線模組");
        const on = !!st.do[m.ch];
        if (confirm(`要${on ? "關閉" : "開啟"}「${chName("do", m.ch)}」嗎？`)) toggleDo(m.ch);
      };
      return;
    }
    // 編輯：拖曳移動
    el.onpointerdown = (ev) => {
      if (ev.target.closest(".rm")) return;
      ev.preventDefault();
      const plane = el.closest(".map-plane");
      el.setPointerCapture(ev.pointerId);
      el.onpointermove = (e) => {
        const r = plane.getBoundingClientRect();
        const x = Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100));
        const y = Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100));
        editMarkers[mi].x = +x.toFixed(2); editMarkers[mi].y = +y.toFixed(2);
        el.style.left = x + "%"; el.style.top = y + "%";
      };
      el.onpointerup = () => { el.onpointermove = el.onpointerup = null; };
    };
  });
  if (editing) {
    const plane = $("mapStage").querySelector(".map-plane");
    plane.onclick = (ev) => {
      if (!pick || ev.target.closest(".pin")) return;
      const r = plane.getBoundingClientRect();
      editMarkers.push({ kind: pick.kind, ch: pick.ch, floor: plane.dataset.floor,
        x: +(((ev.clientX - r.left) / r.width) * 100).toFixed(2), y: +(((ev.clientY - r.top) / r.height) * 100).toFixed(2) });
      pick = null;
      renderMap();
    };
  }
}

function renderPalette() {
  const floor = mapFloor;
  const items = [];
  ["do", "di"].forEach((k) => cfg[k + "_names"].forEach((n, i) => {
    if (!cfg[k + "_enabled"][i]) return;
    const placed = editMarkers.some((m) => m.floor === floor && m.kind === k && m.ch === i);
    const sel = pick && pick.kind === k && pick.ch === i;
    items.push(`<button data-k="${k}" data-i="${i}" class="${placed ? "placed" : ""} ${sel ? "sel" : ""}" ${placed ? 'title="這層已放置"' : ""}>${iconSvg(cfg[k + "_icons"][i])}${esc(n)}</button>`);
  }));
  $("palette").innerHTML = items.join("");
  $("palette").querySelectorAll("button").forEach((b) => (b.onclick = () => {
    if (b.classList.contains("placed")) return;
    pick = { kind: b.dataset.k, ch: +b.dataset.i };
    renderPalette();
  }));
}

$("viewSeg").querySelectorAll("button").forEach((b) => (b.onclick = () => {
  if (editing) return;
  mapView = b.dataset.v; localStorage.setItem("mapView", mapView); renderMap();
}));
$("mapEdit").onclick = () => {
  editing = true; pick = null; editMarkers = JSON.parse(JSON.stringify(cfg.markers));
  mapView = "2d"; // 拖放只在平面模式做，座標才準
  renderMap();
};
$("mapCancel").onclick = () => { editing = false; pick = null; renderMap(); };
$("mapSave").onclick = async () => {
  try { cfg = await api("PUT", "/api/config", { markers: editMarkers }); editing = false; pick = null; renderStatic(); }
  catch (e) { alert(e.message); }
};

// ---- 樓層管理 ----
function renderFloorList() {
  $("floorList").innerHTML = cfg.floors.map((f, i) => `<div class="floor-row" data-id="${f.id}">
      <img src="/floors/${f.file}" alt="">
      <input value="${esc(f.name)}" maxlength="20" data-name>
      <button data-up ${i === 0 ? "disabled" : ""} title="上移">↑</button>
      <button data-down ${i === cfg.floors.length - 1 ? "disabled" : ""} title="下移">↓</button>
      <button data-del title="刪除">刪除</button></div>`).join("") || `<p class="hint">尚無平面圖</p>`;
  $("floorList").querySelectorAll(".floor-row").forEach((row) => {
    const id = row.dataset.id, idx = cfg.floors.findIndex((f) => f.id === id);
    const saveFloors = async (floors) => { cfg = await api("PUT", "/api/config", { floors }); renderStatic(); renderFloorList(); };
    row.querySelector("[data-name]").onchange = (e) => saveFloors(cfg.floors.map((f) => (f.id === id ? { ...f, name: e.target.value.trim() || f.name } : f)));
    row.querySelector("[data-up]").onclick = () => { const a = cfg.floors.slice(); [a[idx - 1], a[idx]] = [a[idx], a[idx - 1]]; saveFloors(a); };
    row.querySelector("[data-down]").onclick = () => { const a = cfg.floors.slice(); [a[idx + 1], a[idx]] = [a[idx], a[idx + 1]]; saveFloors(a); };
    row.querySelector("[data-del]").onclick = async () => {
      const f = cfg.floors[idx];
      const n = cfg.markers.filter((m) => m.floor === id).length;
      if (!confirm(`刪除「${f.name}」平面圖${n ? `與上面 ${n} 個標記` : ""}？`)) return;
      cfg = await api("DELETE", `/api/floors/${id}`); renderStatic(); renderFloorList();
    };
  });
}
$("floorMgr").onclick = () => { renderFloorList(); $("floorDlg").showModal(); };
$("floorClose").onclick = () => $("floorDlg").close();
$("fUpload").onclick = async () => {
  const file = $("fFile").files[0];
  if (!file) return alert("請選擇圖檔");
  const name = $("fName").value.trim() || file.name.replace(/\.[^.]+$/, "");
  $("fUpload").disabled = true;
  try {
    const r = await fetch(`${location.origin}/api/floors?name=${encodeURIComponent(name)}`, { method: "POST", body: file });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.detail || r.statusText);
    cfg = data; mapFloor = cfg.floors[cfg.floors.length - 1].id;
    $("fFile").value = ""; $("fName").value = "";
    renderStatic(); renderFloorList();
  } catch (e) { alert("上傳失敗：" + e.message); }
  finally { $("fUpload").disabled = false; }
};

if (cfg) renderMap();

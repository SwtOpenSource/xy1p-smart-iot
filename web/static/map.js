// 圖控：2.5D 大樓總覽（樓板疊層）→ 點樓層抽出 → 拖放 DI/DO 節點
// 牆面立體化：瀏覽器把平面圖的粗黑牆線抽成透明圖層，再疊幾層 translateZ 長出牆（純前端、不需 AI）
// 共用 app.js 的全域：cfg, st, $, esc, api, iconSvg, toggleDo, renderStatic
let mapFloor = localStorage.getItem("mapFloor") || "bldg";   // "bldg"＝大樓總覽，否則樓層 id
let mapView = localStorage.getItem("mapView") || "3d";        // 單層：2d / 3d
let mapRz = +(localStorage.getItem("mapRz") || -40);
let editing = false, editMarkers = null, pick = null;

const markersNow = () => (editing ? editMarkers : cfg.markers);
const chName = (k, i) => cfg[k + "_names"][i];

// ---- 牆面遮罩（快取）----
const wallCache = new Map();
function wallLayer(f) {
  const key = `${f.file}|${f.wall_r}`;
  if (!wallCache.has(key)) wallCache.set(key, buildWall(`/floors/${f.file}`, f.wall_r));
  return wallCache.get(key);
}
function buildWall(src, r) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const W = Math.min(img.naturalWidth, 700), H = Math.round(img.naturalHeight * W / img.naturalWidth);
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      const cx = cv.getContext("2d"); cx.drawImage(img, 0, 0, W, H);
      const d = cx.getImageData(0, 0, W, H), p = d.data;
      let m = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) {
        const R = p[i * 4], G = p[i * 4 + 1], B = p[i * 4 + 2];
        const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
        m[i] = mx < 130 && mx - mn < 40 ? 1 : 0;   // 深灰／黑、不帶彩度＝牆線
      }
      // 開運算：先侵蝕 r 再膨脹 r，細線稿（樹、家具、地坪紋）會被濾掉，只留粗牆
      const morph = (src, keep) => {
        const out = new Uint8Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          let v = keep;
          for (let dy = -r; dy <= r && v === keep; dy++) for (let dx = -r; dx <= r; dx++) {
            const yy = y + dy, xx = x + dx;
            const s = yy < 0 || yy >= H || xx < 0 || xx >= W ? 0 : src[yy * W + xx];
            if (s !== keep) { v = 1 - keep; break; }
          }
          out[y * W + x] = v;
        }
        return out;
      };
      if (r > 0) m = morph(morph(m, 1), 0);
      const mk = (rgb) => {
        const o = cx.createImageData(W, H);
        for (let i = 0; i < W * H; i++) if (m[i]) { o.data[i * 4] = rgb[0]; o.data[i * 4 + 1] = rgb[1]; o.data[i * 4 + 2] = rgb[2]; o.data[i * 4 + 3] = 255; }
        cx.putImageData(o, 0, 0); return cv.toDataURL("image/png");
      };
      let n = 0; for (let i = 0; i < W * H; i++) n += m[i];
      resolve(n ? { side: mk([138, 143, 150]), top: mk([92, 96, 102]) } : null);
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
async function addWalls(slabEl, f, layers, step) {
  if (!f.walls) return;
  const w = await wallLayer(f);
  if (!w || !slabEl.isConnected) return;
  let html = "";
  for (let i = 1; i <= layers; i++)
    html += `<img class="wall" src="${i === layers ? w.top : w.side}" style="transform:translateZ(${i * step}px)" alt="">`;
  slabEl.querySelector(".walls").innerHTML = html;
}

// ---- 繪製 ----
function slabHtml(f, inner = "") {
  return `<img class="base" src="/floors/${f.file}" alt="${esc(f.name)}"><div class="walls"></div>
    <div class="side s"></div><div class="side e"></div>${inner}`;
}
function pinHtml(m, mi) {
  return `<div class="pin ${m.kind}" data-mi="${mi}" style="left:${m.x}%;top:${m.y}%">
    <div class="pin-body"><div class="dotc">${iconSvg(cfg[m.kind + "_icons"][m.ch])}</div><div class="plabel">${esc(chName(m.kind, m.ch))}</div><div class="stem"></div>
    <button class="rm" title="移除">✕</button></div></div>`;
}
const pinsOf = (fid) => markersNow().map((m, mi) => (m.floor === fid ? pinHtml(m, mi) : "")).join("");

function renderMap() {
  const floors = cfg.floors;
  const has = floors.length > 0;
  $("mapEmpty").hidden = has; $("mapStage").hidden = !has;
  ["viewSeg", "mapEdit", "floorTabs", "wallChk", "rotBtns"].forEach((id) => ($(id).hidden = !has));
  if (!has) return;
  if (mapFloor !== "bldg" && !floors.some((f) => f.id === mapFloor)) mapFloor = "bldg";
  if (editing && mapFloor === "bldg") mapFloor = floors[0].id;
  const single = mapFloor !== "bldg";
  const view = editing ? "2d" : mapView;
  const cur = floors.find((f) => f.id === mapFloor);

  $("floorTabs").innerHTML = (editing ? "" : `<button data-f="bldg" class="${!single ? "sel" : ""}">🏢 大樓</button>`)
    + floors.map((f) => `<button data-f="${f.id}" class="${f.id === mapFloor ? "sel" : ""}">${esc(f.name)}</button>`).join("");
  $("floorTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => goFloor(b.dataset.f)));
  $("viewSeg").hidden = !single || editing;
  $("viewSeg").querySelectorAll("button").forEach((b) => b.classList.toggle("sel", b.dataset.v === mapView));
  $("rotBtns").hidden = editing || (single && view === "2d");
  $("wallChk").hidden = editing || (single && view === "2d");
  $("wallOn").checked = single ? cur.walls : floors.every((f) => f.walls);
  $("mapSec").classList.toggle("editing", editing);
  $("mapEditBar").hidden = !editing;
  $("mapEdit").hidden = editing;

  const stage = $("mapStage");
  stage.style.setProperty("--rz", mapRz + "deg");
  stage.classList.toggle("flat", single && view === "2d");
  if (!single) {
    // 大樓總覽：第一個樓層在最上面；外面罩一層玻璃外殼
    // 依畫面寬度縮放（手機上整棟縮小，左側留標籤空間）
    const W = stage.clientWidth || 800, S = Math.round(Math.min(440, W * (W < 600 ? 0.42 : 0.5)));
    const n = floors.length, gap = Math.round(S * (n > 4 ? 0.25 : 0.32)), H = (n - 1) * gap + Math.round(S * 0.16);
    const anchors = (fid) => markersNow().map((m, mi) => (m.floor === fid ? `<i class="pa" data-mi="${mi}" style="left:${m.x}%;top:${m.y}%"></i>` : "")).join("");
    stage.innerHTML = `<div class="iso-wrap"><div class="iso bldg"><div class="shadow"></div>${floors.map((f, i) =>
      `<div class="slab" data-f="${f.id}" style="--z:${(n - 1 - i) * gap}px;--t:8px">${slabHtml(f, anchors(f.id))}</div>`).join("")}
      <div class="shell" style="--z:${(n - 1) * gap + 60}px;--h:${H}px"><div class="gf n"></div><div class="gf w"></div><div class="gf s"></div><div class="gf e"></div></div>
      </div></div><div class="ov"></div>`;
    const bl = stage.querySelector(".bldg");
    bl.querySelectorAll(".slab").forEach((el) => {
      el.onclick = () => goFloor(el.dataset.f);
      el.onmouseenter = () => bl.classList.add("dimmed");
      el.onmouseleave = () => bl.classList.remove("dimmed");
      el.addEventListener("transitionend", placeOverlay);
      el.querySelector("img.base").addEventListener("load", placeOverlay);
      addWalls(el, floors.find((f) => f.id === el.dataset.f), 6, 2.5 * S / 440);
    });
    bl.addEventListener("transitionend", placeOverlay);
    // 依堆疊高度把整棟往下挪，避免頂樓被切掉
    bl.style.width = bl.style.height = S + "px";
    bl.style.marginTop = `${(n - 1) * gap * 0.5}px`;
    stage.querySelector(".iso-wrap").style.minHeight = `${S * 0.7 + (n - 1) * gap * 0.62}px`;
    requestAnimationFrame(placeOverlay);
  } else if (view === "3d") {
    stage.innerHTML = `<div class="iso-wrap"><div class="iso floor-iso pop"><div class="slab" style="--t:14px">${slabHtml(cur, pinsOf(cur.id))}</div></div></div>`;
    addWalls(stage.querySelector(".slab"), cur, 14, 2.5);
    const fitF = () => fitFloor(stage);
    stage.querySelector("img.base").addEventListener("load", fitF);
    requestAnimationFrame(fitF);
  } else {
    stage.innerHTML = `<div class="floor-flat pop" data-floor="${cur.id}"><img class="base" src="/floors/${cur.file}" alt="">${pinsOf(cur.id)}</div>`;
  }
  bindPins();
  if (editing) renderPalette();
  renderMapState();
}
// 依玻璃外殼實際投影範圍，把整棟放進畫框（不會被切頂、底下也不留大片空白）
function fitBldg(stage) {
  const bl = stage.querySelector(".bldg"), sh = bl && bl.querySelector(".shell");
  if (!sh) return;
  const wrap = stage.querySelector(".iso-wrap");
  wrap.style.placeItems = "start center"; wrap.style.paddingTop = wrap.style.paddingBottom = "0px";
  const top = () => sh.getBoundingClientRect().top - stage.getBoundingClientRect().top;
  for (let k = 0; k < 2; k++) {
    const d = 40 - top();
    if (Math.abs(d) > 1) bl.style.marginTop = (parseFloat(bl.style.marginTop) || 0) + d + "px";
  }
  const r = sh.getBoundingClientRect(), sr = stage.getBoundingClientRect();
  wrap.style.minHeight = Math.ceil(r.bottom - sr.top + 50) + "px";
}

function fitFloor(stage) {
  const sl = stage.querySelector(".floor-iso .slab");
  if (!sl) return;
  const wrap = stage.querySelector(".iso-wrap"), iso = stage.querySelector(".floor-iso");
  wrap.style.placeItems = "start center"; wrap.style.paddingTop = wrap.style.paddingBottom = "0px";
  iso.style.marginTop = "0px";
  const sr = stage.getBoundingClientRect(), r = sl.getBoundingClientRect();
  const pad = stage.clientWidth < 600 ? 50 : 80;     // 上方留給立著的節點
  iso.style.marginTop = pad - (r.top - sr.top) + "px";
  wrap.style.minHeight = Math.ceil(r.height + pad) + "px";
}

// 大樓總覽的節點畫在最上層（2D 疊加），位置取自各樓板裡的錨點投影，下層節點不會被上層樓板擋住
function placeOverlay() {
  const stage = $("mapStage"), ov = stage.querySelector(".ov");
  if (!ov) return;
  fitBldg(stage);
  const sr = stage.getBoundingClientRect();
  const fname = (fid) => cfg.floors.find((f) => f.id === fid)?.name || "";
  ov.innerHTML = [...stage.querySelectorAll(".pa")].map((a) => {
    const r = a.getBoundingClientRect(), mi = +a.dataset.mi, m = markersNow()[mi];
    return `<div class="pin ${m.kind} opin" data-mi="${mi}" data-f="${m.floor}" style="left:${r.left - sr.left}px;top:${r.top - sr.top}px">
      <div class="pin-body"><div class="dotc">${iconSvg(cfg[m.kind + "_icons"][m.ch])}</div><div class="plabel">${esc(fname(m.floor))}・${esc(chName(m.kind, m.ch))}</div><div class="stem"></div></div></div>`;
  }).join("");
  // 樓層標籤：統一排在整棟最左側同一直線上，高度對齊各樓板中心
  const slabs = [...stage.querySelectorAll(".bldg .slab")].map((el) => ({ el, r: el.querySelector("img.base").getBoundingClientRect() }));
  const minX = Math.min(...slabs.map((o) => o.r.left)) - sr.left;
  ov.innerHTML += slabs.map(({ el, r }) => `<button class="otag" data-f="${el.dataset.f}" style="left:${Math.max(minX - 8, 40)}px;top:${r.top + r.height / 2 - sr.top}px">${esc(fname(el.dataset.f))}</button>`).join("");
  ov.querySelectorAll(".opin,.otag").forEach((el) => (el.onclick = () => goFloor(el.dataset.f)));
  ov.querySelectorAll(".otag").forEach((el) => {
    const sl = stage.querySelector(`.bldg .slab[data-f="${el.dataset.f}"]`);
    el.onmouseenter = () => { sl.classList.add("hov"); sl.parentElement.classList.add("dimmed"); };
    el.onmouseleave = () => { sl.classList.remove("hov"); sl.parentElement.classList.remove("dimmed"); };
  });
  renderMapState();
}
let lastW = 0;
window.addEventListener("resize", () => {
  const w = $("mapStage").clientWidth;
  if (mapFloor === "bldg" && !editing && Math.abs(w - lastW) > 40) { lastW = w; renderMap(); }
  else requestAnimationFrame(placeOverlay);
});

// ---- 節點卡片：顯示狀態，沒設定好就告訴使用者下一步 ----
let nodeCur = null;
function openNode(m) { nodeCur = m; renderNode(); $("nodeDlg").showModal(); }
function renderNode() {
  const m = nodeCur; if (!m) return;
  const k = m.kind, i = m.ch, name = chName(k, i);
  const named = !new RegExp(`^${k.toUpperCase()}${i}$`).test(name);
  const conn = !!st.connected, on = !!(k === "do" ? st.do : st.di)[i];
  const step = (ok, txt, btn) => `<li class="${ok ? "ok" : "todo"}"><span>${ok ? "✓" : "!"}</span>${txt}${!ok && btn ? btn : ""}</li>`;
  let act = "";
  if (!conn) act = `<p class="hint">設定完成並連線測通後，這裡就能${k === "do" ? "直接開關設備" : "看到即時狀態"}。</p>`;
  else if (k === "do") act = `<div class="node-act"><button class="primary" data-set="1" ${on ? "disabled" : ""}>開啟</button><button data-set="0" ${on ? "" : "disabled"}>關閉</button></div>`;
  else act = `<p class="hint">DI 是感測輸入（例如門磁、煙感），只能顯示狀態，不能從這裡開關。</p>`;
  $("nodeBody").innerHTML = `
    <div class="node-head ${k} ${conn && on ? "on" : ""}"><div class="dotc">${iconSvg(cfg[k + "_icons"][i])}</div>
      <div><b>${esc(name)}</b><small>${k.toUpperCase()}${i}・${cfg.floors.find((f) => f.id === m.floor)?.name || ""}</small></div>
      <span class="node-st">${!conn ? "未連線" : on ? (k === "do" ? "運轉中" : "ON") : (k === "do" ? "已停止" : "OFF")}</span></div>
    <ol class="node-steps">
      ${step(named, "節點已命名、選好圖示", `<button class="small" id="nodeSet">設定節點</button>`)}
      ${step(conn, conn ? `模組已連線 ${esc(st.ip || "")}` : "模組尚未連線測通", `<button class="small" id="nodeConn">連線設定</button>`)}
    </ol>${act}`;
  $("nodeSet")?.addEventListener("click", () => { $("nodeDlg").close(); editChannel(k, i, true); });
  $("nodeConn")?.addEventListener("click", () => { $("nodeDlg").close(); $("connPanel").hidden = false; $("connPanel").scrollIntoView({ behavior: "smooth" }); $("ip").focus(); });
  $("nodeBody").querySelectorAll("[data-set]").forEach((b) => (b.onclick = () => toggleDo(i)));
}
$("nodeClose").onclick = () => $("nodeDlg").close();

function goFloor(f) { mapFloor = f; localStorage.setItem("mapFloor", f); renderMap(); }

function renderMapState() {
  if ($("nodeDlg").open) renderNode();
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
  const bldg = mapFloor === "bldg";
  document.querySelectorAll("#mapStage .pin").forEach((el) => {
    const mi = +el.dataset.mi;
    el.querySelector(".rm").onclick = (ev) => { ev.stopPropagation(); editMarkers.splice(mi, 1); renderMap(); };
    if (!editing) {
      el.querySelector(".pin-body").onclick = (ev) => {
        if (bldg) return;           // 總覽點節點＝點樓層（交給 slab）
        ev.stopPropagation();
        openNode(cfg.markers[mi]);
      };
      return;
    }
    el.onpointerdown = (ev) => {
      if (ev.target.closest(".rm")) return;
      ev.preventDefault();
      const plane = el.closest(".floor-flat");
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
    const plane = $("mapStage").querySelector(".floor-flat");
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
  const items = [];
  ["do", "di"].forEach((k) => cfg[k + "_names"].forEach((n, i) => {
    if (!cfg[k + "_enabled"][i]) return;
    const placed = editMarkers.some((m) => m.floor === mapFloor && m.kind === k && m.ch === i);
    const sel = pick && pick.kind === k && pick.ch === i;
    items.push(`<button data-k="${k}" data-i="${i}" class="${placed ? "placed" : ""} ${sel ? "sel" : ""}" ${placed ? 'title="這層已放置"' : ""}>${iconSvg(cfg[k + "_icons"][i])}${esc(n)}</button>`);
  }));
  $("palette").innerHTML = items.join("");
  $("palette").querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      if (b.classList.contains("placed")) return;
      pick = { kind: b.dataset.k, ch: +b.dataset.i };
      renderPalette();
    };
    // 直接拖到樓層畫布上放置（滑鼠、觸控都可）
    b.onpointerdown = (ev) => {
      if (b.classList.contains("placed")) return;
      const item = { kind: b.dataset.k, ch: +b.dataset.i };
      const sx = ev.clientX, sy = ev.clientY;
      let ghost = null;
      const move = (e) => {
        if (!ghost && Math.hypot(e.clientX - sx, e.clientY - sy) < 6) return;   // 小於 6px 當成點擊
        if (!ghost) {
          ghost = document.createElement("div");
          ghost.className = `pin ${item.kind} drag-ghost`;
          ghost.innerHTML = `<div class="pin-body"><div class="dotc">${iconSvg(cfg[item.kind + "_icons"][item.ch])}</div><div class="plabel">${esc(chName(item.kind, item.ch))}</div></div>`;
          document.body.appendChild(ghost);
        }
        ghost.style.left = e.clientX + "px"; ghost.style.top = e.clientY + "px";
        const plane = $("mapStage").querySelector(".floor-flat");
        const r = plane.getBoundingClientRect();
        plane.classList.toggle("drop-ok", e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
      };
      const up = (e) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (!ghost) return;            // 沒拖動，交給 onclick
        ghost.remove();
        const plane = $("mapStage").querySelector(".floor-flat");
        plane.classList.remove("drop-ok");
        const r = plane.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        editMarkers.push({ ...item, floor: plane.dataset.floor,
          x: +(((e.clientX - r.left) / r.width) * 100).toFixed(2), y: +(((e.clientY - r.top) / r.height) * 100).toFixed(2) });
        pick = null;
        b.addEventListener("click", (c) => c.stopImmediatePropagation(), { once: true, capture: true });
        renderMap();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
  });
}

$("viewSeg").querySelectorAll("button").forEach((b) => (b.onclick = () => { mapView = b.dataset.v; localStorage.setItem("mapView", mapView); renderMap(); }));
$("rotBtns").querySelectorAll("button").forEach((b) => (b.onclick = () => {
  mapRz += +b.dataset.r; localStorage.setItem("mapRz", mapRz);
  $("mapStage").style.setProperty("--rz", mapRz + "deg");
  setTimeout(() => { placeOverlay(); fitFloor($("mapStage")); }, 650);
}));
$("wallOn").onchange = async () => {
  const on = $("wallOn").checked, single = mapFloor !== "bldg";
  const floors = cfg.floors.map((f) => (!single || f.id === mapFloor ? { ...f, walls: on } : f));
  try { cfg = await api("PUT", "/api/config", { floors }); renderStatic(); } catch (e) { alert(e.message); }
};
$("mapEdit").onclick = () => { editing = true; pick = null; editMarkers = JSON.parse(JSON.stringify(cfg.markers)); renderMap(); };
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
      <label class="wr" title="牆線最小粗細（px）">牆線粗細 <input type="range" min="0" max="6" value="${f.wall_r}" data-wr><b>${f.wall_r}</b></label>
      <button data-up ${i === 0 ? "disabled" : ""} title="上移">↑</button>
      <button data-down ${i === cfg.floors.length - 1 ? "disabled" : ""} title="下移">↓</button>
      <button data-del title="刪除">刪除</button></div>`).join("") || `<p class="hint">尚無平面圖</p>`;
  $("floorList").querySelectorAll(".floor-row").forEach((row) => {
    const id = row.dataset.id, idx = cfg.floors.findIndex((f) => f.id === id);
    const saveFloors = async (floors) => { cfg = await api("PUT", "/api/config", { floors }); renderStatic(); renderFloorList(); };
    row.querySelector("[data-name]").onchange = (e) => saveFloors(cfg.floors.map((f) => (f.id === id ? { ...f, name: e.target.value.trim() || f.name } : f)));
    const wr = row.querySelector("[data-wr]");
    wr.oninput = () => (row.querySelector(".wr b").textContent = wr.value);
    wr.onchange = () => saveFloors(cfg.floors.map((f) => (f.id === id ? { ...f, wall_r: +wr.value } : f)));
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
    cfg = data;
    $("fFile").value = ""; $("fName").value = "";
    renderStatic(); renderFloorList();
  } catch (e) { alert("上傳失敗：" + e.message); }
  finally { $("fUpload").disabled = false; }
};

if (cfg) renderMap();

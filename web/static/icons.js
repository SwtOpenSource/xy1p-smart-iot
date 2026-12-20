// 預設設備圖示（24x24 線條圖）；key 需與後端 ICONS 一致
const ICONS = {
  fan:    { label: "排風扇", d: "M12 12c0-3 1-6 4-6s3 4 0 5zM12 12c3 0 6 1 6 4s-4 3-5 0zM12 12c0 3-1 6-4 6s-3-4 0-5zM12 12c-3 0-6-1-6-4s4-3 5 0z" },
  light:  { label: "照明", d: "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" },
  ac:     { label: "空調", d: "M12 2v20M4.9 6l14.2 12M19.1 6 4.9 18M9 3l3 3 3-3M9 21l3-3 3 3" },
  pump:   { label: "泵浦", d: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM3 12h4M17 12h4M3 9v6M21 9v6M12 10v4" },
  plug:   { label: "插座／電器", d: "M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" },
  power:  { label: "電源", d: "M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0" },
  valve:  { label: "閥門", d: "M12 3v6M8 3h8M3 9l9 6 9-6v10l-9-4-9 4z" },
  gate:   { label: "鐵捲門", d: "M3 21V8l9-5 9 5v13M7 21v-9h10v9M7 15h10M7 18h10" },
  door:   { label: "門", d: "M4 22h16M6 22V3h12v19M14 12h.01" },
  alarm:  { label: "警報", d: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" },
  smoke:  { label: "煙霧／火警", d: "M12 22c4 0 7-3 7-7 0-4-3-6-4-9-1 2-2 3-3 3 0-2-1-4-3-6 0 4-4 6-4 12 0 4 3 7 7 7z" },
  water:  { label: "漏水", d: "M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z" },
  motion: { label: "人體感應", d: "M14 4a1 1 0 1 0 2 0 1 1 0 0 0-2 0M7 21l3-6 3 2v5M10 15l1-6 4 3 3-1M8 10l3-1" },
  temp:   { label: "溫度", d: "M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z" },
  camera: { label: "攝影機", d: "M23 7l-7 5 7 5zM1 5h15v14H1z" },
  sensor: { label: "一般感測", d: "M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" },
};
const iconSvg = (key, cls = "") =>
  `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${(ICONS[key] || ICONS.sensor).d}"/></svg>`;

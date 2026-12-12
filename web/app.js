/* MemoPet — 零依赖高科神经状态控制台（全部数据来自后端真实状态与实时采样） */
"use strict";

const $ = (id) => document.getElementById(id);
let activeId = null;
let activePet = null;
let systemInfo = null;
let busy = false;

const GAUGE_C = 2 * Math.PI * 35; // 219.911

const ICON_SUN = `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="10" r="3.5"/><line x1="10" y1="2.2" x2="10" y2="4.2"/><line x1="10" y1="15.8" x2="10" y2="17.8"/><line x1="2.2" y1="10" x2="4.2" y2="10"/><line x1="15.8" y1="10" x2="17.8" y2="10"/><line x1="4.5" y1="4.5" x2="5.9" y2="5.9"/><line x1="14.1" y1="14.1" x2="15.5" y2="15.5"/><line x1="15.5" y1="4.5" x2="14.1" y2="5.9"/><line x1="5.9" y1="14.1" x2="4.5" y2="15.5"/></svg>`;
const ICON_MOON = `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15.8 12.6A6.4 6.4 0 0 1 7.4 4.2a6.6 6.6 0 1 0 8.4 8.4z"/></svg>`;

function setStatus(ok, text) {
  $("status").className = ok ? "dot-on" : "dot-off";
  $("status-text").textContent = ok ? "READY" : "LOADING";
  if (text) $("status-wrap").title = text;
}

async function readError(res, fallback) {
  let detail = fallback || res.statusText;
  try { detail = (await res.json()).detail || detail; } catch {}
  return typeof detail === "string" ? detail : JSON.stringify(detail);
}

async function api(path, opts) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!res.ok) throw new Error(await readError(res, res.statusText));
  return res.json();
}

function fmtTime(t) {
  const d = new Date(t * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDur(sec) {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/* ---------- 顶部真实系统遥测 ---------- */
function renderSystem(sys) {
  if (!sys) return;
  systemInfo = sys;
  $("sys-base").textContent = sys.base || "unknown";
  $("sys-device").textContent = String(sys.device || "cpu").toUpperCase();
  $("sys-lru").textContent = `${sys.loaded_count} / ${sys.max_loaded}`;
  $("sys-den").textContent = `${sys.pet_count} / ${sys.max_pets}`;
  $("sys-shape").textContent = `${sys.layers}L × ${sys.heads}H × ${sys.head_dim}² · ${sys.state_mb} MB`;
  $("slot-count").textContent = `${sys.pet_count} / ${sys.max_pets}`;
}

/* ---------- 左侧单元列表 ---------- */
async function loadSlots() {
  const data = await api("/api/pets");
  const pets = data.pets || [];
  if (data.system) renderSystem(data.system);
  else $("slot-count").textContent = `${pets.length} / 30`;

  const list = $("slot-list");
  list.innerHTML = "";
  for (const p of pets) {
    const item = document.createElement("div");
    item.className = "slot" + (p.pet_id === activeId ? " active" : "");

    const top = document.createElement("div");
    top.className = "slot-top";
    const name = document.createElement("div");
    name.className = "slot-name";
    name.textContent = p.name;
    name.title = p.name;
    const resTag = document.createElement("span");
    const isGpu = Boolean(p.resident);
    resTag.className = "res-tag " + (isGpu ? "gpu" : "cpu");
    resTag.textContent = isGpu ? String(p.device || "GPU").toUpperCase() : "CPU";
    top.append(name, resTag);

    const meta = document.createElement("div");
    meta.className = "slot-meta";
    meta.innerHTML = "";
    const left = document.createElement("span");
    left.textContent = `AGE ${p.age_days}D · ${p.interactions} OPS`;
    const right = document.createElement("span");
    right.textContent = `饱${Math.round(p.hunger * 100)} · 心${Math.round(p.mood * 100)}`;
    meta.append(left, right);

    const bars = document.createElement("div");
    bars.className = "slot-bars";
    const hTrack = document.createElement("div");
    hTrack.className = "mini-track";
    const hFill = document.createElement("div");
    hFill.className = "mini-fill" + (p.hunger < 0.35 ? " warn" : " ok");
    hFill.style.width = `${Math.round(p.hunger * 100)}%`;
    hTrack.appendChild(hFill);

    const mTrack = document.createElement("div");
    mTrack.className = "mini-track";
    const mFill = document.createElement("div");
    mFill.className = "mini-fill" + (p.mood < 0.35 ? " warn" : "");
    mFill.style.width = `${Math.round(p.mood * 100)}%`;
    mTrack.appendChild(mFill);
    bars.append(hTrack, mTrack);

    item.append(top, meta, bars);
    item.onclick = () => selectPet(p.pet_id);
    list.appendChild(item);
  }
  if (!pets.length) {
    const tip = document.createElement("div");
    tip.className = "tip";
    tip.textContent = "还没有宠物，在下方输入名字领养一只吧";
    list.appendChild(tip);
  }
  return pets;
}

/* ---------- 卡通元气小橘猫（粗墨线赛璐璐卡通风，全新原创造型） ---------- */
function resolveCatState(p, talking = false) {
  if (!p) return "offline";
  if (talking) return "talking";
  if (p.mood > 0.7) return "happy";
  if (p.mood < 0.35) return "sad";
  if (p.hunger < 0.35) return "hungry";
  return "normal";
}

function cartoonCatSvg(state = "normal") {
  const INK = "#182235";

  if (state === "offline") {
    return `<svg viewBox="0 0 220 206" width="206" height="192" aria-hidden="true">
      <g class="toon-body" fill="none" stroke="currentColor" stroke-width="2.2" stroke-dasharray="5 4" opacity="0.45">
        <path d="M148 152 C180 148 194 120 182 96" stroke-linecap="round"/>
        <path d="M70 124 C60 156 76 178 110 178 C144 178 160 156 150 124 C138 108 82 108 70 124 Z"/>
        <path d="M58 68 L48 24 L84 44 Q110 36 136 44 L172 24 L162 68 C174 88 166 116 110 118 C54 116 46 88 58 68 Z"/>
        <circle cx="86" cy="84" r="7"/>
        <circle cx="134" cy="84" r="7"/>
      </g>
    </svg>`;
  }

  const sadEars = state === "sad";
  const ears = sadEars
    ? `<g stroke="${INK}" stroke-width="3.2" stroke-linejoin="round">
         <path d="M62 66 Q30 48 36 30 Q56 28 84 48 Z" fill="#ffb85c"/>
         <path d="M61 60 Q43 49 46 39 Q58 38 74 50 Z" fill="#ff9e9d" stroke="none"/>
         <path d="M158 66 Q190 48 184 30 Q164 28 136 48 Z" fill="#ffb85c"/>
         <path d="M159 60 Q177 49 174 39 Q162 38 146 50 Z" fill="#ff9e9d" stroke="none"/>
       </g>`
    : `<g stroke="${INK}" stroke-width="3.2" stroke-linejoin="round">
         <path d="M58 68 Q44 26 56 18 Q74 20 90 46 Z" fill="#ffb85c"/>
         <path d="M62 60 Q54 34 60 28 Q71 30 82 48 Z" fill="#ff9e9d" stroke="none"/>
         <path d="M162 68 Q176 26 164 18 Q146 20 130 46 Z" fill="#ffb85c"/>
         <path d="M158 60 Q166 34 160 28 Q149 30 138 48 Z" fill="#ff9e9d" stroke="none"/>
       </g>`;

  const toonEye = (cx, big = false) => {
    const rx = big ? 12 : 10.5;
    const ry = big ? 13.5 : 12;
    return `
      <ellipse cx="${cx}" cy="86" rx="${rx}" ry="${ry}" fill="${INK}"/>
      <ellipse cx="${cx}" cy="${86 + ry * 0.34}" rx="${rx * 0.68}" ry="${ry * 0.42}" fill="#35c49f"/>
      <ellipse cx="${cx}" cy="${86 + ry * 0.48}" rx="${rx * 0.45}" ry="${ry * 0.22}" fill="#9ef7dd"/>
      <circle cx="${cx - 3.8}" cy="${86 - ry * 0.32}" r="${big ? 4.4 : 3.8}" fill="#ffffff"/>
      <circle cx="${cx + 4}" cy="${86 + ry * 0.22}" r="2" fill="#ffffff"/>`;
  };

  let eyes = "";
  if (state === "happy") {
    eyes = `
      <path d="M72 88 Q86 73 100 88" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>
      <path d="M120 88 Q134 73 148 88" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>`;
  } else if (state === "sad") {
    eyes = `
      <g class="toon-blink">${toonEye(86, false)}${toonEye(134, false)}</g>
      <path d="M74 71 Q86 67 96 73" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>
      <path d="M146 71 Q134 67 124 73" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>
      <path d="M145 96 Q151 105 145 111 Q139 105 145 96 Z" fill="#5ce1ff" stroke="${INK}" stroke-width="2"/>`;
  } else if (state === "hungry") {
    eyes = `
      <g class="toon-blink">${toonEye(86, true)}${toonEye(134, true)}</g>
      <path d="M75 69 Q86 65 97 70" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M145 69 Q134 65 123 70" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`;
  } else {
    eyes = `<g class="toon-blink">${toonEye(86, false)}${toonEye(134, false)}</g>`;
  }

  let mouth = "";
  if (state === "happy") {
    mouth = `
      <path d="M100 102 Q110 116 120 102 Z" fill="#ff7383" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>
      <path d="M97 101 Q103.5 107 110 101 Q116.5 107 123 101" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`;
  } else if (state === "talking") {
    mouth = `
      <g class="toon-talk">
        <ellipse cx="110" cy="107" rx="7" ry="6.2" fill="#ff7383" stroke="${INK}" stroke-width="2.8"/>
        <ellipse cx="110" cy="110" rx="4.2" ry="2.2" fill="#ffb0b8"/>
      </g>`;
  } else if (state === "sad") {
    mouth = `<path d="M102 109 Q110 102 118 109" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`;
  } else if (state === "hungry") {
    mouth = `<path d="M101 106 Q105.5 102 110 106 Q114.5 110 119 106" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`;
  } else {
    mouth = `<path d="M99 103 Q104.5 110 110 103 Q115.5 110 121 103" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`;
  }

  // 开心/说话时举起一只小爪子打招呼，常态乖乖放好
  const paws = (state === "happy" || state === "talking")
    ? `<g stroke="${INK}" stroke-width="3" stroke-linejoin="round">
         <ellipse cx="90" cy="173" rx="13" ry="9" fill="#fff4e0"/>
         <path d="M134 138 Q154 128 158 144 Q160 156 144 156 Q133 156 132 146 Z" fill="#fff4e0"/>
         <ellipse cx="148" cy="145" rx="4" ry="3.2" fill="#ff9e9d" stroke="none"/>
         <circle cx="143" cy="139" r="2" fill="#ff9e9d" stroke="none"/>
         <circle cx="149" cy="138" r="2" fill="#ff9e9d" stroke="none"/>
         <circle cx="154" cy="141" r="2" fill="#ff9e9d" stroke="none"/>
       </g>`
    : `<g stroke="${INK}" stroke-width="3" stroke-linejoin="round">
         <ellipse cx="92" cy="173" rx="13" ry="8.8" fill="#fff4e0"/>
         <ellipse cx="128" cy="173" rx="13" ry="8.8" fill="#fff4e0"/>
         <line x1="89" y1="175" x2="89" y2="181" stroke-linecap="round" stroke-width="2.2"/>
         <line x1="95" y1="175" x2="95" y2="181" stroke-linecap="round" stroke-width="2.2"/>
         <line x1="125" y1="175" x2="125" y2="181" stroke-linecap="round" stroke-width="2.2"/>
         <line x1="131" y1="175" x2="131" y2="181" stroke-linecap="round" stroke-width="2.2"/>
       </g>`;

  // 卡通情绪特效（星星/音符/声波/小鱼气泡）
  let fx = "";
  if (state === "happy") {
    fx = `<g class="toon-fx">
            <path d="M32 54 l3.2 8 l8 3.2 l-8 3.2 l-3.2 8 l-3.2-8 l-8-3.2 l8-3.2 z" fill="#ffd95a" stroke="${INK}" stroke-width="2"/>
            <path d="M184 42 l2.2 5.5 l5.5 2.2 l-5.5 2.2 l-2.2 5.5 l-2.2-5.5 l-5.5-2.2 l5.5-2.2 z" fill="#38e8ff" stroke="${INK}" stroke-width="1.8"/>
          </g>`;
  } else if (state === "talking") {
    fx = `<g class="toon-fx" fill="none" stroke="#38e8ff" stroke-width="2.8" stroke-linecap="round">
            <path d="M178 72 q8 8 0 16"/>
            <path d="M187 65 q12 15 0 30"/>
          </g>`;
  } else if (state === "hungry") {
    fx = `<g class="toon-fx">
            <circle cx="172" cy="58" r="3.5" fill="#fff4e0" stroke="${INK}" stroke-width="2"/>
            <ellipse cx="186" cy="40" rx="19" ry="13" fill="#fff4e0" stroke="${INK}" stroke-width="2.4"/>
            <path d="M177 40 c4-4.5 10-4.5 14 0 c-4 4.5-10 4.5-14 0 z M191 40 l5-4 v8 z" fill="#ff8f40" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>
          </g>`;
  } else if (state === "sad") {
    fx = `<g class="toon-fx" stroke="#5ce1ff" stroke-width="2.6" stroke-linecap="round">
            <line x1="34" y1="36" x2="34" y2="52"/>
            <line x1="42" y1="32" x2="42" y2="50"/>
            <line x1="50" y1="38" x2="50" y2="54"/>
          </g>`;
  }

  return `<svg class="toon-${state}" viewBox="0 0 220 206" width="206" height="192" aria-hidden="true">
    ${fx}
    <g class="toon-body">
      <!-- 卡通大条纹尾巴 -->
      <g class="toon-tail">
        <path d="M144 156 C178 158 198 134 189 106 C184 91 170 90 168 101"
              fill="none" stroke="${INK}" stroke-width="21" stroke-linecap="round"/>
        <path d="M144 156 C178 158 198 134 189 106 C184 91 170 90 168 101"
              fill="none" stroke="#ffb85c" stroke-width="14.5" stroke-linecap="round"/>
        <!-- 尾巴橘色虎斑 -->
        <path d="M178 140 l7 6 M186 121 l8 2 M182 103 l8 -3"
              stroke="#e67e2d" stroke-width="4.2" stroke-linecap="round"/>
        <!-- 奶白尾尖 -->
        <path d="M178 95 C172 92 168 96 168 101"
              fill="none" stroke="#fff4e0" stroke-width="13.5" stroke-linecap="round"/>
      </g>

      <!-- 圆滚滚卡通身体 -->
      <path d="M68 124 C56 156 72 178 110 178 C148 178 164 156 152 124 C142 108 78 108 68 124 Z"
            fill="#ffb85c" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
      <!-- 赛璐璐腹部阴影 -->
      <path d="M74 164 Q110 178 146 164 Q138 176 110 176 Q82 176 74 164 Z" fill="#e89438"/>
      <!-- 奶白肚皮 -->
      <ellipse cx="110" cy="148" rx="26" ry="22" fill="#fff4e0"/>

      <!-- 红色卡通小围巾 + 金色铃铛 -->
      <path d="M76 118 Q110 132 144 118 L147 129 Q110 144 73 129 Z"
            fill="#ff5e6c" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
      <path d="M84 128 L76 146 L94 142 L98 131 Z"
            fill="#ff5e6c" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>
      <circle cx="110" cy="136" r="8.5" fill="#ffd95a" stroke="${INK}" stroke-width="2.8"/>
      <circle cx="107.5" cy="133.5" r="2.2" fill="#fff8d6"/>
      <line x1="104" y1="138" x2="116" y2="138" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>

      <!-- 爪子 -->
      ${paws}

      <!-- 卡通大耳朵 -->
      ${ears}

      <!-- 元气大圆脸（带两边炸毛小撮） -->
      <path d="M56 80 C52 54 76 40 110 40 C144 40 168 54 164 80 L172 86 L163 93 C160 113 139 124 110 124 C81 124 60 113 57 93 L48 86 Z"
            fill="#ffb85c" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>

      <!-- 赛璐璐脸颊高光 + 奶白小嘴套 -->
      <ellipse cx="110" cy="105" rx="28" ry="16" fill="#fff4e0"/>
      <!-- 额头橘猫三道虎斑 -->
      <path d="M110 42 L110 56" stroke="#e67e2d" stroke-width="5.2" stroke-linecap="round"/>
      <path d="M97 44 L99 54" stroke="#e67e2d" stroke-width="4.4" stroke-linecap="round"/>
      <path d="M123 44 L121 54" stroke="#e67e2d" stroke-width="4.4" stroke-linecap="round"/>
      <!-- 头顶翘起的呆毛 -->
      <path d="M108 40 Q114 25 126 30 Q116 34 114 41" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>
      <!-- 脸颊两侧虎斑 -->
      <path d="M58 84 L68 85 M58 92 L67 91 M162 84 L152 85 M162 92 L153 91"
            stroke="#e67e2d" stroke-width="3.6" stroke-linecap="round"/>

      <!-- 粉红卡通腮红 -->
      <ellipse cx="73" cy="99" rx="9" ry="5" fill="#ff8f9c" opacity="0.65"/>
      <ellipse cx="147" cy="99" rx="9" ry="5" fill="#ff8f9c" opacity="0.65"/>

      <!-- 大眼睛 -->
      ${eyes}

      <!-- 粉红小鼻子 + 嘴巴 -->
      <path d="M106 96.5 Q110 94.5 114 96.5 L110 101.2 Z" fill="#ff7383" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>
      ${mouth}

      <!-- 卡通胡须 -->
      <g stroke="${INK}" stroke-width="2.4" stroke-linecap="round">
        <line x1="56" y1="90" x2="36" y2="86"/>
        <line x1="56" y1="98" x2="35" y2="100"/>
        <line x1="164" y1="90" x2="184" y2="86"/>
        <line x1="164" y1="98" x2="185" y2="100"/>
      </g>
    </g>
  </svg>`;
}

function renderCat(state) {
  $("pet-emoji").innerHTML = cartoonCatSvg(state);
}

/* ---------- 真实环形仪表与实时倒计时 ---------- */
function setGauge(arcId, valId, ratio) {
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  const pct = Math.round(r * 100);
  const arc = $(arcId);
  arc.style.strokeDashoffset = String(GAUGE_C * (1 - r));
  arc.classList.remove("ok", "low", "critical");
  if (r >= 0.7) arc.classList.add("ok");
  else if (r < 0.2) arc.classList.add("critical");
  else if (r < 0.35) arc.classList.add("low");
  $(valId).textContent = `${pct}%`;
}

function updateLiveTimers() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  $("pet-clock").textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  if (!activePet) return;
  const nowSec = Date.now() / 1000;
  if (activePet.born_at) {
    const lived = Math.max(0, Math.floor(nowSec - activePet.born_at));
    const d = Math.floor(lived / 86400);
    const h = Math.floor((lived % 86400) / 3600);
    const m = Math.floor((lived % 3600) / 60);
    const s = lived % 60;
    $("live-age").textContent = `${d}D ${pad(h)}:${pad(m)}:${pad(s)}`;
  } else {
    $("live-age").textContent = `${activePet.age_days}D`;
  }

  const dreamEl = $("live-dream");
  dreamEl.classList.remove("amber", "accent");
  const gapH = activePet.dream_gap_hours ?? systemInfo?.dream_gap_hours ?? 6;
  if (activePet.interactions < 1) {
    dreamEl.textContent = `需先互动 1 次 · 阈值 ${gapH}H`;
  } else if (activePet.last_seen) {
    const idleSec = Math.max(0, nowSec - activePet.last_seen);
    if (idleSec >= gapH * 3600) {
      dreamEl.textContent = `DREAM READY · 闲置 ${fmtDur(idleSec)}`;
      dreamEl.classList.add("amber");
    } else {
      dreamEl.textContent = `IDLE ${fmtDur(idleSec)} / ${gapH}H`;
    }
  } else {
    dreamEl.textContent = `THRESHOLD ${gapH}H`;
  }
}

function renderEmptyStage() {
  activePet = null;
  renderCat("offline");
  $("pet-name").textContent = "NO UNIT";
  $("pet-id-tag").textContent = "ID —";
  $("hud-persona").textContent = "STANDBY";
  const resEl = $("pet-residency");
  resEl.textContent = "OFFLINE";
  resEl.className = "chip";
  $("live-age").textContent = "—";
  $("live-dream").textContent = "—";
  $("stream-metrics").textContent = "IDLE";
  $("hud-mem").textContent = systemInfo ? `${systemInfo.state_mb} MB` : "—";
  setGauge("arc-hunger", "val-hunger", 0);
  setGauge("arc-mood", "val-mood", 0);
  $("val-hunger").textContent = "--";
  $("val-mood").textContent = "--";
  $("stat-ops").textContent = "0";
  $("stat-dreams").textContent = "0";
  $("stat-snaps").textContent = "0";
  $("stat-age").textContent = "0D";
  $("diary-count").textContent = `0 / ${systemInfo?.diary_max || 500}`;
  $("growth-mean").textContent = "—";
  $("growth-bars").innerHTML = `<div class="growth-empty">未选择宠物</div>`;
  $("growth-summary").textContent = "逐层余弦（当前 vs 出生大脑）";
  $("bubble").classList.add("hidden");
  $("bubble").classList.remove("streaming", "has-dream");
}

function renderPet(p, talking = false) {
  activePet = p;
  renderCat(resolveCatState(p, talking));
  $("pet-name").textContent = p.name;
  $("pet-id-tag").textContent = `ID ${p.pet_id}`;
  $("hud-persona").textContent = p.persona_id === "none" ? "BLANK SLATE" : p.persona_id;

  const resEl = $("pet-residency");
  if (p.resident) {
    resEl.textContent = `${String(p.device || "GPU").toUpperCase()} RESIDENT`;
    resEl.className = "chip ok";
  } else {
    resEl.textContent = "CPU PARKED";
    resEl.className = "chip";
  }

  const layersTag = systemInfo?.layers ? ` · ${systemInfo.layers}L` : "";
  if (p.state_mb) $("hud-mem").textContent = `${p.state_mb} MB${layersTag}`;

  setGauge("arc-hunger", "val-hunger", p.hunger);
  setGauge("arc-mood", "val-mood", p.mood);
  $("stat-ops").textContent = String(p.interactions);
  $("stat-dreams").textContent = String(p.dreams ?? 0);
  $("stat-snaps").textContent = String(p.snapshots_count ?? 0);
  $("stat-age").textContent = `${p.age_days}D`;

  updateLiveTimers();
  maybeNotifyHunger(p);
}

/* 饿了提醒（浏览器通知；权限在首次互动时请求一次） */
const hungerNotified = new Set();
function maybeNotifyHunger(p) {
  if (p.hunger >= 0.35) {
    hungerNotified.delete(p.pet_id);
    return;
  }
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (!hungerNotified.has(p.pet_id)) {
    hungerNotified.add(p.pet_id);
    new Notification(`MemoPet · ${p.name}`, { body: "它快饿坏了，回来喂喂它吧。" });
  }
}

async function selectPet(id) {
  const switched = id !== activeId;
  activeId = id;
  if (switched) {
    const bubble = $("bubble");
    bubble.classList.add("hidden");
    bubble.classList.remove("streaming", "has-dream");
    $("stream-metrics").textContent = "IDLE";
    $("stream-metrics").className = "hud-v";
  }
  const pets = await loadSlots();
  if (activeId !== id) return null;
  const p = pets.find((x) => x.pet_id === id);
  if (p) {
    renderPet(p);
    const [diary] = await Promise.all([loadDiary(), loadGrowth(id)]);
    return diary;
  }
  return null;
}

/* ---------- 真实 24 层大脑漂移余弦谱（始终实时加载） ---------- */
async function loadGrowth(petId = activeId) {
  const bars = $("growth-bars");
  if (!petId) {
    $("growth-mean").textContent = "—";
    bars.innerHTML = `<div class="growth-empty">未选择宠物</div>`;
    return;
  }
  try {
    const d = await api(`/api/pets/${encodeURIComponent(petId)}/growth`);
    if (activeId !== petId) return;
    bars.innerHTML = "";
    if (!d.layers || !d.layers.length) {
      $("growth-mean").textContent = "N/A";
      bars.innerHTML = `<div class="growth-empty">${d.note || "出生大脑未记录"}</div>`;
      $("growth-summary").textContent = "领养/分身后的新猫会记录出生大脑";
      return;
    }
    const min = Math.min(...d.layers.map((l) => l.cos));
    const max = Math.max(...d.layers.map((l) => l.cos));
    const peak = d.layers.reduce((a, b) => (b.cos < a.cos ? b : a), d.layers[0]);
    for (const l of d.layers) {
      const cell = document.createElement("div");
      cell.className = "growth-cell";
      const t = max - min > 1e-6 ? (l.cos - min) / (max - min) : 1;
      cell.style.height = `${10 + Math.round(t * 38)}px`;
      // 漂移越大的层（余弦越低）以琥珀色高亮，稳定层呈科技青色
      cell.style.background = t < 0.35
        ? `rgba(255, 184, 77, ${0.58 + (1 - t) * 0.42})`
        : `rgba(56, 232, 255, ${0.28 + t * 0.62})`;
      cell.title = `L${String(l.i).padStart(2, "0")} · cos ${l.cos}`;
      bars.appendChild(cell);
    }
    $("growth-mean").textContent = `MEAN ${Number(d.mean_cos).toFixed(4)}`;
    $("growth-max-layer").textContent = `L${String(d.layers.length - 1).padStart(2, "0")}`;
    $("growth-summary").textContent = max - min > 1e-6
      ? `最大漂移 L${String(peak.i).padStart(2, "0")} (${Number(peak.cos).toFixed(4)})`
      : "与出生大脑一致（漂移 0）";
  } catch (e) {
    if (activeId !== petId) return;
    $("growth-mean").textContent = "ERR";
    bars.innerHTML = `<div class="growth-empty">⚠ ${e.message}</div>`;
  }
}

$("btn-growth").onclick = async () => {
  if (!activeId) return;
  const card = $("growth");
  card.classList.add("pulse");
  await loadGrowth(activeId);
  setTimeout(() => card.classList.remove("pulse"), 500);
};

/* ---------- 时光倒流：回到最近一次自动存档 ---------- */
$("btn-timetravel").onclick = async () => {
  if (!activeId || busy) return;
  const myPet = activeId;
  busy = true;
  try {
    const { snapshots } = await api(`/api/pets/${encodeURIComponent(myPet)}/snapshots`);
    if (!snapshots.length) {
      alert("还没有自动存档——相处满一天后会自动存一份。");
      return;
    }
    const s = snapshots[0];
    if (!confirm(`回到 ${s.when} 的状态？这之后发生的事会被覆盖（日记也会回退）。`)) return;
    const r = await api(`/api/pets/${encodeURIComponent(myPet)}/restore`, {
      method: "POST",
      body: JSON.stringify({ ts: s.ts }),
    });
    if (activeId === myPet) {
      renderPet(r);
      await Promise.all([loadDiary(), loadGrowth(myPet)]);
      const bubble = $("bubble");
      bubble.classList.remove("hidden", "has-dream");
      bubble.textContent = `已回滚至 ${s.when} 的状态快照。`;
    }
    await loadSlots();
  } catch (e) { alert(e.message); } finally { busy = false; }
};

/* ---------- 记忆日志 ---------- */
async function loadDiary() {
  const maxD = activePet?.diary_max || systemInfo?.diary_max || 500;
  if (!activeId) {
    $("diary-list").innerHTML = "";
    $("diary-count").textContent = `0 / ${maxD}`;
    return [];
  }
  const myPet = activeId;
  const { diary } = await api(`/api/pets/${encodeURIComponent(myPet)}/diary`);
  if (activeId !== myPet) return [];
  const box = $("diary-list");
  box.innerHTML = "";
  const totalLen = activePet?.diary_len ?? diary.length;
  $("diary-count").textContent = `${totalLen} / ${maxD}`;

  for (const e of [...diary].reverse()) {
    const row = document.createElement("div");
    const label = e.label ?? "";
    row.className = "diary-entry" + (label === "做了一个梦" ? " is-dream" : "");
    const head = document.createElement("div");
    head.className = "diary-head";
    const ts = document.createElement("span");
    ts.className = "diary-time";
    ts.textContent = fmtTime(e.t);
    const lb = document.createElement("span");
    lb.className = "diary-label";
    lb.textContent = label;
    head.append(ts, lb);
    const body = document.createElement("div");
    body.className = "diary-reply";
    body.textContent = e.reply ?? "";
    row.append(head, body);
    box.appendChild(row);
  }
  return diary;
}

/* ---------- 交互（SSE 流式 + 真实前端延迟/速率采样） ---------- */
function setStreamingVisual(on) {
  $("habitat").classList.toggle("is-streaming", on);
  if (activePet) renderPet(activePet, on);
}

async function interact(action, text = "") {
  if (!activeId || busy) return;
  busy = true;
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission();
  }
  document.querySelectorAll("#actions button, #chat-row button").forEach((b) => (b.disabled = true));
  const myPet = activeId;
  const bubble = $("bubble");
  bubble.classList.remove("hidden", "has-dream");
  bubble.classList.add("streaming");
  bubble.textContent = "…";
  setStreamingVisual(true);

  const metricsEl = $("stream-metrics");
  const t0 = performance.now();
  let ttft = null;
  let charCount = 0;
  metricsEl.textContent = "PREFILLING…";
  metricsEl.className = "hud-v accent";

  let dreamText = null, acc = "";
  const show = (t) => {
    if (activeId !== myPet) return;
    bubble.textContent = t;
    bubble.scrollTop = bubble.scrollHeight;
  };
  const withDream = (t) => (dreamText ? `🌙 醒前梦境：${dreamText}\n\n${t}` : t);
  const handleEvent = async (chunk) => {
    const line = chunk.trim();
    if (!line.startsWith("data: ")) return;
    const p = JSON.parse(line.slice(6));
    if (p.error) throw new Error(p.error);
    if (p.dream && p.reply === undefined) {
      dreamText = p.dream;
      if (activeId === myPet) bubble.classList.add("has-dream");
      show(`🌙 醒前梦境：${p.dream}\n\n`);
    }
    if (p.delta) {
      const nowMs = performance.now();
      if (ttft === null) ttft = Math.round(nowMs - t0);
      charCount += p.delta.length;
      const genSec = Math.max(0.05, (nowMs - t0 - ttft) / 1000);
      if (activeId === myPet) {
        metricsEl.textContent = `TTFT ${ttft}ms · ${(charCount / genSec).toFixed(1)} ch/s`;
      }
      acc += p.delta;
      show(withDream(acc));
    }
    if (p.reply !== undefined) {
      if (p.dream) {
        dreamText = p.dream;
        if (activeId === myPet) bubble.classList.add("has-dream");
      }
      acc = p.reply;
      show(withDream(acc));
      const totalSec = ((performance.now() - t0) / 1000).toFixed(2);
      if (activeId === myPet) {
        const rate = ttft !== null
          ? `${(charCount / Math.max(0.05, (performance.now() - t0 - ttft) / 1000)).toFixed(1)} ch/s`
          : `${acc.length} ch`;
        metricsEl.textContent = `${ttft !== null ? `TTFT ${ttft}ms · ` : ""}${rate} · ${totalSec}s`;
        metricsEl.className = "hud-v";
        renderPet(p, false);
        await Promise.all([loadDiary(), loadGrowth(myPet)]);
      }
      await loadSlots();
    }
  };
  try {
    const res = await fetch(`/api/pets/${encodeURIComponent(myPet)}/interact/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, text }),
    });
    if (!res.ok) throw new Error(await readError(res, res.statusText));
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const events = buf.split(/\r?\n\r?\n/);
      buf = events.pop();
      for (const chunk of events) await handleEvent(chunk);
    }
    buf += decoder.decode();
    if (buf.trim()) await handleEvent(buf);
  } catch (e) {
    show(`⚠ ${e.message}`);
    if (activeId === myPet) {
      metricsEl.textContent = "ERROR";
      metricsEl.className = "hud-v amber";
    }
  } finally {
    busy = false;
    bubble.classList.remove("streaming");
    setStreamingVisual(false);
    document.querySelectorAll("#actions button, #chat-row button").forEach((b) => (b.disabled = false));
  }
}

/* ---------- 创建 / 分身 / 放归 ---------- */
async function loadPersonas() {
  const { personas } = await api("/api/personas");
  const sel = $("new-persona");
  sel.innerHTML = "";
  for (const p of personas) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.id === "none" ? "白纸（冷启动）" : `S0 · ${p.name}`;
    sel.appendChild(opt);
  }
}

$("btn-create").onclick = async () => {
  const name = $("new-name").value.trim();
  if (!name || busy) return;
  busy = true;
  const btn = $("btn-create");
  btn.disabled = true;
  try {
    const p = await api("/api/pets", {
      method: "POST",
      body: JSON.stringify({ name, persona_id: $("new-persona").value }),
    });
    $("new-name").value = "";
    const diary = await selectPet(p.pet_id);
    if (activeId === p.pet_id) {
      const bubble = $("bubble");
      bubble.classList.remove("hidden", "has-dream");
      bubble.textContent = diary?.at(-1)?.reply || "喵？";
    }
  } catch (e) { alert(e.message); } finally {
    busy = false;
    btn.disabled = false;
  }
};
$("new-name").onkeydown = (ev) => {
  if (ev.key === "Enter") { ev.preventDefault(); $("btn-create").click(); }
};

$("btn-fork").onclick = async () => {
  if (!activeId || busy) return;
  const name = prompt("分身的名字：");
  if (!name) return;
  const myPet = activeId;
  busy = true;
  try {
    const p = await api(`/api/pets/${encodeURIComponent(myPet)}/fork`, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    await selectPet(p.pet_id);
  } catch (e) { alert(e.message); } finally { busy = false; }
};

$("btn-delete").onclick = async () => {
  if (!activeId || busy) return;
  if (!confirm("放归这只猫？它的记忆张量将被删除，无法找回。")) return;
  const targetId = activeId;
  busy = true;
  try {
    await api(`/api/pets/${encodeURIComponent(targetId)}`, { method: "DELETE" });
    hungerNotified.delete(targetId);
    activeId = null;
    renderEmptyStage();
    $("diary-list").innerHTML = "";
    await loadSlots();
  } catch (e) { alert(e.message); } finally { busy = false; }
};

/* ---------- 存档导出 / 导入 ---------- */
$("btn-export").onclick = () => {
  if (activeId) window.open(`/api/pets/${encodeURIComponent(activeId)}/save`, "_blank");
};
$("btn-import").onclick = () => {
  if (!busy) $("import-file").click();
};
$("import-file").onchange = async (ev) => {
  const f = ev.target.files[0];
  if (!f || busy) { ev.target.value = ""; return; }
  busy = true;
  try {
    const res = await fetch("/api/pets/import", { method: "POST", body: await f.arrayBuffer() });
    if (!res.ok) throw new Error(await readError(res, "导入失败"));
    const p = await res.json();
    await selectPet(p.pet_id);
  } catch (e) { alert(e.message); } finally {
    ev.target.value = "";
    busy = false;
  }
};

/* ---------- 点击小猫 Q 弹互动 & 动作绑定 ---------- */
$("pet-emoji").onclick = () => {
  if (!activePet) return;
  const el = $("pet-emoji");
  el.classList.remove("bounce-pop");
  void el.offsetWidth;
  el.classList.add("bounce-pop");
};

for (const btn of document.querySelectorAll("#actions button")) {
  btn.onclick = () => interact(btn.dataset.act);
}
$("chat-row").onsubmit = (ev) => {
  ev.preventDefault();
  const el = $("chat-input");
  const text = el.value.trim();
  if (!text) return;
  el.value = "";
  interact("chat", text);
};

/* ---------- 主题切换 ---------- */
function applyThemeIcon() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("btn-theme").innerHTML = dark ? ICON_SUN : ICON_MOON;
}
$("btn-theme").onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("memopet-theme", next);
  applyThemeIcon();
};
applyThemeIcon();

/* ---------- 启动 ---------- */
(async () => {
  updateLiveTimers();
  setInterval(updateLiveTimers, 1000);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const h = await fetch("/health").then((r) => r.json());
      if (h.ready) { setStatus(true, "服务正常"); ready = true; break; }
      setStatus(false, "模型加载中…");
    } catch { setStatus(false, "连接中…"); }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) {
    setStatus(false, "服务未就绪，请检查后端日志");
    renderEmptyStage();
    return;
  }
  try {
    await loadPersonas();
    const pets = await loadSlots();
    if (pets.length) await selectPet(pets[0].pet_id);
    else renderEmptyStage();
  } catch (e) {
    setStatus(false, `初始化失败：${e.message}`);
    renderEmptyStage();
  }
})();

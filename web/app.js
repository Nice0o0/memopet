/* MemoPet — 550A 数字生命终端零依赖前端 */
"use strict";

const $ = (id) => document.getElementById(id);
let activeId = null;
let activePet = null;
let busy = false;

const ICON_SUN = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="10" r="3.5"/><line x1="10" y1="2.2" x2="10" y2="4.2"/><line x1="10" y1="15.8" x2="10" y2="17.8"/><line x1="2.2" y1="10" x2="4.2" y2="10"/><line x1="15.8" y1="10" x2="17.8" y2="10"/><line x1="4.5" y1="4.5" x2="5.9" y2="5.9"/><line x1="14.1" y1="14.1" x2="15.5" y2="15.5"/><line x1="15.5" y1="4.5" x2="14.1" y2="5.9"/><line x1="5.9" y1="14.1" x2="4.5" y2="15.5"/></svg>`;
const ICON_MOON = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15.8 12.6A6.4 6.4 0 0 1 7.4 4.2a6.6 6.6 0 1 0 8.4 8.4z"/></svg>`;

function setStatus(ok, text) {
  $("status").className = ok ? "dot-on" : "dot-off";
  const st = $("status-text");
  if (st) st.textContent = ok ? "ONLINE" : "SYNC";
  const wrap = $("status-wrap");
  if (text && wrap) wrap.title = text;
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
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* ---------- 猫窝列表（01 // LIFE UNITS） ---------- */
async function loadSlots() {
  const { pets } = await api("/api/pets");
  const list = $("slot-list");
  list.innerHTML = "";
  const count = $("slot-count");
  if (count) count.textContent = String(pets.length).padStart(2, "0");

  for (const p of pets) {
    const item = document.createElement("div");
    item.className = "slot" + (p.pet_id === activeId ? " active" : "");

    const top = document.createElement("div");
    top.className = "slot-top";
    const dot = document.createElement("span");
    dot.className = "slot-dot";
    const name = document.createElement("div");
    name.className = "slot-name";
    name.textContent = p.name;
    name.title = p.name;
    top.append(dot, name);

    const meta = document.createElement("div");
    meta.className = "slot-meta";
    const left = document.createElement("span");
    left.textContent = `D${p.age_days} · ${p.interactions} OPS`;
    const right = document.createElement("span");
    if (p.hunger < 0.35) {
      right.className = "slot-hunger-warn";
      right.textContent = "LOW FUEL";
    } else {
      right.textContent = `${Math.round(p.mood * 100)}%`;
    }
    meta.append(left, right);

    item.append(top, meta);
    item.onclick = () => selectPet(p.pet_id);
    list.appendChild(item);
  }
  if (!pets.length) {
    const tip = document.createElement("div");
    tip.className = "muted tip";
    tip.textContent = "暂无生命单元，起个名字领养一只吧。";
    list.appendChild(tip);
  }
  return pets;
}

/* ---------- 手绘数字生命小猫（多态表情 + 550A 神经项圈核心 + 柔和微动效） ---------- */
function resolveCatState(p, talking = false) {
  if (!p) return "offline";
  if (talking) return "talking";
  if (p.mood > 0.7) return "happy";
  if (p.mood < 0.35) return "sad";
  if (p.hunger < 0.3) return "hungry";
  return "normal";
}

function catSvg(state = "normal") {
  if (state === "offline") {
    return `<svg viewBox="0 0 200 184" width="172" height="158" aria-hidden="true">
      <g class="cat-float" opacity="0.52" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="4 3">
        <path d="M132 142 C164 138 176 112 162 92" stroke-linecap="round"/>
        <path d="M64 114 Q56 146 74 157 Q100 163 126 157 Q144 146 136 114 Q124 98 100 98 Q76 98 64 114 Z"/>
        <path d="M58 54 L48 22 L80 38 Q100 32 120 38 L152 22 L142 54 Q152 72 144 90 Q134 108 100 108 Q66 108 56 90 Q48 72 58 54 Z"/>
        <circle cx="80" cy="74" r="5"/>
        <circle cx="120" cy="74" r="5"/>
        <circle cx="100" cy="114" r="5" stroke-dasharray="none"/>
      </g>
    </svg>`;
  }

  const ledColor = {
    happy: "#f2bc57",
    sad: "#7eb0e0",
    hungry: "#eba94a",
    talking: "#8ef4ff",
    normal: "#74dbe6",
  }[state] || "#74dbe6";

  const sadEars = state === "sad";
  const earL = sadEars
    ? `<g class="cat-ear-l">
         <path d="M62 56 Q34 38 40 24 Q58 24 78 40 Z" fill="url(#gingerGrad)" stroke="#4c382c" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M60 51 Q44 39 46 30 Q57 30 70 42 Z" fill="#f3beb6" opacity="0.82"/>
       </g>`
    : `<g class="cat-ear-l">
         <path d="M56 58 Q44 24 52 17 Q66 20 82 40 Z" fill="url(#gingerGrad)" stroke="#4c382c" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M59 52 Q52 31 56 26 Q65 28 75 42 Z" fill="#f3beb6" opacity="0.85"/>
         <path d="M60 47 q4 -4 8 -2" stroke="#f8f0e4" stroke-width="2" fill="none" stroke-linecap="round"/>
       </g>`;

  const earR = sadEars
    ? `<g class="cat-ear-r">
         <path d="M138 56 Q166 38 160 24 Q142 24 122 40 Z" fill="url(#slateGrad)" stroke="#23303a" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M140 51 Q156 39 154 30 Q143 30 130 42 Z" fill="#e9b7b4" opacity="0.72"/>
       </g>`
    : `<g class="cat-ear-r">
         <path d="M144 58 Q156 24 148 17 Q134 20 118 40 Z" fill="url(#slateGrad)" stroke="#23303a" stroke-width="1.4" stroke-linejoin="round"/>
         <path d="M141 52 Q148 31 144 26 Q135 28 125 42 Z" fill="#e9b7b4" opacity="0.75"/>
         <path d="M140 47 q-4 -4 -8 -2" stroke="#f8f0e4" stroke-width="2" fill="none" stroke-linecap="round"/>
       </g>`;

  const roundEye = (cx, extraBig = false) => {
    const rx = extraBig ? 9.2 : 8.2;
    const ry = extraBig ? 10.6 : 9.4;
    return `
      <ellipse cx="${cx}" cy="75" rx="${rx}" ry="${ry}" fill="url(#eyeGrad)"/>
      <ellipse cx="${cx}" cy="76.5" rx="${rx * 0.48}" ry="${ry * 0.56}" fill="#14222c"/>
      <ellipse cx="${cx}" cy="81" rx="${rx * 0.58}" ry="${ry * 0.24}" fill="#8eeef8" opacity="0.45"/>
      <circle cx="${cx - 3.2}" cy="70.8" r="${extraBig ? 3.2 : 2.7}" fill="#ffffff"/>
      <circle cx="${cx + 3.2}" cy="79.2" r="1.4" fill="#ffffff" opacity="0.9"/>
      <path d="M${cx - rx - 1.5} 69.5 Q${cx} ${64 - (extraBig ? 1 : 0)} ${cx + rx + 1.5} 69.5" stroke="#22303a" stroke-width="2.1" fill="none" stroke-linecap="round"/>`;
  };

  let eyes = "";
  if (state === "happy") {
    eyes = `
      <path d="M69 77 Q79 65 89 77" stroke="#22303a" stroke-width="3.2" fill="none" stroke-linecap="round"/>
      <path d="M111 77 Q121 65 131 77" stroke="#22303a" stroke-width="3.2" fill="none" stroke-linecap="round"/>
      <path d="M66 75 l-3 -2 M134 75 l3 -2" stroke="#22303a" stroke-width="1.6" stroke-linecap="round"/>`;
  } else if (state === "sad") {
    eyes = `
      <g class="cat-blink">
        ${roundEye(79, false)}
        ${roundEye(121, false)}
      </g>
      <path d="M70 63 Q78 60 86 64" stroke="#364652" stroke-width="1.8" fill="none" stroke-linecap="round"/>
      <path d="M130 63 Q122 60 114 64" stroke="#364652" stroke-width="1.8" fill="none" stroke-linecap="round"/>
      <path d="M129 83 Q133 89 129 93 Q125 89 129 83 Z" fill="#9de8ff" opacity="0.88"/>`;
  } else if (state === "hungry") {
    eyes = `
      <g class="cat-blink">
        ${roundEye(79, true)}
        ${roundEye(121, true)}
      </g>
      <path d="M71 61 Q79 58 87 62" stroke="#5c4738" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <path d="M129 61 Q121 58 113 62" stroke="#5c4738" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
  } else {
    eyes = `<g class="cat-blink">${roundEye(79, false)}${roundEye(121, false)}</g>`;
  }

  let mouth = "";
  if (state === "happy") {
    mouth = `
      <path d="M92 90 Q100 99 108 90 Z" fill="#3a2c2b"/>
      <ellipse cx="100" cy="94.8" rx="4.2" ry="2.4" fill="#f3989e"/>
      <path d="M90 89.5 Q95 94 100 89.5 Q105 94 110 89.5" stroke="#2b3842" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
  } else if (state === "talking") {
    mouth = `
      <g class="cat-mouth-talk">
        <ellipse cx="100" cy="93.5" rx="4.8" ry="3.8" fill="#3a2c2b"/>
        <ellipse cx="100" cy="95.2" rx="3.1" ry="1.6" fill="#f3989e"/>
      </g>`;
  } else if (state === "sad") {
    mouth = `<path d="M94 94.5 Q100 90 106 94.5" stroke="#2b3842" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  } else if (state === "hungry") {
    mouth = `<path d="M93 93 Q96.5 90.5 100 93 Q103.5 95.5 107 93" stroke="#2b3842" stroke-width="1.9" fill="none" stroke-linecap="round"/>`;
  } else {
    mouth = `<path d="M91.5 90.5 Q95.8 95.5 100 90.8 Q104.2 95.5 108.5 90.5" stroke="#2b3842" stroke-width="1.9" fill="none" stroke-linecap="round"/>`;
  }

  const extras = state === "happy"
    ? `<g class="cat-sparkle" fill="#f2bc57">
         <path d="M38 42 l2 5 l5 2 l-5 2 l-2 5 l-2-5 l-5-2 l5-2 z"/>
         <path d="M164 36 l1.5 3.8 l3.8 1.5 l-3.8 1.5 l-1.5 3.8 l-1.5-3.8 l-3.8-1.5 l3.8-1.5 z" fill="#74dbe6"/>
       </g>`
    : state === "talking"
    ? `<g class="cat-sparkle" stroke="#74dbe6" stroke-width="1.5" fill="none" stroke-linecap="round" opacity="0.85">
         <path d="M156 64 q5 4 0 8"/>
         <path d="M162 60 q8 8 0 16"/>
       </g>`
    : "";

  return `<svg class="cat-mood-${state}" viewBox="0 0 200 184" width="172" height="158" aria-hidden="true">
    <defs>
      <radialGradient id="furGrad" cx="46%" cy="34%" r="68%">
        <stop offset="0%" stop-color="#fcf7ef"/>
        <stop offset="68%" stop-color="#f2e6d5"/>
        <stop offset="100%" stop-color="#dfd0bc"/>
      </radialGradient>
      <linearGradient id="gingerGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#e7ad7b"/>
        <stop offset="100%" stop-color="#c9804f"/>
      </linearGradient>
      <linearGradient id="slateGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#607585"/>
        <stop offset="100%" stop-color="#3c4e5b"/>
      </linearGradient>
      <linearGradient id="eyeGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#192d3a"/>
        <stop offset="55%" stop-color="#2c6f82"/>
        <stop offset="100%" stop-color="#67cfd9"/>
      </linearGradient>
      <radialGradient id="coreGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="45%" stop-color="${ledColor}"/>
        <stop offset="100%" stop-color="${ledColor}" stop-opacity="0"/>
      </radialGradient>
    </defs>

    ${extras}

    <g class="cat-float">
      <!-- 摇摆的尾巴 -->
      <g class="cat-tail">
        <path d="M132 142 C164 144 184 122 175 96 C171 84 160 82 156 90"
              fill="none" stroke="url(#gingerGrad)" stroke-width="12.5" stroke-linecap="round"/>
        <path d="M167 86 C161 83 157 86 156 90"
              fill="none" stroke="#fcf7ef" stroke-width="10.5" stroke-linecap="round"/>
      </g>

      <!-- 圆润坐姿身体 -->
      <path d="M65 112 Q55 144 72 158 Q100 165 128 158 Q145 144 135 112 Q123 99 100 99 Q77 99 65 112 Z"
            fill="url(#furGrad)" stroke="#b9a996" stroke-width="1.2"/>
      <!-- 身体右侧淡淡三花斑 -->
      <path d="M120 116 Q137 124 134 144 Q126 146 119 134 Q115 124 120 116 Z"
            fill="url(#slateGrad)" opacity="0.32"/>
      <!-- 胸前绒毛 -->
      <ellipse cx="100" cy="128" rx="18" ry="14" fill="#fffaf3" opacity="0.88"/>

      <!-- 乖巧收拢的前爪 -->
      <g fill="#fcf7ef" stroke="#c0b09c" stroke-width="1.2">
        <ellipse cx="85" cy="154" rx="11" ry="7.2"/>
        <ellipse cx="115" cy="154" rx="11" ry="7.2"/>
      </g>
      <g stroke="#c0b09c" stroke-width="1.1" stroke-linecap="round">
        <line x1="82" y1="156" x2="82" y2="160"/>
        <line x1="87" y1="156" x2="87" y2="160"/>
        <line x1="113" y1="156" x2="113" y2="160"/>
        <line x1="118" y1="156" x2="118" y2="160"/>
      </g>

      <!-- 550A 数字生命项圈 + 神经核心灯 -->
      <path d="M72 104 Q100 116 128 104 L129 111 Q100 123 71 111 Z"
            fill="#22343f" stroke="#4c6b78" stroke-width="1"/>
      <circle cx="100" cy="115" r="10.5" fill="url(#coreGlow)" class="cat-led" opacity="0.65"/>
      <circle cx="100" cy="115" r="5.6" fill="#17262f" stroke="#7899a6" stroke-width="1.2"/>
      <circle cx="100" cy="115" r="3.2" fill="${ledColor}" class="cat-led"/>

      <!-- 双耳 -->
      ${earL}
      ${earR}

      <!-- 软萌猫头 + 蓬松腮毛 -->
      <path d="M56 72 C52 50 72 37 100 37 C128 37 148 50 144 72 C148 79 146 86 140 89 C134 103 119 109 100 109 C81 109 66 103 60 89 C54 86 52 79 56 72 Z"
            fill="url(#furGrad)" stroke="#b9a996" stroke-width="1.2"/>

      <!-- 额头柔和橘斑 + 呆毛 -->
      <path d="M62 54 Q76 38 96 40 Q82 52 64 62 Z" fill="url(#gingerGrad)" opacity="0.88"/>
      <path d="M138 54 Q125 39 108 41 Q122 50 137 60 Z" fill="url(#slateGrad)" opacity="0.82"/>
      <path d="M98 37 Q103 25 112 28 Q104 31 103 38" fill="none" stroke="#c9804f" stroke-width="2.4" stroke-linecap="round"/>

      <!-- 脸颊红晕 -->
      <ellipse cx="67" cy="86" rx="8" ry="4.2" fill="#f3a6ad" opacity="0.52"/>
      <ellipse cx="133" cy="86" rx="8" ry="4.2" fill="#f3a6ad" opacity="0.52"/>

      <!-- 眼睛 -->
      ${eyes}

      <!-- 小鼻子与嘴巴 -->
      <path d="M97.4 84.5 Q100 83.6 102.6 84.5 L100 87.6 Z" fill="#e69498"/>
      ${mouth}

      <!-- 精致胡须 -->
      <g stroke="#7c8b94" stroke-width="1.35" stroke-linecap="round" opacity="0.8">
        <path d="M56 80 Q44 78 36 75"/>
        <path d="M55 85 Q43 85 35 86"/>
        <path d="M57 90 Q46 92 39 95"/>
        <path d="M144 80 Q156 78 164 75"/>
        <path d="M145 85 Q157 85 165 86"/>
        <path d="M143 90 Q154 92 161 95"/>
      </g>
    </g>
  </svg>`;
}

function renderCat(state) {
  $("pet-emoji").innerHTML = catSvg(state);
  const hab = $("habitat");
  hab.classList.remove("mood-happy", "mood-sad");
  if (state === "happy") hab.classList.add("mood-happy");
  else if (state === "sad") hab.classList.add("mood-sad");
}

function setBar(elId, valId, ratio) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  const el = $(elId);
  el.style.width = `${pct}%`;
  el.classList.remove("low", "critical");
  if (ratio < 0.2) el.classList.add("critical");
  else if (ratio < 0.35) el.classList.add("low");
  const v = $(valId);
  if (v) v.textContent = `${pct}%`;
}

function renderEmptyStage() {
  activePet = null;
  renderCat("offline");
  $("pet-name").textContent = "NO UNIT";
  $("pet-meta").textContent = "AWAITING NEURAL INITIALIZATION · 起个名字领养一只吧";
  $("bar-hunger").style.width = "0%";
  $("bar-mood").style.width = "0%";
  $("bar-hunger").classList.remove("low", "critical");
  $("bar-mood").classList.remove("low", "critical");
  if ($("val-hunger")) $("val-hunger").textContent = "--";
  if ($("val-mood")) $("val-mood").textContent = "--";
  $("bubble").classList.add("hidden");
  $("bubble").classList.remove("streaming", "has-dream");
  $("growth").classList.add("hidden");
  $("hud-day").textContent = "D0";
  $("hud-persona").textContent = "STANDBY";
  if ($("hud-state-tag")) $("hud-state-tag").textContent = "OFFLINE";
  if ($("diary-count")) $("diary-count").textContent = "00";
}

/* ---------- HUD 时钟 ---------- */
function tickClock() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  $("hud-clock").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function renderPet(p, talking = false) {
  activePet = p;
  const state = resolveCatState(p, talking);
  renderCat(state);
  $("pet-name").textContent = p.name;
  const dreams = p.dreams ? ` · DREAMS ${p.dreams}` : "";
  $("pet-meta").textContent = `AGE ${p.age_days}D · OPS ${p.interactions}${dreams}`;
  setBar("bar-hunger", "val-hunger", p.hunger);
  setBar("bar-mood", "val-mood", p.mood);
  $("hud-day").textContent = `D${p.age_days}`;
  $("hud-persona").textContent = p.persona_id === "none" ? "BLANK SLATE" : p.persona_id.toUpperCase();
  if ($("hud-state-tag")) {
    const tagMap = {
      talking: "SYNTHESIZING",
      happy: "ELEVATED",
      sad: "LOW MOOD",
      hungry: "HUNGER ALERT",
      normal: "NEURAL SYNC",
    };
    $("hud-state-tag").textContent = tagMap[state] || "NEURAL SYNC";
  }
  // 状态内存随底座规格变化（1.5B ≈12.8MB / 0.4B ≈6.4MB）：用后端算出的值
  if (p.state_mb) $("hud-mem").textContent = `${p.state_mb} MB`;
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
  $("growth").classList.add("hidden"); // 成长面板随宠物切换收起
  if (switched) {
    const bubble = $("bubble");
    bubble.classList.add("hidden");
    bubble.classList.remove("streaming", "has-dream");
  }
  const pets = await loadSlots();
  if (activeId !== id) return null;
  const p = pets.find((x) => x.pet_id === id);
  if (p) {
    renderPet(p);
    return await loadDiary();
  }
  return null;
}

/* ---------- 成长档案（当前大脑 vs 出生大脑的逐层余弦） ---------- */
async function toggleGrowth() {
  const box = $("growth");
  if (!activeId) return;
  if (!box.classList.contains("hidden")) { box.classList.add("hidden"); return; }
  const myPet = activeId;
  const bars = $("growth-bars");
  try {
    const d = await api(`/api/pets/${encodeURIComponent(myPet)}/growth`);
    if (activeId !== myPet) return;
    box.classList.remove("hidden");
    bars.innerHTML = "";
    if (!d.layers || !d.layers.length) {
      $("growth-summary").textContent = d.note || "出生大脑未记录";
      return;
    }
    const min = Math.min(...d.layers.map((l) => l.cos));
    const max = Math.max(...d.layers.map((l) => l.cos));
    for (const l of d.layers) {
      const cell = document.createElement("div");
      cell.className = "growth-cell";
      const t = max - min > 1e-6 ? (l.cos - min) / (max - min) : 1;
      cell.style.height = `${10 + Math.round(t * 30)}px`;
      // 变化越大的层（t 越低）呈 550A 琥珀高亮，稳定层呈冷青色
      cell.style.background = t < 0.35
        ? `rgba(235, 169, 74, ${0.55 + (1 - t) * 0.45})`
        : `rgba(116, 219, 230, ${0.28 + t * 0.6})`;
      cell.title = `L${l.i} · cos ${l.cos}`;
      bars.appendChild(cell);
    }
    $("growth-summary").textContent =
      `MEAN COS ${d.mean_cos}（1.0 = 未变化）`;
  } catch (e) {
    if (activeId !== myPet) return;
    box.classList.remove("hidden");
    bars.innerHTML = "";
    $("growth-summary").textContent = `⚠ ${e.message}`;
  }
}
$("btn-growth").onclick = toggleGrowth;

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
      $("growth").classList.add("hidden");
      renderPet(r);
      await loadDiary();
      const bubble = $("bubble");
      bubble.classList.remove("hidden", "has-dream");
      bubble.textContent = `已回滚至 ${s.when} 的状态快照。`;
    }
    await loadSlots();
  } catch (e) { alert(e.message); } finally { busy = false; }
};

/* ---------- 日记（02 // MEMORY LOG） ---------- */
async function loadDiary() {
  if (!activeId) {
    $("diary-list").innerHTML = "";
    if ($("diary-count")) $("diary-count").textContent = "00";
    return [];
  }
  const myPet = activeId;
  const { diary } = await api(`/api/pets/${encodeURIComponent(myPet)}/diary`);
  if (activeId !== myPet) return [];
  const box = $("diary-list");
  box.innerHTML = "";
  if ($("diary-count")) $("diary-count").textContent = String(diary.length).padStart(2, "0");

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

/* ---------- 交互（SSE 流式） ---------- */
function setStreamingVisual(on) {
  $("habitat").classList.toggle("is-streaming", on);
  const wave = $("neural-wave");
  if (wave) wave.classList.toggle("active", on);
  if (activePet) renderPet(activePet, on);
}

async function interact(action, text = "") {
  if (!activeId || busy) return;
  busy = true;
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission(); // 首次互动时请求一次通知权限
  }
  document.querySelectorAll("#actions button, #chat-row button").forEach((b) => (b.disabled = true));
  const myPet = activeId; // 生成期间可能切换宠物：回应只属于发起它的猫
  const bubble = $("bubble");
  bubble.classList.remove("hidden", "has-dream");
  bubble.classList.add("streaming"); // 流式光标 ▌
  bubble.textContent = "…";
  setStreamingVisual(true);
  let dreamText = null, acc = "";
  // 生成期间切走了宠物就不再写舞台（只刷新列表），避免 A 猫的话出现在 B 猫的气泡里
  const show = (t) => {
    if (activeId !== myPet) return;
    bubble.textContent = t;
    bubble.scrollTop = bubble.scrollHeight; // 限高后自动跟到最新一行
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
    if (p.delta) { acc += p.delta; show(withDream(acc)); }
    if (p.reply !== undefined) {
      if (p.dream) {
        dreamText = p.dream;
        if (activeId === myPet) bubble.classList.add("has-dream");
      }
      acc = p.reply; // 最终帧（含退化替换文案）以它为准
      show(withDream(acc));
      if (activeId === myPet) {
        renderPet(p, false);
        await loadDiary();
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
      buf = events.pop(); // 末尾可能是不完整事件，留给下一次 read 拼齐
      for (const chunk of events) await handleEvent(chunk);
    }
    buf += decoder.decode();
    if (buf.trim()) await handleEvent(buf);
  } catch (e) {
    show(`⚠ ${e.message}`);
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
    // 人格 id 来自磁盘目录名：用 DOM API 而不是拼 HTML 字符串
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

/* ---------- 存档导出 / 导入（把猫送给朋友） ---------- */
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

/* ---------- 舞台轻触互动与事件绑定 ---------- */
$("pet-emoji").onclick = () => {
  if (!activePet) return;
  const el = $("pet-emoji");
  el.classList.remove("purr-pop");
  void el.offsetWidth;
  el.classList.add("purr-pop");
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
  tickClock();
  setInterval(tickClock, 1000);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const h = await fetch("/health").then((r) => r.json());
      if (h.ready) { setStatus(true, "服务正常"); ready = true; break; }
      setStatus(false, "大脑加载中…");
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

/* MemoPet — 零依赖前端 */
"use strict";

const $ = (id) => document.getElementById(id);
let activeId = null;
let busy = false;

function setStatus(ok, text) {
  $("status").className = ok ? "dot-on" : "dot-off";
  if (text) $("status").title = text;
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

/* ---------- 猫窝列表 ---------- */
async function loadSlots() {
  const { pets } = await api("/api/pets");
  const list = $("slot-list");
  list.innerHTML = "";
  for (const p of pets) {
    const item = document.createElement("div");
    item.className = "slot" + (p.pet_id === activeId ? " active" : "");
    const name = document.createElement("div");
    name.className = "slot-name";
    name.textContent = p.name;
    const meta = document.createElement("div");
    meta.className = "slot-meta";
    meta.textContent = `${p.age_days} 天 · ${p.interactions} 次互动`;
    item.append(name, meta);
    item.onclick = () => selectPet(p.pet_id);
    list.appendChild(item);
  }
  if (!pets.length) {
    const tip = document.createElement("div");
    tip.className = "muted tip";
    tip.textContent = "起个名字领养一只吧";
    list.appendChild(tip);
  }
  return pets;
}

/* ---------- 舞台 ---------- */
/* 手绘二次元小猫（工业终端配色：蓝白女仆色系 + 白色褶边发箍）。
   心情三态：开心眯眼 / 常态大眼 / 难过含泪；dim=true 灰调版（空状态）。 */
function catSvg(mood, dim = false) {
  const C = dim
    ? { cream: "#b9c2cb", ginger: "#8494ad", inner: "#cfd6df", dark: "#5a6570",
        nose: "#98a3ad", irisA: "#c3ccd6", irisB: "#8d98a3", blush: "#c3ccd6",
        tear: "#cfe0ee", bell: "#b9c2cb", collar: "#8494ad", whisker: "#9aa5ae",
        frill: "#d6dde4" }
    : { cream: "#e8eef7", ginger: "#7d9bd1", inner: "#c9d8ef", dark: "#22303f",
        nose: "#7f95b5", irisA: "#9fc4ff", irisB: "#4a6fa5", blush: "#f0b6c0",
        tear: "#a5d8ff", bell: "#ffd34d", collar: "#3b5a8f", whisker: "#b7c7de",
        frill: "#f4f8fd" };
  const eye = (cx) => `
      <path d="M${cx - 6} 36.5 q6 -5.5 12 0" stroke="${C.dark}" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <ellipse cx="${cx}" cy="43" rx="5.4" ry="6.8" fill="url(#irisGrad)"/>
      <ellipse cx="${cx}" cy="44.6" rx="2.1" ry="4.2" fill="${C.dark}"/>
      <circle cx="${cx - 2.2}" cy="40.4" r="1.9" fill="#fff"/>
      <circle cx="${cx + 2.4}" cy="46.6" r="0.9" fill="#fff" opacity="0.85"/>`;
  const eyes = mood === "happy"
    ? `<path d="M30 43 q6 -7 12 0" stroke="${C.dark}" stroke-width="3" fill="none" stroke-linecap="round"/>
       <path d="M54 43 q6 -7 12 0" stroke="${C.dark}" stroke-width="3" fill="none" stroke-linecap="round"/>`
    : mood === "sad"
    ? `<path d="M30 45 q6 5 12 0" stroke="${C.dark}" stroke-width="3" fill="none" stroke-linecap="round"/>
       <path d="M54 45 q6 5 12 0" stroke="${C.dark}" stroke-width="3" fill="none" stroke-linecap="round"/>
       <path d="M62.5 50 q2.6 3.6 0 5.2 q-2.6 -1.6 0 -5.2" fill="${C.tear}"/>`
    : `<g class="cat-eyes">${eye(36)}${eye(60)}</g>`;
  const mouth = mood === "happy"
    ? `<path d="M44.2 52.2 q3.8 5 7.6 0 z" fill="${C.dark}"/>
       <ellipse cx="48" cy="54.6" rx="1.9" ry="1.1" fill="#ff9aa2"/>`
    : mood === "sad"
    ? `<path d="M45 55 q3 -2.6 6 0" stroke="${C.dark}" stroke-width="2" fill="none" stroke-linecap="round"/>`
    : `<path d="M44.2 52.6 q1.9 2.6 3.8 0 q1.9 2.6 3.8 0" stroke="${C.dark}" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
  const ears = mood === "sad"
    ? `<path d="M28 32 Q 19 12 35 17 Q 41 20 45 23 Z" fill="${C.ginger}"/>
       <path d="M68 32 Q 77 12 61 17 Q 55 20 51 23 Z" fill="${C.ginger}"/>`
    : `<path d="M28 30 Q 18 7 35 13 Q 41 16 45 20 Z" fill="${C.ginger}"/>
       <path d="M68 30 Q 78 7 61 13 Q 55 16 51 20 Z" fill="${C.ginger}"/>`;
  return `<svg viewBox="0 0 96 96" width="118" height="118" aria-hidden="true">
    <defs>
      <linearGradient id="irisGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${C.irisA}"/>
        <stop offset="1" stop-color="${C.irisB}"/>
      </linearGradient>
    </defs>
    <path d="M67 73 q 17 4 15 -12 q -1.5 -8.5 -10.5 -8.5" fill="none" stroke="${C.ginger}" stroke-width="8" stroke-linecap="round"/>
    <ellipse cx="48" cy="73" rx="21" ry="14" fill="${C.cream}"/>
    <ellipse cx="40" cy="82.5" rx="5" ry="3.2" fill="${C.cream}"/>
    <ellipse cx="56" cy="82.5" rx="5" ry="3.2" fill="${C.cream}"/>
    ${ears}
    <path d="M31 27 Q 26 16 35 19 Q 39 21 41 23 Z" fill="${C.inner}" opacity="0.9"/>
    <path d="M65 27 Q 70 16 61 19 Q 57 21 55 23 Z" fill="${C.inner}" opacity="0.9"/>
    <path class="ahoge" d="M47 12 q 3.5 -8 9.5 -6.5 q -5.5 2 -4 8" fill="none" stroke="${C.ginger}" stroke-width="2.6" stroke-linecap="round"/>
    <circle cx="48" cy="41" r="26" fill="${C.cream}"/>
    <g>
      <circle cx="27" cy="21" r="6.5" fill="${C.frill}"/><circle cx="35" cy="16.5" r="7" fill="${C.frill}"/>
      <circle cx="44" cy="14" r="7.5" fill="${C.frill}"/><circle cx="53" cy="14" r="7.5" fill="${C.frill}"/>
      <circle cx="62" cy="16.5" r="7" fill="${C.frill}"/><circle cx="70" cy="21" r="6.5" fill="${C.frill}"/>
      <path d="M25 20 Q 48 8 71 20 L 71 24 Q 48 13 25 24 Z" fill="${C.frill}" stroke="${C.inner}" stroke-width="0.8"/>
    </g>
    <ellipse cx="30.5" cy="49.5" rx="5" ry="2.8" fill="${C.blush}" opacity="0.65"/>
    <ellipse cx="65.5" cy="49.5" rx="5" ry="2.8" fill="${C.blush}" opacity="0.65"/>
    ${eyes}
    <polygon points="46.3,50 49.7,50 48,52.2" fill="${C.nose}"/>
    ${mouth}
    <g stroke="${C.whisker}" stroke-width="1.3" stroke-linecap="round" opacity="0.9">
      <line x1="26" y1="46" x2="14" y2="43"/><line x1="26" y1="50" x2="14" y2="51"/>
      <line x1="70" y1="46" x2="82" y2="43"/><line x1="70" y1="50" x2="82" y2="51"/>
    </g>
    <path d="M28 62.5 q20 9 40 0 l0 5 q-20 9 -40 0 z" fill="${C.collar}"/>
    <circle cx="48" cy="70" r="3.6" fill="${C.bell}" stroke="${C.whisker}" stroke-width="1"/>
    <line x1="46" y1="69.5" x2="50" y2="70.5" stroke="${C.whisker}" stroke-width="1"/>
  </svg>`;
}

function renderCat(mood) {
  $("pet-emoji").innerHTML = catSvg(mood);
}

function renderEmptyStage() {
  $("pet-emoji").innerHTML = catSvg("normal", true);
  $("pet-name").textContent = "NO UNIT";
  $("pet-meta").textContent = "起个名字，领一只回家吧";
  $("bar-hunger").style.width = "0%";
  $("bar-mood").style.width = "0%";
  $("bubble").classList.add("hidden");
  $("growth").classList.add("hidden");
  $("hud-day").textContent = "D0";
  $("hud-persona").textContent = "—";
}

/* ---------- HUD 时钟 ---------- */
function tickClock() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  $("hud-clock").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function renderPet(p) {
  const mood = p.mood > 0.7 ? "happy" : p.mood < 0.35 ? "sad" : "normal";
  renderCat(mood);
  $("pet-name").textContent = p.name;
  $("pet-meta").textContent = `AGE ${p.age_days}D · OPS ${p.interactions}`;
  $("bar-hunger").style.width = `${Math.round(p.hunger * 100)}%`;
  $("bar-mood").style.width = `${Math.round(p.mood * 100)}%`;
  $("hud-day").textContent = `D${p.age_days}`;
  $("hud-persona").textContent = p.persona_id === "none" ? "BLANK" : p.persona_id.toUpperCase();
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
    bubble.classList.remove("streaming");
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
      cell.style.background = `rgba(91, 116, 255, ${0.18 + (1 - t) * 0.82})`;
      cell.title = `L${l.i} · cos ${l.cos}`;
      bars.appendChild(cell);
    }
    $("growth-summary").textContent =
      `平均相似 ${d.mean_cos}（1.0 = 完全没变）· 越低说明这一层被经历改变得越多`;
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
      bubble.classList.remove("hidden");
      bubble.textContent = `🕰️ 已回到 ${s.when}。`;
    }
    await loadSlots();
  } catch (e) { alert(e.message); } finally { busy = false; }
};

/* ---------- 日记 ---------- */
async function loadDiary() {
  if (!activeId) { $("diary-list").innerHTML = ""; return []; }
  const myPet = activeId;
  const { diary } = await api(`/api/pets/${encodeURIComponent(myPet)}/diary`);
  if (activeId !== myPet) return [];
  const box = $("diary-list");
  box.innerHTML = "";
  for (const e of [...diary].reverse()) {
    const row = document.createElement("div");
    row.className = "diary-entry";
    const head = document.createElement("div");
    head.className = "diary-head";
    head.textContent = `${fmtTime(e.t)} · ${e.label ?? ""}`;
    const body = document.createElement("div");
    body.className = "diary-reply";
    body.textContent = e.reply ?? "";
    row.append(head, body);
    box.appendChild(row);
  }
  return diary;
}

/* ---------- 交互（SSE 流式） ---------- */
async function interact(action, text = "") {
  if (!activeId || busy) return;
  busy = true;
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission(); // 首次互动时请求一次通知权限
  }
  document.querySelectorAll("#actions button, #chat-row button").forEach((b) => (b.disabled = true));
  const myPet = activeId; // 生成期间可能切换宠物：回应只属于发起它的猫
  const bubble = $("bubble");
  bubble.classList.remove("hidden");
  bubble.classList.add("streaming"); // 流式光标 ▌
  bubble.textContent = "…";
  let dreamText = null, acc = "";
  // 生成期间切走了宠物就不再写舞台（只刷新列表），避免 A 猫的话出现在 B 猫的气泡里
  const show = (t) => {
    if (activeId !== myPet) return;
    bubble.textContent = t;
    bubble.scrollTop = bubble.scrollHeight; // 限高后自动跟到最新一行
  };
  const withDream = (t) => (dreamText ? `🌙 它刚睡醒，梦到了：${dreamText}\n\n${t}` : t);
  const handleEvent = async (chunk) => {
    const line = chunk.trim();
    if (!line.startsWith("data: ")) return;
    const p = JSON.parse(line.slice(6));
    if (p.error) throw new Error(p.error);
    if (p.dream && p.reply === undefined) {
      dreamText = p.dream;
      show(`🌙 它刚睡醒，梦到了：${p.dream}\n\n`);
    }
    if (p.delta) { acc += p.delta; show(withDream(acc)); }
    if (p.reply !== undefined) {
      if (p.dream) dreamText = p.dream;
      acc = p.reply; // 最终帧（含退化替换文案）以它为准
      show(withDream(acc));
      if (activeId === myPet) {
        renderPet(p);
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
    opt.textContent = p.id === "none" ? "白纸（冷启动）" : `🧬 ${p.name}`;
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
      bubble.classList.remove("hidden");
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

/* ---------- 事件绑定 ---------- */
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

/* ---------- theme（与 stateswap 同款） ---------- */
function applyThemeIcon() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("btn-theme").textContent = dark ? "☀️" : "🌙";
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

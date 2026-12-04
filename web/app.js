"use strict";
// FuelLog front end. All user data is stored in localStorage on this device.

const KEY = "fuellog.v1";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r0 = (n) => Math.round(Number(n) || 0);
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const pad = (n) => String(n).padStart(2, "0");
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const uid = () => Math.random().toString(36).slice(2, 10);

let state = load();
let viewDate = new Date();
let aiOn = false;
let aiModel = "AI";
let foods = [];
let pendingItems = null;

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
function dayItems(k = dateKey(viewDate)) { return (state.days ||= {})[k] ||= []; }
const isToday = () => dateKey(viewDate) === dateKey(new Date());

function toast(msg, ms = 2600) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}

async function api(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error((data && (typeof data.detail === "string" ? data.detail : "Invalid request")) || `Error ${res.status}`);
  return data;
}

function busy(btn, on, label) {
  if (on) { btn.dataset.label = btn.innerHTML; btn.innerHTML = `<span class="spinner"></span>${label || "Thinking…"}`; btn.disabled = true; }
  else { btn.innerHTML = btn.dataset.label; btn.disabled = false; }
}

/* ------------------------------------------------------------------ targets */

const ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, very: 1.725, athlete: 1.9 };
const GOALS = {
  cut: { adj: -0.20, pkg: 2.2, label: "Cut" },
  recomp: { adj: -0.08, pkg: 2.0, label: "Recomp" },
  maintain: { adj: 0, pkg: 1.6, label: "Maintain" },
  leanbulk: { adj: 0.10, pkg: 1.8, label: "Lean bulk" },
  bulk: { adj: 0.15, pkg: 1.8, label: "Bulk" },
};

function computeTargets(p) {
  const w = +p.weight_kg, h = +p.height_cm, a = +p.age;
  const bmr = 10 * w + 6.25 * h - 5 * a + (p.sex === "female" ? -161 : 5);
  const tdee = bmr * (ACTIVITY[p.activity] || 1.55);
  const g = GOALS[p.goal] || GOALS.maintain;
  const kcal = Math.round((tdee * (1 + g.adj)) / 10) * 10;
  const protein = Math.round(w * g.pkg);
  const fat = Math.round(Math.max(0.7 * w, (kcal * 0.25) / 9));
  const carbs = Math.max(50, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, carbs, fat, bmr: Math.round(bmr), tdee: Math.round(tdee), custom: false };
}

/* ------------------------------------------------------------------ onboarding */

let obStep = 0;
function showOnboarding(prefill) {
  $("#main").classList.add("hidden"); $("#onboard").classList.remove("hidden");
  const f = $("#ob-form");
  if (prefill) for (const [k, v] of Object.entries(prefill)) if (f.elements[k]) f.elements[k].value = v;
  const goal = prefill?.goal || "cut";
  f.dataset.goal = goal;
  $$(".choices button").forEach((b) => b.classList.toggle("sel", b.dataset.v === goal));
  obStep = 0; renderObStep();
}
function renderObStep() {
  $$(".ob-step").forEach((s) => s.classList.toggle("hidden", +s.dataset.step !== obStep));
  $$(".steps .dot").forEach((d, i) => d.classList.toggle("on", i <= obStep));
  $("#ob-back").classList.toggle("hidden", obStep === 0);
  $("#ob-next").textContent = obStep === 2 ? "Set my targets" : "Next";
}
$$(".choices button").forEach((b) => b.addEventListener("click", () => {
  $$(".choices button").forEach((x) => x.classList.remove("sel")); b.classList.add("sel");
  $("#ob-form").dataset.goal = b.dataset.v;
}));
$("#ob-back").addEventListener("click", () => { obStep--; renderObStep(); });
$("#ob-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target;
  const step = $(`.ob-step[data-step="${obStep}"]`);
  for (const el of $$("input,select", step)) if (!el.checkValidity()) { el.reportValidity(); return; }
  if (obStep < 2) { obStep++; renderObStep(); return; }
  const v = (n) => f.elements[n].value.trim();
  const profile = {
    name: v("name"), age: +v("age"), sex: v("sex"), height_cm: +v("height_cm"), weight_kg: +v("weight_kg"),
    goal: f.dataset.goal || "maintain", activity: v("activity"), target_kg: v("target_kg") ? +v("target_kg") : null,
    diet: v("diet"), allergies: v("allergies"), wake: v("wake"), bedtime: v("bedtime"), notes: v("notes"),
  };
  state.profile = profile;
  state.targets = computeTargets(profile);
  (state.weights ||= {})[dateKey(new Date())] = profile.weight_kg;
  save();
  startApp();
  toast(`Targets set: ${state.targets.kcal} kcal, ${state.targets.protein} g protein`);
});

/* ------------------------------------------------------------------ main render */

function startApp() {
  $("#onboard").classList.add("hidden"); $("#main").classList.remove("hidden");
  $("#meal-time").value = nowHM();
  $("#meal-type").value = guessMeal(nowHM());
  renderAll();
}

function guessMeal(hm) {
  const h = +hm.split(":")[0];
  return h < 11 ? "Breakfast" : h < 15 ? "Lunch" : h < 19 ? "Snack" : "Dinner";
}

function totals(items) {
  return items.reduce((t, i) => ({ kcal: t.kcal + +i.kcal, protein: t.protein + +i.protein, carbs: t.carbs + +i.carbs, fat: t.fat + +i.fat }),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 });
}

function renderAll() { renderHeader(); renderTotals(); renderLog(); renderPlan(); renderProfile(); }

function renderHeader() {
  const p = state.profile;
  const h = new Date().getHours();
  $("#hello").textContent = `${h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"}, ${p.name.split(" ")[0]}`;
  const k = dateKey(viewDate);
  const yest = new Date(); yest.setDate(yest.getDate() - 1);
  $("#date-label").textContent = isToday() ? "Today" : k === dateKey(yest) ? "Yesterday" :
    viewDate.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  $("#next-day").style.visibility = isToday() ? "hidden" : "visible";
  $("#ai-pill").textContent = aiOn ? "AI on" : "AI off";
  $("#ai-pill").classList.toggle("on", aiOn);
  $("#ai-pill").title = aiOn ? `${aiModel} is estimating macros and planning meals` : "No AI key on the server — using built-in food list";
}

function renderTotals() {
  const t = state.targets, s = totals(dayItems());
  const left = t.kcal - s.kcal;
  $("#kcal-left").textContent = r0(Math.abs(left));
  $("#kcal-sub").textContent = left >= 0 ? "kcal left" : "kcal over";
  const ring = $("#ring-kcal");
  ring.style.strokeDashoffset = 326.7 * (1 - Math.min(1, s.kcal / t.kcal));
  ring.classList.toggle("over", left < 0);
  for (const m of ["protein", "carbs", "fat", "kcal"]) {
    const pct = (s[m] / t[m]) * 100;
    const bar = $(`#b-${m}`);
    bar.style.width = `${Math.min(100, pct)}%`;
    bar.classList.toggle("over", m !== "protein" && pct > 110);
    $(`#m-${m}`).textContent = m === "kcal" ? `${r0(s[m])} / ${t[m]}` : `${r0(s[m])} / ${t[m]} g`;
  }
}

const ORDER = ["Breakfast", "Pre-workout", "Lunch", "Snack", "Post-workout", "Dinner"];
function renderLog() {
  const items = [...dayItems()].sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  if (!items.length) { $("#log").innerHTML = `<div class="empty">Nothing logged ${isToday() ? "yet today" : "this day"}.</div>`; return; }
  const groups = {};
  for (const i of items) (groups[i.meal || "Other"] ||= []).push(i);
  const keys = Object.keys(groups).sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
  $("#log").innerHTML = keys.map((g) => {
    const t = totals(groups[g]);
    return `<div class="meal-group"><h3><span>${esc(g)}</span><span>${r0(t.kcal)} kcal · ${r0(t.protein)} g P</span></h3>
      ${groups[g].map((i) => `<div class="item">
        <div><div class="nm">${esc(i.name)}</div><div class="mac">${esc(i.time)} · P ${r1(i.protein)} · C ${r1(i.carbs)} · F ${r1(i.fat)}</div></div>
        <div class="kc">${r0(i.kcal)} <button class="del" data-del="${i.id}" title="Delete">✕</button></div></div>`).join("")}</div>`;
  }).join("");
}
$("#log").addEventListener("click", (e) => {
  const id = e.target.dataset.del;
  if (!id) return;
  const arr = dayItems();
  arr.splice(arr.findIndex((i) => i.id === id), 1);
  save(); renderTotals(); renderLog();
});

function addItems(list, meal, time) {
  const arr = dayItems();
  for (const i of list) arr.push({ id: uid(), name: i.name, kcal: r0(i.kcal), protein: r1(i.protein), carbs: r1(i.carbs), fat: r1(i.fat), meal, time });
  save(); renderTotals(); renderLog();
  const s = totals(dayItems());
  toast(`Logged. ${r0(state.targets.protein - s.protein)} g protein & ${r0(state.targets.kcal - s.kcal)} kcal to go.`);
}

/* ------------------------------------------------------------------ day navigation */

$("#prev-day").addEventListener("click", () => { viewDate.setDate(viewDate.getDate() - 1); renderAll(); });
$("#next-day").addEventListener("click", () => { if (!isToday()) { viewDate.setDate(viewDate.getDate() + 1); renderAll(); } });

// Roll over to the new day at midnight, even if the tab was left open (unless you were
// looking at an older day on purpose).
let lastToday = dateKey(new Date());
function checkNewDay() {
  const now = dateKey(new Date());
  if (now === lastToday) return;
  const wasOnToday = dateKey(viewDate) === lastToday;
  lastToday = now;
  if (wasOnToday && state.profile) { viewDate = new Date(); renderAll(); }
}
setInterval(checkNewDay, 60_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkNewDay(); });

/* ------------------------------------------------------------------ meal logging */

$("#meal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("#meal-text").value.trim();
  if (!text) { $("#meal-text").focus(); return; }
  const btn = $("#parse-btn");
  busy(btn, true, "Estimating…");
  try {
    const res = await api("/api/parse-meal", { text, profile: state.profile });
    pendingItems = res.items;
    renderPreview(res.note);
  } catch (err) { toast(err.message, 4000); }
  finally { busy(btn, false); }
});

function renderPreview(note) {
  const pv = $("#preview");
  if (!pendingItems || !pendingItems.length) {
    pv.classList.remove("hidden");
    pv.innerHTML = `<p class="muted">${esc(note || "Couldn't recognise any food.")} Try Quick add or Manual.</p>`;
    return;
  }
  const t = totals(pendingItems);
  pv.classList.remove("hidden");
  pv.innerHTML = `<div class="items">
    <div class="pv-item pv-head"><span>Food</span><span>kcal</span><span>P</span><span>C</span><span>F</span><span></span></div>
    ${pendingItems.map((i, n) => `<div class="pv-item" data-n="${n}">
      <input data-f="name" value="${esc(i.name)}${i.quantity && !i.name.includes(i.quantity) ? ` (${esc(i.quantity)})` : ""}">
      <input data-f="kcal" type="number" value="${r0(i.kcal)}"><input data-f="protein" type="number" step="0.1" value="${r1(i.protein)}">
      <input data-f="carbs" type="number" step="0.1" value="${r1(i.carbs)}"><input data-f="fat" type="number" step="0.1" value="${r1(i.fat)}">
      <button class="del" data-rm="${n}" title="Remove">✕</button></div>`).join("")}
    </div>
    <p class="muted small">Total ≈ <b>${r0(t.kcal)} kcal</b>, <b>${r0(t.protein)} g protein</b>. ${esc(note || "")} Edit anything that looks off.</p>
    <div class="row btns"><button class="primary" id="pv-save">Add to log</button><button class="ghost" id="pv-cancel">Cancel</button></div>`;
}
$("#preview").addEventListener("input", (e) => {
  const row = e.target.closest(".pv-item"); const f = e.target.dataset.f;
  if (!row || !f) return;
  pendingItems[+row.dataset.n][f] = f === "name" ? e.target.value : +e.target.value;
  if (f === "name") pendingItems[+row.dataset.n].quantity = "";
});
$("#preview").addEventListener("click", (e) => {
  if (e.target.dataset.rm !== undefined) { pendingItems.splice(+e.target.dataset.rm, 1); renderPreview(); return; }
  if (e.target.id === "pv-cancel") { pendingItems = null; $("#preview").classList.add("hidden"); return; }
  if (e.target.id === "pv-save") {
    const items = pendingItems.map((i) => ({ ...i, name: i.name }));
    addItems(items, $("#meal-type").value, $("#meal-time").value || nowHM());
    pendingItems = null; $("#preview").classList.add("hidden"); $("#meal-text").value = "";
  }
});

/* quick add */
$("#quick-btn").addEventListener("click", async () => {
  if (!foods.length) { try { foods = await api("/api/foods"); } catch (e) { toast(e.message); return; } }
  $("#food-search").value = ""; renderFoods(""); $("#quick-dialog").showModal(); $("#food-search").focus();
});
$("#food-search").addEventListener("input", (e) => renderFoods(e.target.value));
function renderFoods(q) {
  q = q.toLowerCase();
  const list = foods.filter((f) => f.name.toLowerCase().includes(q));
  $("#food-list").innerHTML = list.map((f) => `<div class="food">
    <div><div>${esc(f.name)}</div><div class="mac">${esc(f.serving)} · ${f.kcal} kcal · P ${f.protein} · C ${f.carbs} · F ${f.fat}</div></div>
    <input type="number" min="0.25" step="0.25" value="1" aria-label="servings">
    <button class="primary small" data-food="${esc(f.name)}">Add</button></div>`).join("") || `<div class="empty">No match — use Estimate macros instead.</div>`;
}
$("#food-list").addEventListener("click", (e) => {
  const name = e.target.dataset.food; if (!name) return;
  const f = foods.find((x) => x.name === name);
  const q = +e.target.previousElementSibling.value || 1;
  addItems([{ name: `${f.name}${q !== 1 ? ` ×${q}` : ""}`, kcal: f.kcal * q, protein: f.protein * q, carbs: f.carbs * q, fat: f.fat * q }],
    $("#meal-type").value, $("#meal-time").value || nowHM());
});

/* manual */
$("#manual-btn").addEventListener("click", () => { $("#manual-form").reset(); $("#manual-dialog").showModal(); });
$("#manual-form").addEventListener("submit", (e) => {
  const f = e.target.elements;
  addItems([{ name: f.name.value, kcal: +f.kcal.value, protein: +f.protein.value, carbs: +f.carbs.value, fat: +f.fat.value }],
    $("#meal-type").value, $("#meal-time").value || nowHM());
});
$$("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

/* ------------------------------------------------------------------ suggestions */

function renderPlan() {
  const plan = (state.plans || {})[dateKey(viewDate)];
  $("#suggest-btn").classList.toggle("hidden", !isToday());
  if (!plan) {
    $("#suggestions").innerHTML = isToday()
      ? `Tap <b>Plan my day</b> and I'll tell you what to eat for the rest of today to hit your targets.`
      : `No plan saved for this day.`;
    return;
  }
  $("#suggestions").innerHTML = `<p class="sugg-summary">${esc(plan.summary)}</p>
    ${plan.meals.map((m, n) => `<div class="sugg"><div class="when">${esc(m.when)}</div><div class="t">${esc(m.title)}</div>
      <div class="f">${esc(m.foods)}</div>
      <div class="h-row"><span class="mac">${r0(m.kcal)} kcal · P ${r0(m.protein)} · C ${r0(m.carbs)} · F ${r0(m.fat)}</span>
      ${isToday() ? `<button class="ghost small" data-eat="${n}">I ate this</button>` : ""}</div></div>`).join("")}
    ${plan.tips?.length ? `<ul class="tips">${plan.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
    <p class="muted small">Planned at ${esc(plan.at)}.</p>`;
}
$("#suggest-btn").addEventListener("click", async () => {
  const btn = $("#suggest-btn");
  busy(btn, true, "Planning…");
  try {
    const plan = await api("/api/suggest", {
      profile: state.profile, targets: state.targets, eaten: dayItems(), now: nowHM(), bedtime: state.profile.bedtime || "23:00",
    });
    plan.at = nowHM();
    (state.plans ||= {})[dateKey(viewDate)] = plan; save(); renderPlan();
  } catch (err) { toast(err.message, 4000); }
  finally { busy(btn, false); }
});
$("#suggestions").addEventListener("click", (e) => {
  const n = e.target.dataset.eat; if (n === undefined) return;
  const m = state.plans[dateKey(viewDate)].meals[+n];
  const mealName = /break/i.test(m.when) ? "Breakfast" : /lunch/i.test(m.when) ? "Lunch" : /dinner/i.test(m.when) ? "Dinner" : guessMeal(nowHM());
  addItems([{ name: `${m.title} — ${m.foods}`, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat }], mealName, nowHM());
  e.target.disabled = true; e.target.textContent = "Logged ✓";
});

/* ------------------------------------------------------------------ coach chat */

// Minimal, safe markdown for coach replies: escape first, then bold/italic/bullets.
function md(text) {
  return esc(text)
    .replace(/^[ \t]*[*-][ \t]+/gm, (m) => (m.startsWith(" ") || m.startsWith("\t") ? "&nbsp;&nbsp;&nbsp;◦ " : "• "))
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>")
    .replace(/^#{1,4}\s*(.+)$/gm, "<b>$1</b>");
}
function renderChat() {
  const hist = state.chat || [];
  const el = $("#chat-log");
  el.innerHTML = `<div class="msg assistant">Ask me anything — "what should I eat before gym?", "is my protein too low?", "cheap high-protein veg snacks?"</div>` +
    hist.map((m) => `<div class="msg ${m.role}">${m.role === "assistant" ? md(m.content) : esc(m.content)}</div>`).join("");
  el.scrollTop = el.scrollHeight;
}
$("#chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#chat-text"); const text = input.value.trim(); if (!text) return;
  input.value = "";
  (state.chat ||= []).push({ role: "user", content: text });
  state.chat = state.chat.slice(-40); save(); renderChat();
  const btn = $("#chat-form button"); busy(btn, true, "");
  try {
    const today = state.days?.[dateKey(new Date())] || [];
    const res = await api("/api/chat", { profile: state.profile, targets: state.targets, eaten: today, now: nowHM(), history: state.chat });
    state.chat.push({ role: "assistant", content: res.reply });
  } catch (err) {
    state.chat.pop(); input.value = text; toast(err.message, 4000);
  }
  save(); renderChat(); busy(btn, false);
});

/* ------------------------------------------------------------------ progress */

function lastNDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); out.push(d); }
  return out;
}
function setupCanvas(c) {
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = +c.getAttribute("height");
  c.width = w * dpr; c.height = h * dpr; c.style.height = h + "px";
  const ctx = c.getContext("2d"); ctx.scale(dpr, dpr);
  return { ctx, w, h };
}
function renderProgress() {
  const days = lastNDays(14), t = state.targets;
  const rows = days.map((d) => ({ d, ...totals(state.days?.[dateKey(d)] || []) }));
  const { ctx, w, h } = setupCanvas($("#chart"));
  const padL = 34, padB = 22, max = 150;
  const y = (pct) => (h - padB) - (Math.min(pct, max) / max) * (h - padB - 8);
  ctx.font = "11px system-ui"; ctx.fillStyle = "#8b93a3"; ctx.strokeStyle = "#2a2f3a";
  for (const p of [0, 50, 100, 150]) { ctx.beginPath(); ctx.moveTo(padL, y(p)); ctx.lineTo(w, y(p)); ctx.stroke(); ctx.fillText(p + "%", 2, y(p) + 4); }
  ctx.strokeStyle = "#4ade80"; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(padL, y(100)); ctx.lineTo(w, y(100)); ctx.stroke(); ctx.setLineDash([]);
  const bw = (w - padL) / rows.length;
  rows.forEach((r, i) => {
    const x = padL + i * bw + bw * 0.15, bwi = bw * 0.33;
    if (r.kcal) { ctx.fillStyle = r.kcal > t.kcal * 1.1 ? "#f87171" : "#4ade80"; ctx.fillRect(x, y(r.kcal / t.kcal * 100), bwi, (h - padB) - y(r.kcal / t.kcal * 100)); }
    if (r.protein) { ctx.fillStyle = "#60a5fa"; ctx.fillRect(x + bwi + 2, y(r.protein / t.protein * 100), bwi, (h - padB) - y(r.protein / t.protein * 100)); }
    if (i % 2 === rows.length % 2 || rows.length < 8) { ctx.fillStyle = "#8b93a3"; ctx.fillText(r.d.getDate(), x, h - 6); }
  });
  const logged = rows.filter((r) => r.kcal > 0);
  const avg = (k) => logged.length ? logged.reduce((s, r) => s + r[k], 0) / logged.length : 0;
  const hitP = logged.filter((r) => r.protein >= t.protein * 0.9).length;
  const hasLog = (i) => { const d = new Date(); d.setDate(d.getDate() - i); return (state.days?.[dateKey(d)] || []).length > 0; };
  let streak = 0;
  for (let i = hasLog(0) ? 0 : 1; i < 400 && hasLog(i); i++) streak++;
  $("#stats").innerHTML = `
    <div class="stat"><b>${r0(avg("kcal"))}</b><small>avg kcal / day</small></div>
    <div class="stat"><b>${r0(avg("protein"))} g</b><small>avg protein / day</small></div>
    <div class="stat"><b>${hitP}/${logged.length}</b><small>days protein hit</small></div>
    <div class="stat"><b>${streak} 🔥</b><small>logging streak</small></div>
    <div class="stat"><b>${t.kcal}</b><small>kcal target</small></div>
    <div class="stat"><b>${t.protein} g</b><small>protein target</small></div>`;
  renderWeight();
}
function renderWeight() {
  const entries = Object.entries(state.weights || {}).sort(([a], [b]) => a.localeCompare(b)).slice(-60);
  const { ctx, w, h } = setupCanvas($("#wchart"));
  if (entries.length < 2) {
    ctx.fillStyle = "#8b93a3"; ctx.font = "13px system-ui"; ctx.fillText("Log your weight a few times to see the trend.", 8, h / 2);
  } else {
    const vals = entries.map((e) => e[1]);
    const lo = Math.min(...vals) - 0.5, hi = Math.max(...vals) + 0.5;
    const x = (i) => 34 + (i / (entries.length - 1)) * (w - 44), y = (v) => 10 + (1 - (v - lo) / (hi - lo)) * (h - 30);
    ctx.font = "11px system-ui"; ctx.fillStyle = "#8b93a3";
    ctx.fillText(hi.toFixed(1), 0, 14); ctx.fillText(lo.toFixed(1), 0, h - 20);
    ctx.strokeStyle = "#60a5fa"; ctx.lineWidth = 2; ctx.beginPath();
    entries.forEach(([, v], i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)))); ctx.stroke();
    ctx.fillStyle = "#60a5fa"; entries.forEach(([, v], i) => { ctx.beginPath(); ctx.arc(x(i), y(v), 3, 0, 7); ctx.fill(); });
    ctx.fillStyle = "#8b93a3"; ctx.fillText(entries[0][0].slice(5), 34, h - 4); ctx.fillText(entries.at(-1)[0].slice(5), w - 40, h - 4);
  }
  const first = entries[0], last = entries.at(-1);
  let note = "";
  if (first && last && first !== last) {
    const diff = last[1] - first[1];
    const weeks = Math.max(1, (new Date(last[0]) - new Date(first[0])) / 6048e5);
    note = `${diff >= 0 ? "+" : ""}${diff.toFixed(1)} kg since ${first[0]} (${(diff / weeks).toFixed(2)} kg/week).`;
    const g = state.profile.goal;
    if (g === "cut" && diff / weeks > -0.2 && weeks >= 2) note += " Fat loss is slow — consider dropping ~150 kcal.";
    if ((g === "bulk" || g === "leanbulk") && diff / weeks < 0.1 && weeks >= 2) note += " Gain is slow — consider adding ~150 kcal.";
  }
  if (state.profile.target_kg && last) note += ` Target: ${state.profile.target_kg} kg (${(state.profile.target_kg - last[1]).toFixed(1)} kg to go).`;
  $("#weight-note").textContent = note;
}
$("#weight-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = +$("#weight-in").value; if (!v || v < 30 || v > 250) { toast("Enter a weight in kg"); return; }
  (state.weights ||= {})[dateKey(new Date())] = v;
  state.profile.weight_kg = v;
  if (!state.targets.custom) state.targets = computeTargets(state.profile);
  save(); $("#weight-in").value = ""; renderProgress(); renderTotals(); renderProfile();
  toast("Weight saved" + (state.targets.custom ? "" : " — targets updated"));
});

/* ------------------------------------------------------------------ profile */

const LABELS = { sedentary: "Sedentary", light: "Light", moderate: "Moderate", very: "Very active", athlete: "Athlete",
  nonveg: "Non-veg", egg: "Eggetarian", veg: "Vegetarian", vegan: "Vegan" };
function renderProfile() {
  const p = state.profile, t = state.targets;
  const f = $("#target-form").elements;
  for (const k of ["kcal", "protein", "carbs", "fat"]) f[k].value = t[k];
  const calc = computeTargets(p);
  $("#target-explain").innerHTML = `<p>BMR ≈ <b>${calc.bmr}</b> kcal, maintenance ≈ <b>${calc.tdee}</b> kcal.
    Goal <b>${esc(GOALS[p.goal]?.label)}</b> → ${calc.kcal} kcal and ${GOALS[p.goal]?.pkg} g protein per kg.
    ${t.custom ? "<br><b>You're using custom targets.</b>" : ""}</p>`;
  $("#profile-view").innerHTML = `<div class="kv">
    <span>Name</span><span>${esc(p.name)}</span><span>Age / sex</span><span>${p.age} · ${esc(p.sex)}</span>
    <span>Height / weight</span><span>${p.height_cm} cm · ${p.weight_kg} kg</span>
    <span>Goal</span><span>${esc(GOALS[p.goal]?.label)}${p.target_kg ? ` → ${p.target_kg} kg` : ""}</span>
    <span>Activity</span><span>${esc(LABELS[p.activity])}</span><span>Diet</span><span>${esc(LABELS[p.diet])}</span>
    <span>Avoid</span><span>${esc(p.allergies || "—")}</span><span>Day</span><span>${esc(p.wake || "?")} – ${esc(p.bedtime || "?")}</span>
    <span>Notes</span><span>${esc(p.notes || "—")}</span></div>`;
}
$("#target-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target.elements;
  state.targets = { ...state.targets, kcal: +f.kcal.value, protein: +f.protein.value, carbs: +f.carbs.value, fat: +f.fat.value, custom: true };
  save(); renderAll(); toast("Custom targets saved");
});
$("#recalc").addEventListener("click", () => { state.targets = computeTargets(state.profile); save(); renderAll(); toast("Targets recalculated"); });
$("#edit-profile").addEventListener("click", () => showOnboarding(state.profile));
$("#export").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: "application/json" }));
  a.download = `fuellog-${dateKey(new Date())}.json`; a.click();
});
$("#import").addEventListener("change", async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.profile || !data.targets) throw new Error();
    if (!confirm("Replace the data on this device with the imported file?")) return;
    state = data; save(); viewDate = new Date(); startApp(); toast("Imported");
  } catch { toast("That doesn't look like a FuelLog export"); }
  e.target.value = "";
});
$("#reset").addEventListener("click", () => {
  if (!confirm("Delete your profile and every logged meal on this device?")) return;
  localStorage.removeItem(KEY); state = {}; showOnboarding();
});

/* ------------------------------------------------------------------ tabs + boot */

$$(".tabs button").forEach((b) => b.addEventListener("click", () => {
  $$(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  $$(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== `tab-${b.dataset.tab}`));
  if (b.dataset.tab === "progress") renderProgress();
  if (b.dataset.tab === "coach") renderChat();
  window.scrollTo(0, 0);
}));
window.addEventListener("resize", () => { if (!$("#tab-progress").classList.contains("hidden")) renderProgress(); });

(async function boot() {
  try { const c = await api("/api/config"); aiOn = c.ai; aiModel = c.model || "AI"; } catch { aiOn = false; }
  if (state.profile && state.targets) startApp(); else showOnboarding();
})();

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

// Every change is time-stamped per day (and for the profile) so cloud sync can tell
// which copy is newer. See sync.js.
const EMPTY_DAY = JSON.stringify({ items: [], plan: null });
function snapshotKeys(st) {
  const out = { meta: JSON.stringify({ profile: st.profile || null, targets: st.targets || null, weights: st.weights || {}, chat: st.chat || [] }) };
  for (const d of new Set([...Object.keys(st.days || {}), ...Object.keys(st.plans || {})])) {
    out["d:" + d] = JSON.stringify({ items: st.days?.[d] || [], plan: st.plans?.[d] || null });
  }
  return out;
}
let lastKeys = snapshotKeys(state);
function save() {
  const cur = snapshotKeys(state), now = Date.now();
  state.stamps ||= {};
  for (const [k, v] of Object.entries(cur)) {
    if (v === lastKeys[k] || (lastKeys[k] === undefined && v === EMPTY_DAY)) continue;
    state.stamps[k] = now;
  }
  lastKeys = cur;
  localStorage.setItem(KEY, JSON.stringify(state));
  window.FuelSync?.push();
}

// Used by sync.js to apply data that arrived from another device.
window.FuelApp = {
  state: () => state,
  toast: (m, ms) => toast(m, ms),
  applyRemote(fn) {
    fn(state);
    lastKeys = snapshotKeys(state);
    localStorage.setItem(KEY, JSON.stringify(state));
    if (!state.profile) return;
    if ($("#main").classList.contains("hidden")) { startApp(); return; }
    renderAll();
    if (!$("#tab-progress").classList.contains("hidden")) renderProgress();
    if (!$("#tab-coach").classList.contains("hidden")) renderChat();
  },
};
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
  $("#ob-next").textContent = obStep === 2 ? "Set my targets" : "Continue";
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
  const k = dateKey(viewDate);
  const yest = new Date(); yest.setDate(yest.getDate() - 1);
  const long = viewDate.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  $("#date-label").textContent = isToday() ? "Today" : k === dateKey(yest) ? "Yesterday" : long;
  $("#hello").textContent = isToday()
    ? `${long} · ${h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"}, ${p.name.split(" ")[0]}`
    : (k === dateKey(yest) ? long : "Past day");
  $("#next-day").style.visibility = isToday() ? "hidden" : "visible";
  const pill = $("#ai-pill");
  $("span", pill).textContent = aiOn ? "AI ready" : "Offline mode";
  pill.classList.toggle("on", aiOn);
  pill.title = aiOn ? `${aiModel} estimates meals and plans your day` : "No AI key on the server; using the built-in food list";
}

const fmt = (n) => r0(n).toLocaleString("en-IN");
function renderTotals() {
  const t = state.targets, s = totals(dayItems());
  const left = t.kcal - s.kcal;
  $("#kcal-left").textContent = fmt(Math.abs(left));
  $("#kcal-left").classList.toggle("over", left < 0);
  $("#kcal-sub").textContent = left >= 0 ? "Calories remaining" : "Calories over target";
  $("#m-kcal").textContent = `${fmt(s.kcal)} eaten of ${fmt(t.kcal)}`;
  const kb = $("#b-kcal");
  kb.style.width = `${Math.min(100, (s.kcal / t.kcal) * 100)}%`;
  kb.classList.toggle("over", left < 0);
  for (const m of ["protein", "carbs", "fat"]) {
    const pct = (s[m] / t[m]) * 100;
    const bar = $(`#b-${m}`);
    bar.style.width = `${Math.min(100, pct)}%`;
    bar.classList.toggle("over", m !== "protein" && pct > 110);
    $(`#m-${m}`).innerHTML = `<b>${r0(s[m])}</b> / ${t[m]} g`;
  }
}

const ORDER = ["Breakfast", "Pre-workout", "Lunch", "Snack", "Post-workout", "Dinner"];
function renderLog() {
  const items = [...dayItems()].sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  if (!items.length) { $("#log").innerHTML = `<div class="empty">${isToday() ? "Nothing yet. Meals you log will show up here." : "Nothing was logged on this day."}</div>`; return; }
  const groups = {};
  for (const i of items) (groups[i.meal || "Other"] ||= []).push(i);
  const keys = Object.keys(groups).sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
  $("#log").innerHTML = keys.map((g) => {
    const t = totals(groups[g]);
    return `<div class="meal-group"><h3><span>${esc(g)}</span><span>${fmt(t.kcal)} kcal · ${r0(t.protein)} g protein</span></h3>
      ${groups[g].map((i) => `<div class="item">
        <div><div class="nm">${esc(i.name)}</div><div class="mac">${esc(i.time)} · ${r1(i.protein)}P · ${r1(i.carbs)}C · ${r1(i.fat)}F</div></div>
        <div class="kc">${fmt(i.kcal)}<small>kcal</small><button class="del" data-del="${i.id}" aria-label="Delete"><svg><use href="#i-x"/></svg></button></div></div>`).join("")}</div>`;
  }).join("");
}
$("#log").addEventListener("click", (e) => {
  const id = e.target.closest("[data-del]")?.dataset.del;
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
    pv.innerHTML = `<p class="note">${esc(note || "Couldn't recognise any food.")} Try the food list or enter it manually.</p>`;
    return;
  }
  const t = totals(pendingItems);
  pv.classList.remove("hidden");
  pv.innerHTML = `<div class="pv-table">
    <div class="pv-item pv-head"><span>Item</span><span>kcal</span><span>P</span><span>C</span><span>F</span><span></span></div>
    ${pendingItems.map((i, n) => `<div class="pv-item" data-n="${n}">
      <input data-f="name" value="${esc(i.name)}${i.quantity && !i.name.includes(i.quantity) ? ` (${esc(i.quantity)})` : ""}">
      <input data-f="kcal" type="number" value="${r0(i.kcal)}"><input data-f="protein" type="number" step="0.1" value="${r1(i.protein)}">
      <input data-f="carbs" type="number" step="0.1" value="${r1(i.carbs)}"><input data-f="fat" type="number" step="0.1" value="${r1(i.fat)}">
      <button type="button" class="del" data-rm="${n}" aria-label="Remove"><svg><use href="#i-x"/></svg></button></div>`).join("")}
    </div>
    <div class="pv-total">
      <p class="note">About <b>${fmt(t.kcal)} kcal</b> and <b>${r0(t.protein)} g protein</b>. ${esc(note || "")} Adjust anything that looks off.</p>
      <div class="actions"><button class="btn" id="pv-cancel">Discard</button><button class="btn btn-primary" id="pv-save">Add to log</button></div>
    </div>`;
}
$("#preview").addEventListener("input", (e) => {
  const row = e.target.closest(".pv-item"); const f = e.target.dataset.f;
  if (!row || !f) return;
  pendingItems[+row.dataset.n][f] = f === "name" ? e.target.value : +e.target.value;
  if (f === "name") pendingItems[+row.dataset.n].quantity = "";
});
$("#preview").addEventListener("click", (e) => {
  const rm = e.target.closest("[data-rm]");
  if (rm) { pendingItems.splice(+rm.dataset.rm, 1); renderPreview(); return; }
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
    <div><div class="nm">${esc(f.name)}</div><div class="mac">${esc(f.serving)} · ${f.kcal} kcal · ${f.protein}P · ${f.carbs}C · ${f.fat}F</div></div>
    <input type="number" min="0.25" step="0.25" value="1" aria-label="Servings">
    <button class="btn btn-sm" data-food="${esc(f.name)}">Add</button></div>`).join("") || `<div class="empty">No match. Describe it in the meal box and tap Estimate instead.</div>`;
}
$("#food-list").addEventListener("click", (e) => {
  const name = e.target.dataset.food; if (!name) return;
  const f = foods.find((x) => x.name === name);
  const q = +e.target.closest(".food").querySelector("input").value || 1;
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
  if (plan) $("#suggest-btn").textContent = "Re-plan";
  else $("#suggest-btn").textContent = "Plan my day";
  if (!plan) {
    $("#suggestions").innerHTML = `<p class="note">${isToday()
      ? "Get meal suggestions for the rest of today, based on what you've eaten and what's left of your targets."
      : "No plan was made for this day."}</p>`;
    return;
  }
  $("#suggestions").innerHTML = `<p class="plan-summary">${esc(plan.summary)}</p>
    <div class="plan-list">${plan.meals.map((m, n) => `<div class="sugg"><div class="when">${esc(m.when)}</div>
      <div><div class="t">${esc(m.title)}</div><div class="f">${esc(m.foods)}</div>
      <div class="mac">${fmt(m.kcal)} kcal · ${r0(m.protein)}P · ${r0(m.carbs)}C · ${r0(m.fat)}F</div></div>
      ${isToday() ? `<button class="btn btn-sm" data-eat="${n}">I ate this</button>` : "<span></span>"}</div>`).join("")}</div>
    ${plan.tips?.length ? `<ul class="tips">${plan.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
    <p class="plan-foot">Planned at ${esc(plan.at)}</p>`;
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
  const b = e.target.closest("[data-eat]"); if (!b) return;
  const n = b.dataset.eat;
  const m = state.plans[dateKey(viewDate)].meals[+n];
  const mealName = /break/i.test(m.when) ? "Breakfast" : /lunch/i.test(m.when) ? "Lunch" : /dinner/i.test(m.when) ? "Dinner" : guessMeal(nowHM());
  addItems([{ name: `${m.title} — ${m.foods}`, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat }], mealName, nowHM());
  b.disabled = true; b.textContent = "Logged"; b.classList.add("done");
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
  el.innerHTML = (hist.length ? "" : `<div class="msg assistant hint">Try “What should I eat before the gym?”, “Is my protein too low today?” or “Cheap high-protein veg snacks?”</div>`) +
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
  const w = c.clientWidth, h = +(c.dataset.h ||= c.getAttribute("height"));
  c.width = w * dpr; c.height = h * dpr; c.style.height = h + "px";
  const ctx = c.getContext("2d"); ctx.scale(dpr, dpr);
  return { ctx, w, h };
}
function palette() {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  return {
    font: getComputedStyle(document.body).fontFamily, line: v("--line"), text: v("--text"), text3: v("--text-3"),
    surface: v("--surface"), danger: v("--danger"), protein: v("--protein"),
    kcalBar: dark ? "#5a5a5e" : "#c9c9c3", proteinFade: dark ? "rgba(79,179,147,.18)" : "rgba(31,111,92,.10)",
  };
}
function renderProgress() {
  const days = lastNDays(14), t = state.targets;
  const rows = days.map((d) => ({ d, ...totals(state.days?.[dateKey(d)] || []) }));
  const { ctx, w, h } = setupCanvas($("#chart"));
  const C = palette();
  const padL = 36, padB = 24, top = 10, max = 150;
  const y = (pct) => (h - padB) - (Math.min(pct, max) / max) * (h - padB - top);
  ctx.font = `11px ${C.font}`; ctx.textBaseline = "middle"; ctx.lineWidth = 1;
  for (const p of [0, 50, 100, 150]) {
    ctx.strokeStyle = C.line; ctx.beginPath(); ctx.moveTo(padL, Math.round(y(p)) + 0.5); ctx.lineTo(w, Math.round(y(p)) + 0.5); ctx.stroke();
    ctx.fillStyle = C.text3; ctx.fillText(p + "%", 0, y(p));
  }
  ctx.strokeStyle = C.text3; ctx.setLineDash([3, 3]); ctx.beginPath();
  ctx.moveTo(padL, Math.round(y(100)) + 0.5); ctx.lineTo(w, Math.round(y(100)) + 0.5); ctx.stroke(); ctx.setLineDash([]);
  const bw = (w - padL) / rows.length, bar = Math.max(3, Math.min(10, bw * 0.26)), gap = 2;
  const drawBar = (x, pct, color) => {
    const yy = y(pct), hh = (h - padB) - yy; if (hh <= 0) return;
    ctx.fillStyle = color; ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, yy, bar, hh, [Math.min(3, bar / 2), Math.min(3, bar / 2), 0, 0]); else ctx.rect(x, yy, bar, hh);
    ctx.fill();
  };
  ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  rows.forEach((r, i) => {
    const cx = padL + i * bw + bw / 2, x0 = cx - bar - gap / 2;
    if (r.kcal) drawBar(x0, (r.kcal / t.kcal) * 100, r.kcal > t.kcal * 1.1 ? C.danger : C.kcalBar);
    if (r.protein) drawBar(cx + gap / 2, (r.protein / t.protein) * 100, C.protein);
    const today = i === rows.length - 1;
    if (today || i % 2 === (rows.length - 1) % 2) { ctx.fillStyle = today ? C.text : C.text3; ctx.fillText(r.d.getDate(), cx, h - 6); }
  });
  ctx.textAlign = "left";
  const logged = rows.filter((r) => r.kcal > 0);
  const avg = (k) => logged.length ? logged.reduce((s, r) => s + r[k], 0) / logged.length : 0;
  const hitP = logged.filter((r) => r.protein >= t.protein * 0.9).length;
  const hasLog = (i) => { const d = new Date(); d.setDate(d.getDate() - i); return (state.days?.[dateKey(d)] || []).length > 0; };
  let streak = 0;
  for (let i = hasLog(0) ? 0 : 1; i < 400 && hasLog(i); i++) streak++;
  $("#stats").innerHTML = `
    <div class="stat"><b>${fmt(avg("kcal"))}</b><small>avg calories</small></div>
    <div class="stat"><b>${r0(avg("protein"))} g</b><small>avg protein</small></div>
    <div class="stat"><b>${hitP}/${logged.length}</b><small>protein days</small></div>
    <div class="stat"><b>${streak} ${streak === 1 ? "day" : "days"}</b><small>streak</small></div>
    <div class="stat"><b>${fmt(t.kcal)}</b><small>kcal target</small></div>
    <div class="stat"><b>${t.protein} g</b><small>protein target</small></div>`;
  renderWeight();
}
function renderWeight() {
  const entries = Object.entries(state.weights || {}).sort(([a], [b]) => a.localeCompare(b)).slice(-60);
  const { ctx, w, h } = setupCanvas($("#wchart"));
  const C = palette();
  ctx.font = `12px ${C.font}`;
  if (entries.length < 2) {
    ctx.fillStyle = C.text3; ctx.textAlign = "center"; ctx.fillText("Log your weight on a few days to see the trend.", w / 2, h / 2); ctx.textAlign = "left";
  } else {
    const vals = entries.map((e) => e[1]);
    const lo = Math.floor(Math.min(...vals) - 0.5), hi = Math.ceil(Math.max(...vals) + 0.5);
    const padL = 36, padB = 22, top = 8;
    const x = (i) => padL + 6 + (i / (entries.length - 1)) * (w - padL - 12), y = (v) => top + (1 - (v - lo) / (hi - lo)) * (h - padB - top);
    ctx.font = `11px ${C.font}`; ctx.textBaseline = "middle"; ctx.lineWidth = 1;
    for (const v of [lo, (lo + hi) / 2, hi]) {
      ctx.strokeStyle = C.line; ctx.beginPath(); ctx.moveTo(padL, Math.round(y(v)) + 0.5); ctx.lineTo(w, Math.round(y(v)) + 0.5); ctx.stroke();
      ctx.fillStyle = C.text3; ctx.fillText(v.toFixed(v % 1 ? 1 : 0), 0, y(v));
    }
    const grad = ctx.createLinearGradient(0, top, 0, h - padB);
    grad.addColorStop(0, C.proteinFade); grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.beginPath(); entries.forEach(([, v], i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
    ctx.lineTo(x(entries.length - 1), h - padB); ctx.lineTo(x(0), h - padB); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = C.protein; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.beginPath();
    entries.forEach(([, v], i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)))); ctx.stroke();
    const lx = x(entries.length - 1), ly = y(vals.at(-1));
    ctx.fillStyle = C.surface; ctx.beginPath(); ctx.arc(lx, ly, 4.5, 0, 7); ctx.fill();
    ctx.strokeStyle = C.protein; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(lx, ly, 4.5, 0, 7); ctx.stroke();
    const d = (k) => new Date(k + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
    ctx.fillStyle = C.text3; ctx.textBaseline = "alphabetic";
    ctx.fillText(d(entries[0][0]), padL, h - 4); ctx.textAlign = "right"; ctx.fillText(d(entries.at(-1)[0]), w, h - 4); ctx.textAlign = "left";
  }
  const first = entries[0], last = entries.at(-1);
  let note = "";
  if (first && last && first !== last) {
    const diff = last[1] - first[1];
    const weeks = Math.max(1, (new Date(last[0]) - new Date(first[0])) / 6048e5);
    const since = new Date(first[0] + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
    note = `${diff >= 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)} kg since ${since}, about ${Math.abs(diff / weeks).toFixed(2)} kg a week.`;
    const g = state.profile.goal;
    if (g === "cut" && diff / weeks > -0.2 && weeks >= 2) note += " Fat loss is slow. Consider eating about 150 kcal less.";
    if ((g === "bulk" || g === "leanbulk") && diff / weeks < 0.1 && weeks >= 2) note += " Gain is slow. Consider eating about 150 kcal more.";
  }
  if (state.profile.target_kg && last) note += ` ${Math.abs(state.profile.target_kg - last[1]).toFixed(1)} kg to go to your ${state.profile.target_kg} kg target.`;
  $("#weight-note").textContent = note;
}
$("#weight-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = +$("#weight-in").value; if (!v || v < 30 || v > 250) { toast("Enter a weight in kg"); return; }
  (state.weights ||= {})[dateKey(new Date())] = v;
  state.profile.weight_kg = v;
  if (!state.targets.custom) state.targets = computeTargets(state.profile);
  save(); $("#weight-in").value = ""; renderProgress(); renderTotals(); renderProfile();
  toast("Weight saved" + (state.targets.custom ? "" : ". Targets updated."));
});

/* ------------------------------------------------------------------ profile */

const LABELS = { sedentary: "Sedentary", light: "Light", moderate: "Moderate", very: "Very active", athlete: "Athlete",
  nonveg: "Non-veg", egg: "Eggetarian", veg: "Vegetarian", vegan: "Vegan" };
function renderProfile() {
  const p = state.profile, t = state.targets;
  const f = $("#target-form").elements;
  for (const k of ["kcal", "protein", "carbs", "fat"]) f[k].value = t[k];
  const calc = computeTargets(p);
  $("#target-explain").innerHTML = `You burn about <b>${fmt(calc.tdee)} kcal</b> a day (${fmt(calc.bmr)} at rest).
    For a ${esc(GOALS[p.goal]?.label.toLowerCase())} that means <b>${fmt(calc.kcal)} kcal</b> and ${GOALS[p.goal]?.pkg} g protein per kg of bodyweight.
    ${t.custom ? " You're using custom targets." : ""}`;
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
$("#reset").addEventListener("click", async () => {
  const synced = !!window.FuelSync?.user;
  if (!confirm(synced
    ? "Delete your profile and every logged meal on all your signed-in devices? This can't be undone."
    : "Delete your profile and every logged meal on this device?")) return;
  if (synced) {
    try { await window.FuelSync.deleteCloud(); } catch (e) { toast("Couldn't delete the cloud copy. Check your connection."); return; }
  }
  localStorage.removeItem(KEY); state = {}; lastKeys = snapshotKeys(state); showOnboarding();
});

/* ------------------------------------------------------------------ account + sync */

const GOOGLE_G = `<svg viewBox="0 0 48 48" aria-hidden="true" style="stroke:none"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.8 6.1C12.3 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v8.5h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.5 5.8c4.4-4 6.8-10 6.8-16.7z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.3.8-4.7l-7.8-6.1C1 16.5 0 20.1 0 24s1 7.5 2.6 10.8l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.7-4.1-13.6-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z"/></svg>`;

function renderSync(S = window.FuelSync) {
  const on = !!S?.enabled;
  $("#sync-card").classList.toggle("hidden", !on);
  $("#ob-signin").classList.toggle("hidden", !on || !!S?.user);
  if (!on) return;
  const status = { syncing: "Syncing…", synced: "Synced", error: "Not synced", off: "" }[S.status] || "";
  if (S.user) {
    const u = S.user;
    $("#sync-body").innerHTML = `<div class="account">
        ${u.photoURL ? `<img src="${esc(u.photoURL)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar">${esc((u.displayName || u.email || "?")[0])}</span>`}
        <div class="account-text"><div>${esc(u.displayName || "Signed in")}</div><div class="note">${esc(u.email || "")}</div></div>
        <span class="sync-state ${esc(S.status)}"><i></i>${status}</span>
      </div>
      ${S.error ? `<p class="note warn">${esc(S.error)}</p>` : `<p class="note">Your meals, weight and profile are the same on every device where you sign in with this account.</p>`}
      <div class="actions"><button class="btn" id="sign-out">Sign out</button></div>`;
  } else {
    $("#sync-body").innerHTML = `<p class="note">Sign in to keep your log the same on your phone and laptop. Your data is backed up and only you can see it.</p>
      ${S.error ? `<p class="note warn">${esc(S.error)}</p>` : ""}
      <div class="actions"><button class="btn btn-google" data-signin>${GOOGLE_G}Continue with Google</button></div>`;
  }
}
document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-signin]")) { window.FuelSync?.signIn(); return; }
  if (e.target.closest("#sign-out")) {
    await window.FuelSync?.signOut();
    toast("Signed out. Your data stays on this device.");
  }
});
function hookSync() {
  if (!window.FuelSync) return false;
  window.FuelSync.onChange((S) => renderSync(S));
  renderSync();
  return true;
}
if (!hookSync()) window.addEventListener("DOMContentLoaded", hookSync, { once: true });

/* ------------------------------------------------------------------ tabs + boot */

$$(".tabs button").forEach((b) => b.addEventListener("click", () => {
  $$(".tabs button").forEach((x) => x.classList.toggle("on", x.dataset.tab === b.dataset.tab));
  $$(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== `tab-${b.dataset.tab}`));
  if (b.dataset.tab === "progress") renderProgress();
  if (b.dataset.tab === "coach") renderChat();
  window.scrollTo(0, 0);
}));
const redrawCharts = () => { if (state.profile && !$("#tab-progress").classList.contains("hidden")) renderProgress(); };
window.addEventListener("resize", redrawCharts);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redrawCharts);

(async function boot() {
  try { const c = await api("/api/config"); aiOn = c.ai; aiModel = c.model || "AI"; } catch { aiOn = false; }
  if (state.profile && state.targets) startApp(); else showOnboarding();
})();

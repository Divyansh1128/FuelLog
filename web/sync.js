// Optional cloud sync: sign in with Google, data lives in Firebase (Firestore) under
// users/{uid}. The browser copy stays the main one, so the app keeps working offline;
// each day and the profile carry an "updated at" time and the newer copy wins.
//
// Layout:  users/{uid}            { profile, targets, weights, chat, updatedAt }
//          users/{uid}/days/{date} { items, plan, updatedAt }

const FB = "https://www.gstatic.com/firebasejs/13.4.0/";

const Sync = (window.FuelSync = {
  enabled: false, // Firebase is configured
  user: null, // signed-in Firebase user
  status: "off", // off | syncing | synced | error
  error: "",
  signIn, signOut, push, deleteCloud,
  onChange(fn) { listeners.add(fn); },
});

const listeners = new Set();
const emit = () => listeners.forEach((fn) => { try { fn(Sync); } catch (e) { console.error(e); } });

let A, F, auth, db, userRef = null;
let unsubs = [];
let remoteJSON = {}; // key -> JSON of what Firestore currently holds
let pushTimer = null;

const App = () => window.FuelApp;

async function init() {
  const cfg = window.FIREBASE_CONFIG;
  if (!cfg || !cfg.apiKey) return;
  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(FB + "firebase-app.js"), import(FB + "firebase-auth.js"), import(FB + "firebase-firestore.js"),
    ]);
    A = authMod; F = fsMod;
    const app = appMod.initializeApp(cfg);
    auth = A.getAuth(app);
    db = F.getFirestore(app);
    if (cfg.emulator) { // local testing only
      A.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
      F.connectFirestoreEmulator(db, "127.0.0.1", 8080);
      // Test hook: sign in with a fake Google account (the emulator accepts unsigned tokens).
      Sync._testSignIn = (email) => A.signInWithCredential(auth,
        A.GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true, name: email.split("@")[0] })));
    }
  } catch (e) {
    console.error("Sync unavailable", e);
    return;
  }
  Sync.enabled = true;
  emit();
  A.getRedirectResult(auth).catch((e) => fail(e));
  A.onAuthStateChanged(auth, (u) => {
    stop();
    Sync.user = u;
    if (u) start(u).catch(fail);
    else { Sync.status = "off"; emit(); }
  });
}

function fail(e) {
  console.error("Sync error", e);
  Sync.status = "error";
  Sync.error = friendly(e);
  emit();
}

function friendly(e) {
  const c = e?.code || "";
  if (c.includes("unauthorized-domain")) return "This website isn't allowed to sign in yet (add it under Firebase → Authentication → Settings → Authorized domains).";
  if (c.includes("popup-closed") || c.includes("cancelled-popup")) return "";
  if (c.includes("permission-denied")) return "The database refused access. Check the Firestore security rules.";
  if (c.includes("network") || c.includes("unavailable")) return "You're offline. Changes will sync when you're back online.";
  return e?.message || "Sync failed.";
}

async function signIn() {
  if (!auth) return;
  const provider = new A.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await A.signInWithPopup(auth, provider);
  } catch (e) {
    if (String(e?.code).includes("popup-blocked")) return A.signInWithRedirect(auth, provider);
    const msg = friendly(e);
    if (msg) { Sync.error = msg; emit(); App()?.toast(msg, 5000); }
  }
}

async function signOut() {
  if (!auth) return;
  stop();
  await A.signOut(auth);
}

function stop() {
  unsubs.forEach((u) => u());
  unsubs = [];
  userRef = null;
  remoteJSON = {};
  clearTimeout(pushTimer);
}

/* ------------------------------------------------------------------ data shapes */

const metaOf = (o) => ({ profile: o?.profile || null, targets: o?.targets || null, weights: o?.weights || {}, chat: o?.chat || [] });
const dayOf = (o) => ({ items: o?.items || [], plan: o?.plan || null });
const isEmptyDay = (d) => !d.items.length && !d.plan;

/* ------------------------------------------------------------------ first load + merge */

async function start(u) {
  Sync.status = "syncing"; Sync.error = ""; emit();
  userRef = F.doc(db, "users", u.uid);
  const [metaSnap, daysSnap] = await Promise.all([F.getDoc(userRef), F.getDocs(F.collection(userRef, "days"))]);
  const remote = { meta: metaSnap.exists() ? metaSnap.data() : null, days: {} };
  daysSnap.forEach((d) => { remote.days[d.id] = d.data(); });

  remoteJSON = {};
  if (remote.meta) remoteJSON.meta = JSON.stringify(metaOf(remote.meta));
  for (const [d, v] of Object.entries(remote.days)) remoteJSON["d:" + d] = JSON.stringify(dayOf(v));

  App().applyRemote((st) => merge(st, remote, u.uid));
  await pushNow();
  listen();
  Sync.status = "synced"; emit();
}

function merge(st, remote, uid) {
  const first = st.syncUid !== uid; // first time this browser syncs with this account
  const stamps = (st.stamps ||= {});
  const now = Date.now();

  // Profile, targets, weights, chat: the newer copy wins. On a first sync, weights are combined.
  const rm = remote.meta;
  if (rm) {
    const localAt = stamps.meta || 0, remoteAt = rm.updatedAt || 0;
    const takeRemote = !st.profile || (rm.profile && remoteAt >= localAt);
    const localWeights = st.weights || {};
    if (takeRemote) {
      Object.assign(st, metaOf(rm));
      stamps.meta = remoteAt;
    }
    if (first && Object.keys(localWeights).some((k) => !(k in (st.weights || {})))) {
      st.weights = { ...localWeights, ...(st.weights || {}) };
      stamps.meta = now;
    }
  }

  // Days: the newer copy wins. On a first sync both copies are combined so nothing is lost.
  st.days ||= {}; st.plans ||= {};
  const dates = new Set([...Object.keys(st.days), ...Object.keys(st.plans), ...Object.keys(remote.days)]);
  for (const d of dates) {
    const r = remote.days[d];
    if (!r) continue;
    const local = dayOf({ items: st.days[d], plan: st.plans[d] });
    const k = "d:" + d, localAt = stamps[k] || 0, remoteAt = r.updatedAt || 0;
    if (isEmptyDay(local) || (!first && remoteAt >= localAt)) {
      setDay(st, d, dayOf(r)); stamps[k] = remoteAt;
    } else if (first) {
      const ids = new Set(local.items.map((i) => i.id));
      const items = [...local.items, ...(r.items || []).filter((i) => !ids.has(i.id))];
      const plan = remoteAt > localAt ? r.plan || local.plan : local.plan || r.plan;
      setDay(st, d, { items, plan }); stamps[k] = now;
    }
  }
  st.syncUid = uid;
}

function setDay(st, d, day) {
  st.days[d] = day.items || [];
  if (day.plan) st.plans[d] = day.plan; else delete st.plans[d];
}

/* ------------------------------------------------------------------ live updates from other devices */

function listen() {
  unsubs.push(F.onSnapshot(userRef, (snap) => {
    if (snap.metadata.hasPendingWrites || !snap.exists()) return;
    const data = snap.data(), json = JSON.stringify(metaOf(data));
    remoteJSON.meta = json;
    App().applyRemote((st) => {
      if ((data.updatedAt || 0) > (st.stamps?.meta || 0) && data.profile) {
        Object.assign(st, metaOf(data)); (st.stamps ||= {}).meta = data.updatedAt;
      }
    });
  }, fail));

  unsubs.push(F.onSnapshot(F.collection(userRef, "days"), (qs) => {
    if (qs.metadata.hasPendingWrites) return;
    const changes = qs.docChanges().filter((c) => c.type !== "removed");
    if (!changes.length) return;
    App().applyRemote((st) => {
      for (const c of changes) {
        const d = c.doc.id, data = c.doc.data(), k = "d:" + d;
        remoteJSON[k] = JSON.stringify(dayOf(data));
        if ((data.updatedAt || 0) > (st.stamps?.[k] || 0)) {
          st.days ||= {}; st.plans ||= {};
          setDay(st, d, dayOf(data)); (st.stamps ||= {})[k] = data.updatedAt;
        }
      }
    });
    if (Sync.status !== "synced") { Sync.status = "synced"; Sync.error = ""; emit(); }
  }, fail));
}

/* ------------------------------------------------------------------ pushing local changes */

function push() {
  if (!userRef) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => pushNow().catch(fail), 500);
}

async function pushNow() {
  if (!userRef) return;
  const st = App().state();
  const stamps = st.stamps || {};
  const writes = [];
  const meta = JSON.stringify(metaOf(st));
  if (st.profile && meta !== remoteJSON.meta) {
    writes.push([userRef, { ...JSON.parse(meta), updatedAt: stamps.meta || Date.now() }]);
    remoteJSON.meta = meta;
  }
  const dates = new Set([...Object.keys(st.days || {}), ...Object.keys(st.plans || {})]);
  for (const d of dates) {
    const k = "d:" + d, day = dayOf({ items: st.days?.[d], plan: st.plans?.[d] }), json = JSON.stringify(day);
    if (json === remoteJSON[k] || (isEmptyDay(day) && remoteJSON[k] === undefined)) continue;
    writes.push([F.doc(userRef, "days", d), { ...JSON.parse(json), updatedAt: stamps[k] || Date.now() }]);
    remoteJSON[k] = json;
  }
  if (!writes.length) return;
  Sync.status = "syncing"; emit();
  for (let i = 0; i < writes.length; i += 400) {
    const batch = F.writeBatch(db);
    for (const [ref, data] of writes.slice(i, i + 400)) batch.set(ref, data);
    await batch.commit();
  }
  Sync.status = "synced"; Sync.error = ""; emit();
}

/* ------------------------------------------------------------------ delete everything in the cloud */

async function deleteCloud() {
  if (!userRef) return;
  const ref = userRef;
  stop();
  const days = await F.getDocs(F.collection(ref, "days"));
  const refs = [...days.docs.map((d) => d.ref), ref];
  for (let i = 0; i < refs.length; i += 400) {
    const batch = F.writeBatch(db);
    refs.slice(i, i + 400).forEach((r) => batch.delete(r));
    await batch.commit();
  }
  await A.signOut(auth);
}

init();

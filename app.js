import {
  LEVELS, CHEST_EVERY, CHEST_ITEMS, fmt, parse, addDays, daysBetween, dow, emptyState, activeLog, xpTotal, countKind,
  doneQuestIds, doneEquivalent, questOfDay, nextPending, gamellesSaved, levelInfo, isPaused, inSeason, plannedQuestId, questById, streak, mergeState,
} from './game.js';
import { API_URL, VAPID_PUBLIC_KEY, APP_VERSION } from './config.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const today = () => fmt(new Date());
const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const longDate = s => { const d = parse(s); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };

let state = load('donjon-state') || emptyState();
let content = load('donjon-content');
let tab = 'quete';
let chooser = false;
let timer = null; // {end}
let syncTimer = null;
let authBad = false; // code refusé : on n'insiste pas

function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } }
const code = () => localStorage.getItem('donjon-code') || '';

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}

function save() {
  state._u = Date.now();
  localStorage.setItem('donjon-state', JSON.stringify(state));
  clearTimeout(syncTimer); syncTimer = setTimeout(sync, 1200);
  render();
}

async function api(path, opts = {}) {
  const r = await fetch(API_URL + path, {
    ...opts, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + code(), ...(opts.headers || {}) },
  });
  if (!r.ok) {
    if (r.status === 401 || r.status === 429) authBad = true;
    throw new Error(r.status === 401 ? 'Code refusé' : r.status === 429 ? "Trop d'essais, attends 15 min" : 'Erreur ' + r.status);
  }
  return r.json();
}

async function sync() {
  if (!API_URL || !code() || authBad) return;
  try {
    const merged = await api('/api/state', { method: 'POST', body: JSON.stringify(state) });
    state = mergeState(state, merged);
    localStorage.setItem('donjon-state', JSON.stringify(state));
    render();
  } catch (e) { /* hors ligne : on garde l'état local */ }
}

async function loadContent() {
  try {
    if (API_URL && code() && !authBad) content = await api('/api/content');
    else content = await (await fetch('./private/prologue.json', { cache: 'no-store' })).json();
    localStorage.setItem('donjon-content', JSON.stringify(content));
  } catch (_) { /* cache local */ }
  render();
}

/* ---------- Actions ---------- */
const cnt = id => activeLog(state).filter(e => e.kind === 'quest' && e.id === id).length;
const lastDone = id => activeLog(state).filter(e => e.kind === 'quest' && e.id === id).map(e => e.date).sort().pop();
function available(q) {
  const sn = (state.snooze || {})[q.id];
  if (sn && q.every > 0 && daysBetween(sn, today()) < q.every) return false;
  if (q.needs && [].concat(q.needs).reduce((n, id) => n + cnt(id), 0) <= cnt(q.id)) return false;
  if (q.every === undefined) return cnt(q.id) === 0;
  return q.every === 0 || cnt(q.id) === 0 || daysBetween(lastDone(q.id), today()) >= q.every;
}
function addLog(kind, id, xp, zone, extraKey) {
  const t = Date.now();
  state.log.push({ k: `${kind}:${id}:${today()}:${t}${extraKey || ''}`, id, kind, date: today(), xp, zone: zone || '', t });
}
function undoLast(kind, id) {
  const e = activeLog(state).filter(x => x.kind === kind && x.id === id && x.date === today()).pop();
  if (e) {
    state.undone.push(e.k);
    activeLog(state).filter(x => x.kind === 'gamelle' && x.via === e.t).forEach(x => state.undone.push(x.k));
    save();
  }
}
function completeQuest(q) {
  const tq = Date.now();
  state.log.push({ k: `quest:${q.id}:${today()}:${tq}`, id: q.id, kind: 'quest', date: today(), xp: q.xp, zone: q.zone || '', t: tq });
  // Quêtes qui comptent des gamelles : ajoute au compteur du Donjon (sans XP en plus).
  if (q.gamelles && state.gamelles && !state.gamelles.closed) {
    const n = Math.min(q.gamelles, Math.max(0, state.gamelles.total - gamellesSaved(state)));
    for (let i = 0; i < n; i++) state.log.push({ k: `gamelle:${q.id}:${today()}:${tq}:${i}`, id: 'gamelle', kind: 'gamelle', date: today(), xp: 0, zone: 'evier', t: tq + i + 1, via: tq });
  }
  const n = countKind(state, 'quest') + countKind(state, 'passage');
  toast(n % CHEST_EVERY === 0 ? '🎁 Un coffre à ouvrir !' : `+${q.xp} XP`);
  state.queue = (state.queue || []).filter(x => x !== q.id);
  // Plusieurs machines/lots en attente : la quête reste dans les quêtes en cours tant qu'il en reste un à traiter.
  if (q.needs && available(q)) state.queue.push(q.id);
  // Étape suivante d'une chaîne (ex. machine → étendre) : ajoutée d'office aux quêtes en cours.
  if (q.next && !state.queue.includes(q.next) && questById(content, q.next) && available(questById(content, q.next))) { state.queue.push(q.next); toast('Prochaine étape ajoutée : ' + questById(content, q.next).title); }
  timer = null;
  save();
}

/* ---------- Écrans ---------- */
function stepsHtml(q) {
  const arr = (state.steps[q.id] ||= []);
  return `<ul class="steps">${(q.steps || []).map((s, i) =>
    `<li class="${arr[i] ? 'done' : ''}"><input type="checkbox" data-step="${esc(q.id)}:${i}" ${arr[i] ? 'checked' : ''}><span>${esc(s)}</span></li>`).join('')}</ul>`;
}

function questCard(q, done, mode) {
  const z = (content.zones || []).find(z => z.id === q.zone);
  return `<div class="card">
    <div class="meta"><span class="chip">${z ? z.emoji + ' ' + esc(z.name) : ''}</span><span class="chip">⏱ ${q.min} min</span><span class="chip gold">+${q.xp} XP</span></div>
    <h2>${esc(q.title)}</h2>
    <div class="lore">${esc(q.lore)}</div>
    <div class="real">${esc(q.real)}</div>
    ${stepsHtml(q)}
    ${mode === 'queue' ? `<div class="row"><button class="primary" data-act="done" data-id="${esc(q.id)}">Fait ✅</button><button class="ghost" data-act="unqueue" data-id="${esc(q.id)}">Retirer</button></div>`
    : done ? `<div class="center big">✅</div><div class="row"><button data-act="other">Quêtes en plus</button><button class="ghost" data-act="undo" data-id="${esc(q.id)}">Annuler</button></div>`
      : `<div class="row"><button class="primary" data-act="done" data-id="${esc(q.id)}">Fait ✅</button></div>
         <div class="row"><button data-act="five">Juste 5 min</button><button data-act="other">Quêtes en plus</button><button class="ghost" data-act="skip">Pas aujourd'hui</button></div>`}
  </div>`;
}

function timerHtml() {
  if (!timer) return '';
  const left = Math.max(0, Math.ceil((timer.end - Date.now()) / 1000));
  const m = String(Math.floor(left / 60)).padStart(2, '0'), s = String(left % 60).padStart(2, '0');
  return `<div class="card"><div class="timer" id="tm">${m}:${s}</div>
    <div class="center muted">${left ? 'Juste 5 minutes. Ensuite tu peux t\'arrêter.' : 'Bravo. Tu peux continuer ou terminer.'}</div></div>`;
}

function passageCard(date) {
  const p = content.passage; if (!p) return '';
  const rec = (state.passages[date] ||= { items: [] });
  const done = activeLog(state).some(e => e.kind === 'passage' && e.date === date);
  return `<div class="card"><h3>🕕 ${esc(p.title)} · ${esc(p.time)}</h3>
    <div class="muted">≈ ${p.min} min · +${p.xp} XP · avant l'arrivée du prof de violon</div>
    <ul class="steps">${p.items.map((s, i) => `<li class="${rec.items[i] ? 'done' : ''}"><input type="checkbox" data-pass="${date}:${i}" ${rec.items[i] ? 'checked' : ''}><span>${esc(s)}</span></li>`).join('')}</ul>
    ${done ? `<div class="center big">✅</div><div class="row"><button class="ghost" data-act="undo-pass">Annuler</button></div>`
      : `<div class="row"><button class="primary" data-act="pass-done">Passage terminé</button></div>`}</div>`;
}

function viewQuete() {
  const d = today();
  if (!content) return `<div class="card">Contenu non chargé. Va dans Réglages et saisis le code d'accès.</div>`;
  let out = '';
  const thursdayPassage = (content.thursdays || []).includes(d);
  if (thursdayPassage && !isPaused(state, d)) out += passageCard(d);
  if (isPaused(state, d)) return out + `<div class="card center"><h2>💤 Pause</h2><div class="muted">Le donjon dort. Aucune quête, aucune notification.</div></div>`;
  if (!inSeason(content, d)) {
    const s = content.season;
    return out + `<div class="card center"><h2>${d < s.start ? '⏳ Pas encore' : '🏁 Saison terminée'}</h2><div class="muted">${esc(s.name)} : du ${longDate(s.start)} au ${longDate(s.end)}.</div></div>`;
  }
  const planned = questById(content, (content.days || {})[d]);
  const q = questOfDay(content, state, d);
  const shifted = q && planned && q.id !== planned.id;
  const done = q && activeLog(state).some(e => e.kind === 'quest' && e.id === q.id && e.date === d);
  const doneAlias = false;
  if (state.skipped[d] && !q) out += `<div class="card center muted">Pas de quête aujourd'hui.</div>`;
  else if (q) {
    out += timerHtml();
    if (shifted) out += `<div class="card center muted">« ${esc(planned.title)} » est déjà faite 👍 Voici la suivante.</div>`;
    out += questCard(q, done);
    if (state.skipped[d] && !done) out = `<div class="card center muted">Quête reportée. Elle reste là si tu changes d'avis.</div>` + out;
  } else out += `<div class="card center muted">Pas de quête prévue aujourd'hui.</div>
    <div class="row"><button data-act="other">Quêtes en plus</button></div>`;
  if (done) {
    const nx = nextPending(content, state, d);
    if (nx && !(state.queue || []).includes(nx.id)) out += `<div class="card"><h3>Si tu en veux une autre</h3><div class="muted">Prochaine du calendrier : ${esc(nx.title)} · ${nx.min} min</div><div class="row"><button data-act="add" data-id="${esc(nx.id)}">＋ L'ajouter à mes quêtes en cours</button></div></div>`;
  }
  const queued = (state.queue || []).map(i => questById(content, i)).filter(Boolean);
  if (queued.length) out += `<h3 style="margin:18px 4px 0;color:var(--gold)">Mes quêtes en cours</h3>` + queued.map(x => { const n = x.needs ? [].concat(x.needs).reduce((s, id) => s + cnt(id), 0) - cnt(x.id) : 0; return (n > 1 ? `<div class="muted" style="margin:10px 6px 0">× ${n} à faire (une validation par lot)</div>` : '') + questCard(x, false, 'queue'); }).join('');
  out += chooserHtml(q);
  return out;
}

function chooserHtml(main) {
  const queued = new Set(state.queue || []);
  const list = (content.quests || []).filter(q => ['pool', 'long'].includes(q.kind) && available(q) && !queued.has(q.id) && !(main && main.id === q.id));
  const head = `<button class="ghost" style="width:100%;text-align:left;margin-top:14px" data-act="other">${chooser ? '▼' : '▶'} Quêtes disponibles (${list.length})</button>`;
  if (!chooser) return head;
  return head + `<div class="card">${['pool', 'long'].map(k => `
    <div class="muted">${k === 'pool' ? 'Courtes' : "J'ai du temps"}</div>
    ${list.filter(q => q.kind === k).map(q => `<div class="row"><button data-act="add" data-id="${esc(q.id)}">＋ ${esc(q.title)} · ${q.min} min · +${q.xp}</button>${q.every > 0 ? `<button class="ghost" style="flex:0 0 auto" data-act="nope" data-id="${esc(q.id)}">Pas besoin</button>` : ''}</div>`).join('') || '<div class="muted">Aucune pour le moment.</div>'}`).join('')}</div>`;
}

function viewDonjon() {
  if (!content) return '';
  const xp = xpTotal(state), L = levelInfo(xp);
  const quests = countKind(state, 'quest') + countKind(state, 'passage');
  const boss = content.boss;
  const bossPct = boss ? Math.min(1, quests / boss.target) : 0;
  const g = state.gamelles, saved = gamellesSaved(state), mb = content.miniboss;
  const st = streak(state, today());
  let out = `<div class="card"><h3>Niveau ${L.level} · ${esc(L.title)}</h3>
    <div class="bar"><i style="width:${Math.round(L.pct * 100)}%"></i></div>
    <div class="muted">${xp} XP${L.to ? ` · prochain niveau à ${L.to}` : ' · niveau maximum'}</div>
    <div class="meta"><span class="chip">🔥 série ${st} j</span><span class="chip">⚔️ ${quests} quêtes</span></div></div>`;
  if (boss) out += `<div class="card"><h3>👹 ${esc(boss.title)}</h3><div class="bar boss"><i style="width:${Math.round(bossPct * 100)}%"></i></div>
    <div class="muted">${Math.min(quests, boss.target)} / ${boss.target} quêtes avant l'affrontement</div></div>`;
  if (mb) out += `<div class="card"><h3>🍲 ${esc(mb.title)}</h3>
    <div class="bar"><i style="width:${Math.round(Math.min(1, saved / g.total) * 100)}%"></i></div>
    <div class="muted">${saved} / ${g.total} gamelles sauvées${g.closed ? ' · excavation terminée' : ''}</div>
    ${g.closed ? '' : `<div class="row"><button class="primary" data-act="gamelle">Gamelle sauvée +15 XP</button></div>
    <div class="row"><button data-act="gamelle-more">J'en ai retrouvé une autre</button><button class="ghost" data-act="gamelle-stop">Excavation terminée</button></div>`}
    ${saved ? `<div class="row"><button class="ghost" data-act="gamelle-undo">Annuler la dernière</button></div>` : ''}</div>`;
  const last = {};
  activeLog(state).forEach(e => { if (e.zone && (!last[e.zone] || e.date > last[e.zone])) last[e.zone] = e.date; });
  const st0 = z => {
    if (!last[z.id]) return { icon: '⚪', txt: 'jamais touchée', pts: 0 };
    const n = daysBetween(last[z.id], today());
    return n <= (z.fresh || 7) ? { icon: '🟢', txt: n === 0 ? "aujourd'hui" : `il y a ${n} j`, pts: 1 } : { icon: '🟡', txt: `à revoir (il y a ${n} j)`, pts: 0.5 };
  };
  const zones = content.zones || [];
  const score = zones.length ? Math.round(zones.reduce((n, z) => n + st0(z).pts, 0) / zones.length * 100) : 0;
  out += `<div class="card"><h3>Le donjon est propre à ${score} %</h3><div class="bar"><i style="width:${score}%"></i></div>
    <div class="muted">🟢 faite récemment · 🟡 à revoir · ⚪ jamais touchée</div>
    ${zones.map(z => { const s = st0(z); return `<div class="log"><span>${s.icon} ${z.emoji} ${esc(z.name)}<br><span class="muted">${s.txt}</span></span><button data-act="zone-do" data-zone="${esc(z.id)}">Que faire ici ?</button></div>`; }).join('')}</div>`;
  return out;
}

let visiteBudget = 30;
function viewVisite() {
  if (!content) return '';
  const items = [...(content.visite || [])].sort((a, b) => b.vis / b.min - a.vis / a.min);
  let left = visiteBudget; const pick = [];
  items.forEach(i => { if (i.min <= left) { pick.push(i); left -= i.min; } });
  const v = (state.visite[today()] ||= {});
  return `<div class="card"><h3>Mode visite</h3><div class="muted">Quelqu'un arrive : le plus visible d'abord.</div>
    <div class="row">${[30, 60, 120].map(m => `<button class="${m === visiteBudget ? 'primary' : ''}" data-act="budget" data-m="${m}">${m} min</button>`).join('')}</div></div>
    <div class="card"><ul class="steps">${pick.map(i => `<li class="${v[i.id] ? 'done' : ''}"><input type="checkbox" data-vis="${esc(i.id)}" ${v[i.id] ? 'checked' : ''}><span>${esc(i.title)} <span class="muted">· ${i.min} min</span></span></li>`).join('')}</ul></div>`;
}

function viewTrophees() {
  const n = countKind(state, 'quest') + countKind(state, 'passage');
  const chests = Math.floor(n / CHEST_EVERY);
  const items = Array.from({ length: chests }, (_, i) => CHEST_ITEMS[i % CHEST_ITEMS.length]);
  const log = activeLog(state).sort((a, b) => b.t - a.t).slice(0, 30);
  const title = id => (questById(content || {}, id) || {}).title || (id === 'passage' ? 'Passage éclair' : id === 'gamelle' ? 'Gamelle sauvée' : id);
  return `<div class="card"><h3>Coffres (${chests})</h3>${items.length ? items.map(i => `<span class="chest">${esc(i)}</span>`).join('') : '<div class="muted">Un coffre toutes les 5 quêtes.</div>'}
    <div class="muted" style="margin-top:8px">Prochain coffre dans ${CHEST_EVERY - (n % CHEST_EVERY)} quête(s).</div></div>
    <div class="card"><h3>Journal</h3>${log.map(e => `<div class="log"><span>${esc(title(e.id))}</span><span>${e.date.slice(5)} · +${e.xp}</span></div>`).join('') || '<div class="muted">Rien pour l\'instant.</div>'}</div>`;
}

function viewReglages() {
  const s = state.settings, p = state.pause;
  const perm = ('Notification' in window) ? Notification.permission : 'indisponible';
  return `<div class="card"><h3>Code d'accès</h3>
    <input type="password" id="code" placeholder="Code" value="${esc(code())}">
    <div class="row"><button class="primary" data-act="save-code">Enregistrer et synchroniser</button></div></div>
    <div class="card"><h3>Notifications</h3><div class="muted">Autorisation : ${esc(perm)}. Sur iPhone, installe d'abord l'appli sur l'écran d'accueil.</div>
    <div class="row"><button class="primary" data-act="notif-on">Activer</button><button data-act="notif-test">Tester</button></div></div>
    <div class="card"><h3>Pause</h3>
    ${p.manual ? `<div class="muted">En pause depuis le ${longDate(p.manual)}.</div><div class="row"><button class="primary" data-act="resume">Reprendre</button></div>`
      : `<div class="row"><button data-act="pause">Mettre en pause</button></div>`}
    ${(p.periods || []).map(x => `<div class="log"><span>${esc(x.label)}</span><span>${x.from.slice(5)} → ${x.to.slice(5)}</span></div>`).join('')}</div>
    <div class="card"><h3>Affichage</h3>
    <label class="set"><span>Mode sobre (sans histoires)</span><input type="checkbox" id="sober" ${s.sober ? 'checked' : ''}></label>
    <label class="set"><span>Quête du soir</span><input type="time" id="notifTime" value="${esc(s.notifTime)}" style="width:auto"></label></div>
    <div class="muted center">Donjon ${esc(APP_VERSION)}</div>`;
}

function render() {
  document.body.classList.toggle('sober', !!state.settings.sober);
  const d = today();
  $('#hd-sub').textContent = longDate(d) + (content ? ' · ' + content.season.name : '') + ' · v' + APP_VERSION;
  const v = { quete: viewQuete, donjon: viewDonjon, visite: viewVisite, trophees: viewTrophees, reglages: viewReglages }[tab];
  const scroll = window.scrollY;
  $('#view').innerHTML = v();
  window.scrollTo(0, scroll);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

/* ---------- Notifications ---------- */
const b64 = s => { const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map(c => c.charCodeAt(0))); };
async function enableNotif() {
  if (!API_URL || !VAPID_PUBLIC_KEY) return toast('Serveur non configuré');
  if (!('Notification' in window)) return toast('Installe l\'appli sur l\'écran d\'accueil');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Notifications refusées');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(VAPID_PUBLIC_KEY) });
  await api('/api/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
  toast('Notifications activées'); render();
}

/* ---------- Événements ---------- */
document.addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.tab) { tab = t.dataset.tab; chooser = false; render(); window.scrollTo(0, 0); return; }
  const a = t.dataset.act; if (!a) return;
  const d = today();
  const q = t.dataset.id && content && questById(content, t.dataset.id);
  try {
    if (a === 'done' && q) completeQuest(q);
    else if (a === 'undo') undoLast('quest', t.dataset.id);
    else if (a === 'five') { timer = { end: Date.now() + 300000 }; render(); }
    else if (a === 'other') { chooser = !chooser; render(); }
    else if (a === 'add' && q) { (state.queue ||= []).push(q.id); toast('Ajoutée à tes quêtes en cours'); save(); }
    else if (a === 'zone-do') {
      const queued = new Set(state.queue || []);
      const pick = (content.quests || []).filter(x => ['pool', 'long'].includes(x.kind) && x.zone === t.dataset.zone && available(x) && !queued.has(x.id)).sort((x, y) => x.min - y.min)[0];
      if (!pick) toast('Aucune quête disponible pour cette zone');
      else { (state.queue ||= []).push(pick.id); toast('Ajoutée : ' + pick.title); tab = 'quete'; save(); window.scrollTo(0, 0); }
    }
    else if (a === 'nope') { (state.snooze ||= {})[t.dataset.id] = d; toast('Elle reviendra à la prochaine échéance'); save(); }
    else if (a === 'unqueue') { state.queue = (state.queue || []).filter(x => x !== t.dataset.id); save(); }
    else if (a === 'close-other') { chooser = false; render(); }
    else if (a === 'skip') { state.skipped[d] = true; save(); }
    else if (a === 'pass-done') {
      addLog('passage', 'passage', content.passage.xp, ''); toast(`+${content.passage.xp} XP`); save();
    } else if (a === 'undo-pass') undoLast('passage', 'passage');
    else if (a === 'gamelle') { addLog('gamelle', 'gamelle', 15, 'evier'); toast('+15 XP'); save(); }
    else if (a === 'gamelle-more') { state.gamelles.total++; save(); }
    else if (a === 'gamelle-stop') { state.gamelles.closed = true; state.gamelles.total = Math.max(1, gamellesSaved(state)); save(); }
    else if (a === 'gamelle-undo') undoLast2('gamelle');
    else if (a === 'budget') { visiteBudget = +t.dataset.m; render(); }
    else if (a === 'save-code') {
      localStorage.setItem('donjon-code', $('#code').value.trim()); authBad = false;
      content = await api('/api/content'); localStorage.setItem('donjon-content', JSON.stringify(content));
      await sync(); render(); toast('Code accepté ✓');
    }
    else if (a === 'notif-on') await enableNotif();
    else if (a === 'notif-test') { await api('/api/test', { method: 'POST' }); toast('Notification envoyée'); }
    else if (a === 'pause') { state.pause.manual = d; save(); }
    else if (a === 'resume') { state.pause.manual = null; save(); }
  } catch (err) { toast(err.message || 'Erreur'); }
});

function undoLast2(kind) {
  const e = activeLog(state).filter(x => x.kind === kind).sort((x, y) => x.t - y.t).pop();
  if (e) { state.undone.push(e.k); save(); }
}

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.step) { const [id, i] = t.dataset.step.split(':'); (state.steps[id] ||= [])[+i] = t.checked; save(); }
  else if (t.dataset.pass) { const [d, i] = t.dataset.pass.split(':'); (state.passages[d] ||= { items: [] }).items[+i] = t.checked; save(); }
  else if (t.dataset.vis) { (state.visite[today()] ||= {})[t.dataset.vis] = t.checked; save(); }
  else if (t.id === 'sober') { state.settings.sober = t.checked; save(); }
  else if (t.id === 'notifTime') { state.settings.notifTime = t.value; save(); }
});

setInterval(() => {
  if (!timer) return;
  const left = Math.ceil((timer.end - Date.now()) / 1000);
  const el = $('#tm');
  if (left <= 0) { if (navigator.vibrate) navigator.vibrate(300); render(); timer.end = Date.now(); timer.done = true; timer = null; toast('5 minutes écoulées !'); render(); return; }
  if (el) el.textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
}, 1000);

document.addEventListener('visibilitychange', () => { if (!document.hidden) { sync(); render(); } });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
loadContent().then(sync);

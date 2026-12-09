// Logique du jeu, partagée entre l'appli et le serveur de notifications.
// Aucune donnée personnelle ici : les quêtes et zones vivent dans private/prologue.json (jamais publié).

export const LEVELS = [
  { xp: 0, title: 'Apprenti du balai' },
  { xp: 30, title: 'Briseur de poussière' },
  { xp: 80, title: "Veilleur de l'évier" },
  { xp: 150, title: 'Éclaireur des souterrains' },
  { xp: 240, title: 'Chasseur de gamelles' },
  { xp: 350, title: 'Gardien du seuil' },
  { xp: 500, title: 'Maître du donjon' },
  { xp: 700, title: 'Archiviste du lit' },
  { xp: 950, title: 'Seigneur des étendards' },
  { xp: 1300, title: 'Légende du donjon' },
];

export const CHEST_EVERY = 5;
export const CHEST_ITEMS = [
  '🧽 Éponge dorée', '🗝️ Clé rouillée', '🔦 Torche éternelle', '🛡️ Bouclier en inox',
  '🧪 Potion anti-poussière', '🗺️ Carte du donjon', '📜 Parchemin des couverts', '🪣 Seau enchanté',
  '🕯️ Bougie flottante', '👑 Couronne de mousse', '🧤 Gants de gloire', '⚗️ Élixir de lavande',
  '🪄 Baguette à dépoussiérer', '🏺 Amphore étincelante', '🔔 Cloche du retour', '🧹 Balai de légende',
];

export const KINDS_COUNTING = ['quest', 'passage', 'gamelle'];

/* ---------- Dates (chaînes AAAA-MM-JJ) ---------- */
export const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return fmt(d); };
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
export const dow = s => parse(s).getDay(); // 0 = dimanche
export const weekStart = s => addDays(s, -((dow(s) + 6) % 7)); // lundi

/* ---------- État ---------- */
export function emptyState() {
  return {
    v: 1, _u: 0,
    log: [],            // {k, id, kind, date, xp, zone, t}
    undone: [],         // clés annulées
    skipped: {},        // date -> true (« pas aujourd'hui »)
    override: {},       // (ancien) date -> id de quête choisie à la place de celle prévue
    queue: [],          // quêtes en cours choisies en plus
    steps: {},          // id -> [bool]
    passages: {},       // date -> {items:[bool]}
    visite: {},         // date -> {id:bool}
    gamelles: { total: 15, closed: false },
    pause: {
      manual: null,     // date de début d'une pause sans fin connue
      periods: [
        { from: '2026-12-17', to: '2026-12-17', label: 'Séminaire (hôtel)' },
        { from: '2026-12-19', to: '2026-12-26', label: 'Chez les parents' },
        { from: '2026-12-28', to: '2027-01-04', label: 'Voyage' },
      ],
    },
    settings: { notifTime: '21:00', thursdayTime: '18:00', sober: false },
  };
}

export const activeLog = s => { const un = new Set(s.undone || []); return (s.log || []).filter(e => !un.has(e.k)); };
export const xpTotal = s => activeLog(s).reduce((n, e) => n + (e.xp || 0), 0);
export const countKind = (s, kind) => activeLog(s).filter(e => e.kind === kind).length;
export const doneQuestIds = s => new Set(activeLog(s).filter(e => e.kind === 'quest').map(e => e.id));
export const gamellesSaved = s => countKind(s, 'gamelle');

export function levelInfo(xp) {
  let i = 0;
  LEVELS.forEach((l, n) => { if (xp >= l.xp) i = n; });
  const cur = LEVELS[i], nxt = LEVELS[i + 1];
  return { level: i + 1, title: cur.title, from: cur.xp, to: nxt ? nxt.xp : null, pct: nxt ? (xp - cur.xp) / (nxt.xp - cur.xp) : 1 };
}

export function isPaused(state, date) {
  const p = state.pause || {};
  if (p.manual && date >= p.manual) return true;
  return (p.periods || []).some(x => date >= x.from && date <= x.to);
}

export const inSeason = (content, date) => !!content && !!content.season && date >= content.season.start && date <= content.season.end;

// Quête du jour : celle choisie à la place (override) sinon celle prévue au calendrier.
export const plannedQuestId = (content, state, date) => (state.override || {})[date] || (content.days || {})[date] || null;
export const questById = (content, id) => (content.quests || []).find(q => q.id === id) || null;

// Une quête est « déjà faite » si elle a été validée, ou si une quête équivalente (alias) l'a été dans les 2 derniers jours.
export function doneEquivalent(state, q, date) {
  const from = addDays(date, -2);
  const ids = new Set([q.id, ...(q.alias || [])]);
  return activeLog(state).some(e => e.kind === 'quest' && ids.has(e.id) && (e.id === q.id || e.date >= from));
}

// Prochaine quête du calendrier pas encore faite (hors boss et épilogue), après la date donnée.
export function nextPending(content, state, date) {
  const dates = Object.keys(content.days || {}).filter(d => d > date && d <= content.season.end).sort();
  for (const d of dates) {
    const q = questById(content, content.days[d]);
    if (q && !['boss', 'epilogue'].includes(q.kind) && !doneEquivalent(state, q, date)) return q;
  }
  return null;
}

// Quête du jour : celle du calendrier ; si son équivalent est déjà fait (sans elle-même), la prochaine pas faite.
export function questOfDay(content, state, date) {
  const q = questById(content, (content.days || {})[date]);
  if (!q) return null;
  const own = activeLog(state).some(e => e.kind === 'quest' && e.id === q.id);
  if (!own && doneEquivalent(state, q, date)) return nextPending(content, state, date) || q;
  return q;
}

// Faut-il envoyer la notification du soir ? Renvoie la quête ou null.
export function quoteForNotification(content, state, date) {
  if (!inSeason(content, date) || isPaused(state, date) || (state.skipped || {})[date]) return null;
  const q = questOfDay(content, state, date);
  if (!q) return null;
  if (activeLog(state).some(e => e.kind === 'quest' && e.id === q.id)) return null;
  return q;
}

// Série de jours : un jour manqué par semaine est pardonné (joker), les jours de pause sont ignorés.
export function streak(state, today) {
  const active = new Set(activeLog(state).filter(e => KINDS_COUNTING.includes(e.kind)).map(e => e.date));
  if (!active.size) return 0;
  const first = [...active].sort()[0];
  let cursor = active.has(today) ? today : addDays(today, -1);
  let n = 0;
  const jokerUsed = new Set();
  for (let i = 0; i < 500 && cursor >= first; i++) {
    if (active.has(cursor)) n++;
    else if (isPaused(state, cursor)) { /* ignoré */ }
    else {
      const wk = weekStart(cursor);
      if (jokerUsed.has(wk)) break;
      jokerUsed.add(wk);
    }
    cursor = addDays(cursor, -1);
  }
  return n;
}

// Fusion de deux états (appareils différents) : journaux réunis, le reste prend le plus récent.
export function mergeState(a, b) {
  const [old, cur] = (a._u || 0) <= (b._u || 0) ? [a, b] : [b, a];
  const log = [...new Map([...(a.log || []), ...(b.log || [])].map(e => [e.k, e])).values()];
  const undone = [...new Set([...(a.undone || []), ...(b.undone || [])])];
  return {
    ...old, ...cur, log, undone,
    skipped: { ...(a.skipped || {}), ...(b.skipped || {}) },
    override: { ...(old.override || {}), ...(cur.override || {}) },
    _u: Math.max(a._u || 0, b._u || 0),
  };
}

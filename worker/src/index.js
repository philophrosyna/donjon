import { buildPushPayload } from '@block65/webcrypto-web-push';
import { emptyState, mergeState, quoteForNotification, isPaused, activeLog, addDays, parse } from '../../game.js';

const TZ = 'Europe/Paris';
const ALLOWED_ORIGINS = ['https://philophrosyne2.github.io', 'http://127.0.0.1:8766', 'http://localhost:8766'];
const MAX_BODY = 512 * 1024;
const MAX_FAILS = 5;
const FAIL_TTL = 15 * 60;

function cors(req) {
  const origin = req.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
  };
}
const json = (req, body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(req) } });

async function authorized(req, env) {
  const given = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (!env.ACCESS_CODE || !given) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(env.ACCESS_CODE)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const getJson = async (env, key, fallback) => (await env.KV.get(key, 'json')) ?? fallback;
const putJson = (env, key, value, opts) => env.KV.put(key, JSON.stringify(value), opts);

function parisNow() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map(p => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, min: Number(parts.hour) * 60 + Number(parts.minute) };
}
const toMin = hhmm => { const [h, m] = (hhmm || '').split(':').map(Number); return h * 60 + m; };

export function buildMessages(content, state, now) {
  const out = [];
  const s = state.settings || {};
  const due = t => now.min >= toMin(t) && now.min < toMin(t) + 60;
  if (due(s.notifTime || '21:00')) {
    const q = quoteForNotification(content, state, now.date);
    if (q) out.push({ key: `quest:${now.date}`, title: q.title, body: `${q.real}\n⏱ ${q.min} min · +${q.xp} XP` });
  }
  const thursday = (content.thursdays || []).includes(now.date);
  if (thursday && !isPaused(state, now.date) && due((content.passage.times || {})[now.date] || s.thursdayTime || '18:00')) {
    const done = activeLog(state).some(e => e.kind === 'passage' && e.date === now.date);
    if (!done) out.push({ key: `passage:${now.date}`, title: content.passage.title, body: `≈ ${content.passage.min} min avant l'arrivée du prof.` });
  }
  return out;
}

async function pushTo(env, subs, msg) {
  const vapid = { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const dead = [];
  let ok = 0;
  for (const sub of subs) {
    try {
      const payload = await buildPushPayload(
        { data: JSON.stringify({ title: msg.title, body: msg.body, tag: msg.key || 'donjon' }), options: { ttl: 3600, urgency: 'high' } },
        sub, vapid);
      const res = await fetch(sub.endpoint, payload);
      if (res.status === 404 || res.status === 410) dead.push(sub.endpoint);
      else if (res.ok) ok++;
    } catch (e) { /* réessai au prochain passage */ }
  }
  return { ok, dead };
}

async function runCron(env) {
  const content = await getJson(env, 'content', null);
  if (!content) return;
  const subs = await getJson(env, 'subs', []);
  if (!subs.length) return;
  const state = await getJson(env, 'state', emptyState());
  const now = parisNow();
  const sent = await getJson(env, 'sent', {});
  const toSend = buildMessages(content, state, now).filter(m => !sent[m.key]);
  if (!toSend.length) return;
  let dead = [];
  for (const m of toSend) {
    const r = await pushTo(env, subs, m);
    if (r.ok > 0) sent[m.key] = now.date;
    dead = dead.concat(r.dead);
  }
  const limit = addDays(now.date, -3);
  for (const k of Object.keys(sent)) if (sent[k] < limit) delete sent[k];
  await putJson(env, 'sent', sent);
  if (dead.length) await putJson(env, 'subs', subs.filter(s => !dead.includes(s.endpoint)));
}

async function handle(req, env) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  const url = new URL(req.url);

  const ip = req.headers.get('CF-Connecting-IP') || 'inconnu';
  const failKey = `fail:${ip}`;
  const fails = Number(await env.KV.get(failKey)) || 0;
  if (fails >= MAX_FAILS) return json(req, { error: 'too many attempts' }, 429);
  if (!(await authorized(req, env))) {
    await env.KV.put(failKey, String(fails + 1), { expirationTtl: FAIL_TTL });
    return json(req, { error: 'unauthorized' }, 401);
  }

  if (req.method === 'GET' && url.pathname === '/api/content') {
    const c = await getJson(env, 'content', null);
    return c ? json(req, c) : json(req, { error: 'no content' }, 404);
  }
  if (req.method !== 'POST') return json(req, { error: 'not found' }, 404);

  const text = await req.text();
  if (text.length > MAX_BODY) return json(req, { error: 'too large' }, 413);
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch (e) { return json(req, { error: 'bad json' }, 400); }

  if (url.pathname === '/api/state') {
    const stored = await getJson(env, 'state', null);
    const merged = stored ? mergeState(stored, body) : { ...emptyState(), ...body };
    if (JSON.stringify(merged) !== JSON.stringify(stored)) await putJson(env, 'state', merged);
    return json(req, merged);
  }
  if (url.pathname === '/api/subscribe') {
    const sub = body.subscription;
    if (!sub || !sub.endpoint || !sub.keys) return json(req, { error: 'bad subscription' }, 400);
    const all = await getJson(env, 'subs', []);
    const subs = all.filter(s => s.endpoint !== sub.endpoint);
    subs.push(sub);
    await putJson(env, 'subs', subs);
    return json(req, { ok: true, count: subs.length });
  }
  if (url.pathname === '/api/unsubscribe') {
    const subs = (await getJson(env, 'subs', [])).filter(s => s.endpoint !== body.endpoint);
    await putJson(env, 'subs', subs);
    return json(req, { ok: true });
  }
  if (url.pathname === '/api/test') {
    const subs = await getJson(env, 'subs', []);
    const r = await pushTo(env, subs, { key: 'test', title: 'Donjon', body: 'Les notifications fonctionnent ✓' });
    return json(req, { sent: r.ok, subscriptions: subs.length });
  }
  return json(req, { error: 'not found' }, 404);
}

export default {
  fetch: (req, env) => handle(req, env).catch(() => json(req, { error: 'server error' }, 500)),
  scheduled: (event, env, ctx) => ctx.waitUntil(runCron(env)),
};

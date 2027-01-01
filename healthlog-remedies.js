// HealthLog — symptom log, food remedies, the "Did it help?" ask, the inbox
// and the merged timeline. Shared by the desktop and mobile pages.
//
// Tables: healthlog_symptoms, healthlog_food_remedies, healthlog_dismissals
// (all RLS "own rows"). Hub rules: nothing here reads setu_* or
// food_department_* or calls a Setu RPC — fd_dish_id / setu_spot_id are only
// carried through as stored.
//
// Local shape (cached under healthlog-log-v1):
//   symptoms: [{ id, rowId, symptom, startedOn, endedOn, severity, fever, notes, source, dirty, deleted }]
//   remedies: [{ id, rowId, name, kind, symptom, symptomId, takenOn, takenAt, timeOfDay,
//                effect, reliefHours, notes, placeName, fdDishId, setuSpotId, createdAt, source, dirty, deleted }]
//   dismissals: [{ key, date, dirty }]
//   opened: [{ id, rowId, kind, name, openedOn, discardAfterDays, expiresOn, discardedOn, notes, source, dirty, deleted }]
// `id` is the row's local_id; symptomId points at a symptom's local id.

import { toMin, fmtTime, dayKey, addDays, daysBetween } from './healthlog-schedule.js';
import { RULES, ruleFor, germStage, germDots } from './healthlog-germs.js';
export { fmtTime, dayKey };

const CACHE = 'healthlog-log-v1';

export const ASK_AFTER_MIN = 4 * 60;   // ask 4 h after the remedy was taken
export const ASK_LATE_MIN = 22 * 60;   // later than 22:00 → next morning
export const ASK_MORNING_MIN = 9 * 60; // morning asks go out at 09:00
export const TOD_TIME = { morning: '08:00', noon: '13:00', afternoon: '15:00', evening: '18:00', 'before bed': '22:00', night: '22:00' };
export const ANSWERS = [
  { key: 'helped', label: 'Helped', effect: 'good' },
  { key: 'bit', label: 'A bit', effect: 'some' },
  { key: 'no', label: 'No', effect: 'none' }
];
export const EFFECT_LABEL = { good: 'Helped', some: 'Helped a bit', none: "Didn't help" };
export const KINDS = [
  { key: 'dish', label: 'Dish', emoji: '🍲' },
  { key: 'drink', label: 'Drink', emoji: '🍵' },
  { key: 'restaurant_meal', label: 'Eating out', emoji: '🍽️' }
];
export const SEVERITY = ['mild', 'moderate', 'severe'];

// ---------- small helpers ----------
const pad = n => String(n).padStart(2, '0');
function nowHHMM(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function atMin(dateStr, min) { const d = new Date(dateStr + 'T00:00:00'); d.setMinutes(min); return d; }
function fmtDay(dateStr) { return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
function fmtWhen(d) {
  const today = dayKey(new Date()), k = dayKey(d);
  const day = k === today ? 'today' : k === addDays(today, -1) ? 'yesterday' : k === addDays(today, 1) ? 'tomorrow' : fmtDay(k);
  return day + ', ' + fmtTime(nowHHMM(d));
}
function todOf(hhmm) {
  const m = toMin(hhmm);
  return m < 5 * 60 ? 'night' : m < 11 * 60 ? 'morning' : m < 15 * 60 ? 'noon' : m < 21 * 60 ? 'evening' : 'before bed';
}
export function newId(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

// ---------- cache ----------
export function emptyLog() { return { symptoms: [], remedies: [], dismissals: [], opened: [] }; }
export function cacheLoad() {
  try {
    const d = JSON.parse(localStorage.getItem(CACHE) || 'null');
    if (d && Array.isArray(d.symptoms) && Array.isArray(d.remedies)) return { dismissals: [], opened: [], ...d };
  } catch (e) { }
  return null;
}
export function cacheSave(log) { try { localStorage.setItem(CACHE, JSON.stringify(log)); } catch (e) { } }
export function resetLog() { try { localStorage.removeItem(CACHE); } catch (e) { } }

const live = list => (list || []).filter(x => !x.deleted);
export function symptoms(log) { return live(log.symptoms); }
export function remedies(log) { return live(log.remedies); }
export function openSymptoms(log) { return symptoms(log).filter(s => !s.endedOn); }
export function openedItems(log) { return live(log.opened); }
// still in use (not thrown out), soonest discard first
export function inUse(log, today) {
  return openedItems(log).filter(o => !o.discardedOn)
    .map(o => ({ item: o, germ: germStage(o, today) }))
    .sort((a, b) => a.germ.daysLeft - b.germ.daysLeft);
}

// ---------- "Did it help?" ----------
// When the ask is due: taken_at, else the time_of_day's clock time, else when
// the row was created — plus 4 h. Past 22:00 or before 09:00 → 09:00.
export function askAt(r) {
  let base = null;
  if (r.takenOn && r.takenAt) base = atMin(r.takenOn, toMin(r.takenAt));
  else if (r.takenOn && TOD_TIME[(r.timeOfDay || '').toLowerCase()]) base = atMin(r.takenOn, toMin(TOD_TIME[r.timeOfDay.toLowerCase()]));
  else if (r.createdAt) base = new Date(r.createdAt);
  if (!base || isNaN(base)) return null;
  const t = new Date(base.getTime() + ASK_AFTER_MIN * 60000);
  const k = dayKey(t), m = t.getHours() * 60 + t.getMinutes();
  if (m > ASK_LATE_MIN) return atMin(addDays(k, 1), ASK_MORNING_MIN);
  if (m < ASK_MORNING_MIN) return atMin(k, ASK_MORNING_MIN);
  return t;
}
export function helpKey(r) { return 'remedy-help:' + r.id; }
export function isDismissed(log, key) { return (log.dismissals || []).some(d => d.key === key); }
export function helpPending(log, r) { return !r.effect && !isDismissed(log, helpKey(r)); }
export function helpDue(log, r, now) {
  if (!helpPending(log, r)) return false;
  const t = askAt(r);
  return !!t && t <= now;
}

// ---------- mutations (each returns a new log) ----------
const touch = (list, id, patch) => list.map(x => x.id === id ? { ...x, ...patch, dirty: true } : x);

export function addSymptom(log, f) {
  const s = {
    id: newId('sym'), rowId: null, symptom: f.symptom.trim(), startedOn: f.startedOn, endedOn: f.endedOn || '',
    severity: f.severity || '', fever: !!f.fever, notes: (f.notes || '').trim(), source: 'device', dirty: true
  };
  return { ...log, symptoms: [s, ...(log.symptoms || [])] };
}
export function endSymptom(log, id, date) { return { ...log, symptoms: touch(log.symptoms, id, { endedOn: date }) }; }
export function reopenSymptom(log, id) { return { ...log, symptoms: touch(log.symptoms, id, { endedOn: '' }) }; }

export function addRemedy(log, f) {
  const sym = f.symptomId ? symptoms(log).find(s => s.id === f.symptomId) : null;
  const r = {
    id: newId('rem'), rowId: null, name: f.name.trim(), kind: f.kind || 'dish',
    symptom: sym ? sym.symptom : (f.symptom || '').trim(), symptomId: sym ? sym.id : '',
    takenOn: f.takenOn, takenAt: f.takenAt || '', timeOfDay: f.takenAt ? todOf(f.takenAt) : '',
    effect: '', reliefHours: null, notes: (f.notes || '').trim(), placeName: (f.placeName || '').trim(),
    fdDishId: null, setuSpotId: f.setuSpotId || null, createdAt: new Date().toISOString(), source: 'device', dirty: true
  };
  return { ...log, remedies: [r, ...(log.remedies || [])] };
}
export function answerRemedy(log, id, effect, hours) {
  const h = hours === '' || hours == null || isNaN(+hours) ? null : Math.max(0, +hours);
  return { ...log, remedies: touch(log.remedies, id, { effect, reliefHours: h }) };
}
export function dismiss(log, key, date) {
  if (isDismissed(log, key)) return log;
  return { ...log, dismissals: [...(log.dismissals || []), { key, date: date || dayKey(new Date()), dirty: true }] };
}
export function skipRemedy(log, id) {
  const r = remedies(log).find(x => x.id === id);
  return r ? dismiss(log, helpKey(r), r.takenOn) : log;
}
export function removeSymptom(log, id) {
  // remedies keep their symptom text; the link just goes (FK is ON DELETE SET NULL)
  return {
    ...log,
    symptoms: touch(log.symptoms, id, { deleted: true }),
    remedies: (log.remedies || []).map(r => r.symptomId === id ? { ...r, symptomId: '' } : r)
  };
}
const openedFields = f => ({
  kind: f.kind || 'eye_drops', name: (f.name || '').trim() || ruleFor(f.kind).label,
  openedOn: f.openedOn, discardAfterDays: Math.min(365, Math.max(1, Math.round(+f.discardAfterDays) || ruleFor(f.kind).defaultDays)),
  expiresOn: f.expiresOn || '', notes: (f.notes || '').trim()
});
export function addOpened(log, f) {
  const o = { id: newId('opn'), rowId: null, ...openedFields(f), discardedOn: '', source: 'device', dirty: true };
  return { ...log, opened: [o, ...(log.opened || [])] };
}
export function editOpened(log, id, f) { return { ...log, opened: touch(log.opened || [], id, openedFields(f)) }; }
// The old one is thrown out and a new one starts today with the same limit.
// The expiry date is not carried over: it was printed on the old pack.
export function replaceOpened(log, id, date) {
  const o = openedItems(log).find(x => x.id === id);
  return o ? addOpened(throwOut(log, id, date), { ...o, openedOn: date, expiresOn: '' }) : log;
}
// "28 days", or "one use" for a single-dose vial
const limitText = o => +o.discardAfterDays === 1 ? (o.kind === 'eye_drops' ? 'one use' : '1 day') : o.discardAfterDays + ' days';
const KIND_ICON = { eye_drops: '💧', cream_tube: '🧴', cream_pot: '🧴', liquid_medicine: '🥄', ear_nose_drops: '👃', lens_case: '👁', mascara: '💄', sponge: '🧽', toothbrush: '🪥' };
const kindIcon = k => KIND_ICON[k] || '💧';
export function throwOut(log, id, date) { return { ...log, opened: touch(log.opened || [], id, { discardedOn: date }) }; }
// Takes back "Thrown out" or "Replaced": the item is in use again, and the new
// one a replacement started (newId) is removed.
export function undoThrowOut(log, id, newId) {
  const back = { ...log, opened: touch(log.opened || [], id, { discardedOn: '' }) };
  return newId ? removeOpened(back, newId) : back;
}
export function removeOpened(log, id) { return { ...log, opened: touch(log.opened || [], id, { deleted: true }) }; }
// "Remind me tomorrow" on a throw-out ask: the key carries the day, so it comes back
export function throwOutKey(o, today) { return 'opened-out:' + o.id + ':' + today; }
export function removeRemedy(log, id) { return { ...log, remedies: touch(log.remedies, id, { deleted: true }) }; }

// ---------- evening weather notes (healthlog_alert_events, written at 18:00 JST) ----------
// The newest run's lines (max 3), shown until the next run replaces them.
// Lines are symptom-tied rules plus the hub's risk flags (R046).
export async function fetchWarnings(sb, uid) {
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const r = await sb.from('healthlog_alert_events').select('run_date,rank,line,weather_key,season')
    .eq('user_id', uid).gte('created_at', since)
    .order('run_date', { ascending: false }).order('rank', { ascending: true });
  if (r.error) return null;
  const rows = r.data || [];
  const runDate = rows.length ? rows[0].run_date : '';
  const run = rows.filter(x => x.run_date === runDate);
  return { runDate, lines: run.map(x => x.line), season: (run.find(x => x.season) || {}).season || '' };
}
export function warningKey(w) { return 'warnings:' + w.runDate; }
export function warningItems(log, w) {
  if (!w || !w.lines || !w.lines.length || isDismissed(log, warningKey(w))) return [];
  return [{ type: 'warning', key: warningKey(w), runDate: w.runDate, title: 'Weather note for tomorrow', sub: w.season ? 'Season: ' + w.season : 'From the 18:00 check', lines: w.lines }];
}

// ---------- hub reads: Home place, Setu comfort spots, dish ingredients ----------
// Home's lat/lng (akatsuki_places id 'home'); only needed for the Setu call.
export async function fetchHome(sb, uid) {
  const r = await sb.from('akatsuki_places').select('lat,lng,label')
    .eq('user_id', uid).eq('id', 'home').is('retired_at', null).maybeSingle();
  if (r.error || !r.data || r.data.lat == null || r.data.lng == null) return null;
  return { lat: r.data.lat, lng: r.data.lng, label: r.data.label || 'Home' };
}
// Setu's comfort/remedy spots near Home, open now (closed places never come back).
// Security invoker: must be called signed in.
export async function fetchNearby(sb, home) {
  const r = await sb.rpc('setu_comfort_spots_near', { p_lat: home.lat, p_lng: home.lng });
  if (r.error) return null;
  return { at: Date.now(), spots: r.data || [] };
}
// Ingredients for the Food Department dishes our remedies point at (fd_dish_id).
export async function fetchIngredients(sb, uid, dishIds) {
  if (!dishIds.length) return {};
  const r = await sb.from('akatsuki_food_dish_ingredients').select('dish_id,ingredient_name,emoji')
    .eq('user_id', uid).in('dish_id', dishIds);
  if (r.error) return null;
  const out = {};
  dishIds.forEach(id => { out[id] = []; });
  (r.data || []).forEach(x => { (out[x.dish_id] = out[x.dish_id] || []).push((x.emoji ? x.emoji + ' ' : '') + x.ingredient_name); });
  return out;
}
export function fdDishIds(log) {
  return [...new Set(remedies(log).map(r => r.fdDishId).filter(Boolean))];
}
function fmtDistance(m) { return m < 1000 ? Math.round(m / 10) * 10 + ' m' : (Math.round(m / 100) / 10) + ' km'; }
// The brief's line: "Nearby: <name>, <distance> — <dish>", plus Setu's open state.
export function nearbyLine(spot) {
  const state = spot.open_state === 'closes_soon' ? ' (closes soon)' : spot.open_state === 'unknown' ? ' (hours unknown)' : '';
  return 'Nearby: ' + spot.name + ', ' + fmtDistance(spot.distance_m || 0) + (spot.suggested_dish ? ' — ' + spot.suggested_dish : '') + state;
}

// ---------- inbox ----------
// Today's weather note first, then open "Did it help?" asks.
export function inboxItems(log, now, warnings) {
  const asks = remedies(log).filter(r => helpDue(log, r, now)).map(r => {
    const t = askAt(r);
    return {
      type: 'help', key: helpKey(r), remedy: r, at: t,
      title: 'Did the ' + r.name + ' help?',
      sub: [r.symptom ? 'For ' + r.symptom : '', 'taken ' + fmtDay(r.takenOn) + (r.takenAt ? ', ' + fmtTime(r.takenAt) : r.timeOfDay ? ', ' + r.timeOfDay : '')].filter(Boolean).join(' · ')
    };
  }).sort((a, b) => b.at - a.at);
  const today = dayKey(now);
  const outs = inUse(log, today).filter(x => x.germ.stage === 4 && !isDismissed(log, throwOutKey(x.item, today))).map(x => ({
    type: 'throwout', key: throwOutKey(x.item, today), item: x.item, germ: x.germ,
    title: 'Time to throw out ' + x.item.name,
    sub: x.germ.reason === 'expired'
      ? 'Pack expired ' + fmtDay(addDays(x.germ.discardOn, -1))
      : ruleFor(x.item.kind).start + ' ' + fmtDay(x.item.openedOn) + ' · past its limit of ' + limitText(x.item)
  }));
  return [...(warnings || []), ...outs, ...asks];
}

// ---------- merged timeline ----------
export function timeline(log, visits, limitDays, ingr) {
  const today = dayKey(new Date());
  const from = limitDays ? addDays(today, -limitDays) : '';
  const items = [];
  (visits || []).forEach(v => {
    if (!v.date || v.date < from) return;
    items.push({ type: 'visit', id: v.id, date: v.date, sortT: '12:00', icon: '🏥', title: v.concern || 'Clinic visit', sub: [v.clinic, v.doctor].filter(Boolean).join(' · ') });
  });
  symptoms(log).forEach(s => {
    if (s.startedOn < from && s.endedOn && s.endedOn < from) return;
    const days = daysBetween(s.startedOn, s.endedOn || today) + 1;
    items.push({
      type: 'symptom', id: s.id, date: s.startedOn, sortT: '00:00', icon: '🤒',
      title: s.symptom.charAt(0).toUpperCase() + s.symptom.slice(1),
      sub: [s.severity, s.fever ? 'fever' : '', s.notes].filter(Boolean).join(' · '),
      pill: s.endedOn ? (days === 1 ? '1 day' : days + ' days') : 'Open · day ' + days,
      tone: s.endedOn ? 'muted' : 'warn', open: !s.endedOn
    });
    if (s.endedOn && s.endedOn >= from) {
      items.push({ type: 'symptom-end', id: s.id + ':end', date: s.endedOn, sortT: '23:59', icon: '🌿', title: 'Better: ' + s.symptom, sub: 'after ' + (days === 1 ? '1 day' : days + ' days') });
    }
  });
  const now = new Date();
  remedies(log).forEach(r => {
    if (r.takenOn < from) return;
    const kind = KINDS.find(k => k.key === r.kind) || KINDS[0];
    const ask = helpPending(log, r) ? askAt(r) : null;
    items.push({
      type: 'remedy', id: r.id, date: r.takenOn, sortT: r.takenAt || TOD_TIME[(r.timeOfDay || '').toLowerCase()] || '12:00', icon: kind.emoji,
      title: r.name,
      sub: [r.takenAt ? fmtTime(r.takenAt) : r.timeOfDay, r.symptom ? 'for ' + r.symptom : '', r.placeName, r.notes].filter(Boolean).join(' · '),
      ingredients: r.fdDishId && ingr && ingr[r.fdDishId] && ingr[r.fdDishId].length ? ingr[r.fdDishId].join(' · ') : '',
      pill: r.effect ? EFFECT_LABEL[r.effect] + (r.reliefHours != null ? ' · ~' + r.reliefHours + ' h' : '') : ask && ask <= now ? 'In your inbox' : ask ? 'Ask ' + fmtWhen(ask) : '',
      tone: r.effect === 'good' ? 'good' : r.effect === 'some' ? 'some' : r.effect === 'none' ? 'muted' : 'info'
    });
  });
  openedItems(log).forEach(o => {
    if (o.openedOn >= from) {
      items.push({ type: 'opened', id: o.id, date: o.openedOn, sortT: '00:01', icon: kindIcon(o.kind), title: (ruleFor(o.kind).start === 'Opened' ? 'Opened ' : 'Started using ') + o.name,
        sub: 'throw out after ' + limitText(o) + (o.notes ? ' · ' + o.notes : '') });
    }
    if (o.discardedOn && o.discardedOn >= from) {
      items.push({ type: 'opened-end', id: o.id + ':out', date: o.discardedOn, sortT: '23:58', icon: '🗑️', title: 'Threw out ' + o.name,
        sub: 'after ' + (daysBetween(o.openedOn, o.discardedOn) + 1) + ' days' });
    }
  });
  const byDay = {};
  items.forEach(i => { (byDay[i.date] = byDay[i.date] || []).push(i); });
  return Object.keys(byDay).sort().reverse().map(date => ({
    date,
    label: date === today ? 'Today' : date === addDays(today, -1) ? 'Yesterday' : new Date(date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
    items: byDay[date].sort((a, b) => (a.sortT < b.sortT) - (a.sortT > b.sortT))
  }));
}

// ---------- sync ----------
function symptomFromRow(r) {
  return {
    id: r.local_id || r.id, rowId: r.id, symptom: r.symptom || '', startedOn: r.started_on, endedOn: r.ended_on || '',
    severity: r.severity || '', fever: !!r.fever, notes: r.notes || '', source: r.source || 'server'
  };
}
function symptomToRow(s, uid) {
  return {
    user_id: uid, local_id: s.id, symptom: s.symptom, started_on: s.startedOn, ended_on: s.endedOn || null,
    severity: s.severity || null, fever: !!s.fever, notes: s.notes || null, source: s.source || 'device',
    updated_at: new Date().toISOString()
  };
}
function remedyFromRow(r, symByRow) {
  return {
    id: r.local_id || r.id, rowId: r.id, name: r.name || '', kind: r.kind || 'dish',
    symptom: r.symptom || '', symptomId: (r.symptom_id && symByRow[r.symptom_id]) || '',
    takenOn: r.taken_on, takenAt: r.taken_at ? String(r.taken_at).slice(0, 5) : '', timeOfDay: r.time_of_day || '',
    effect: r.effect || '', reliefHours: r.relief_hours == null ? null : +r.relief_hours, notes: r.notes || '',
    placeName: r.place_name || '', fdDishId: r.fd_dish_id || null, setuSpotId: r.setu_spot_id || null,
    createdAt: r.created_at, source: r.source || 'server'
  };
}
function remedyToRow(r, uid, symRowId) {
  return {
    user_id: uid, local_id: r.id, name: r.name, kind: r.kind || 'dish', symptom: r.symptom || null,
    symptom_id: symRowId || null, taken_on: r.takenOn, taken_at: r.takenAt || null, time_of_day: r.timeOfDay || null,
    effect: r.effect || null, relief_hours: r.reliefHours, notes: r.notes || null, place_name: r.placeName || null,
    fd_dish_id: r.fdDishId || null, setu_spot_id: r.setuSpotId || null, source: r.source || 'device',
    updated_at: new Date().toISOString()
  };
}

function openedFromRow(r) {
  return {
    id: r.local_id || r.id, rowId: r.id, kind: r.kind || 'eye_drops', name: r.name || '',
    openedOn: r.opened_on, discardAfterDays: +r.discard_after_days || 28, expiresOn: r.expires_on || '',
    discardedOn: r.discarded_on || '', notes: r.notes || '', source: r.source || 'server'
  };
}
function openedToRow(o, uid) {
  return {
    user_id: uid, local_id: o.id, kind: o.kind || 'eye_drops', name: o.name, opened_on: o.openedOn,
    discard_after_days: o.discardAfterDays, expires_on: o.expiresOn || null, discarded_on: o.discardedOn || null,
    notes: o.notes || null, source: o.source || 'device', updated_at: new Date().toISOString()
  };
}
// Missing table (migration not applied yet) reads as empty, so the rest of the log still syncs.
const missingTable = e => e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|could not find the table/i.test(e.message || ''));

// Rows that came from the server (rowId) update by id, so a row whose
// local_id was never set is not duplicated; new rows upsert on local_id.
async function pushRows(sb, table, uid, items, toRow) {
  for (const it of items) {
    const row = toRow(it);
    const q = it.rowId
      ? sb.from(table).update(row).eq('id', it.rowId).eq('user_id', uid)
      : sb.from(table).upsert(row, { onConflict: 'user_id,local_id' });
    const r = await q;
    if (r.error) throw r.error;
  }
}
async function deleteRows(sb, table, uid, items) {
  for (const it of items) {
    const q = sb.from(table).delete().eq('user_id', uid);
    const r = it.rowId ? await q.eq('id', it.rowId) : await q.eq('local_id', it.id);
    if (r.error) throw r.error;
  }
}

export async function pullLog(sb, uid) {
  const since = addDays(dayKey(new Date()), -120);
  // dismissals: recent ones, plus every "Did it help?" skip (those never expire)
  const [sr, rr, dr, hr, or] = await Promise.all([
    sb.from('healthlog_symptoms').select('*').eq('user_id', uid).order('started_on', { ascending: false }),
    sb.from('healthlog_food_remedies').select('*').eq('user_id', uid).order('taken_on', { ascending: false }),
    sb.from('healthlog_dismissals').select('alert_key,alert_date').eq('user_id', uid).gte('alert_date', since),
    sb.from('healthlog_dismissals').select('alert_key,alert_date').eq('user_id', uid).like('alert_key', 'remedy-help:%'),
    sb.from('healthlog_opened_items').select('*').eq('user_id', uid).order('opened_on', { ascending: false })
  ]);
  if (sr.error) throw sr.error;
  if (rr.error) throw rr.error;
  if (dr.error) throw dr.error;
  if (hr.error) throw hr.error;
  if (or.error && !missingTable(or.error)) throw or.error;
  const seen = new Set();
  const dis = [...(dr.data || []), ...(hr.data || [])].filter(d => {
    const k = d.alert_key + '|' + d.alert_date;
    return seen.has(k) ? false : seen.add(k);
  });
  const syms = (sr.data || []).map(symptomFromRow);
  const symByRow = {};
  syms.forEach(s => { symByRow[s.rowId] = s.id; });
  return {
    symptoms: syms,
    remedies: (rr.data || []).map(r => remedyFromRow(r, symByRow)),
    dismissals: dis.map(d => ({ key: d.alert_key, date: d.alert_date })),
    opened: ((!or.error && or.data) || []).map(openedFromRow)
  };
}

// Push what changed here, then re-read. Returns the server copy; call
// rebase() with the live state afterwards so edits made mid-sync survive.
export async function syncLog(sb, uid, local) {
  try {
    const dirtySym = (local.symptoms || []).filter(s => s.dirty);
    await deleteRows(sb, 'healthlog_symptoms', uid, dirtySym.filter(s => s.deleted));
    await pushRows(sb, 'healthlog_symptoms', uid, dirtySym.filter(s => !s.deleted), s => symptomToRow(s, uid));

    const dirtyRem = (local.remedies || []).filter(r => r.dirty);
    await deleteRows(sb, 'healthlog_food_remedies', uid, dirtyRem.filter(r => r.deleted));
    const pushRem = dirtyRem.filter(r => !r.deleted);
    if (pushRem.length) {
      // symptom_id needs the symptom's row uuid, which new symptoms only have now
      const ids = await sb.from('healthlog_symptoms').select('id,local_id').eq('user_id', uid);
      if (ids.error) throw ids.error;
      const rowOf = {};
      (ids.data || []).forEach(x => { rowOf[x.local_id || x.id] = x.id; });
      await pushRows(sb, 'healthlog_food_remedies', uid, pushRem, r => remedyToRow(r, uid, rowOf[r.symptomId]));
    }

    const dirtyOpen = (local.opened || []).filter(o => o.dirty);
    await deleteRows(sb, 'healthlog_opened_items', uid, dirtyOpen.filter(o => o.deleted));
    await pushRows(sb, 'healthlog_opened_items', uid, dirtyOpen.filter(o => !o.deleted), o => openedToRow(o, uid));

    const dis = (local.dismissals || []).filter(d => d.dirty);
    if (dis.length) {
      const r = await sb.from('healthlog_dismissals').upsert(
        dis.map(d => ({ user_id: uid, alert_key: d.key, alert_date: d.date })),
        { onConflict: 'user_id,alert_key,alert_date', ignoreDuplicates: true });
      if (r.error) throw r.error;
    }
    return { ok: true, log: await pullLog(sb, uid) };
  } catch (e) {
    return { ok: false, msg: (e && e.message) || String(e) };
  }
}

// Server copy + anything dirty in the live state that this sync did not send
// (changed while it was in flight). Mutations always make new objects, so an
// item identical to the one in `sent` is now on the server.
export function rebase(server, live, sent) {
  const keep = (srv, loc, was, key) => {
    const old = new Set(was || []);
    const dirty = (loc || []).filter(x => x.dirty && !old.has(x));
    const ids = new Set(dirty.map(x => x[key]));
    return [...dirty, ...srv.filter(x => !ids.has(x[key]))];
  };
  return {
    symptoms: keep(server.symptoms, live.symptoms, sent.symptoms, 'id'),
    remedies: keep(server.remedies, live.remedies, sent.remedies, 'id'),
    dismissals: keep(server.dismissals, live.dismissals, sent.dismissals, 'key'),
    opened: keep(server.opened || [], live.opened, sent.opened, 'id')
  };
}

// Everything of this user's in the log tables. Hub-flag events have no rule
// to cascade from, so events are deleted directly.
export async function deleteAll(sb, uid) {
  for (const t of ['healthlog_food_remedies', 'healthlog_symptoms', 'healthlog_dismissals', 'healthlog_alert_events', 'healthlog_alert_rules', 'healthlog_opened_items']) {
    const r = await sb.from(t).delete().eq('user_id', uid);
    if (r.error && !(t === 'healthlog_opened_items' && missingTable(r.error))) throw r.error;
  }
  resetLog();
}

export const UNDO_MS = 10000;

// ---------- pictures for opened items ----------
// Plain boxes in a 64 × 88 px frame: [x, y, width, height, radius, colour, bend].
// 'tint' is the part that discolours with age; `bend` tilts it as it wears.
// `area` is where germs sit, in percent of the frame.
const CAP = 'var(--hl-label)', NECK = 'var(--hl-muted)';
const DROPPER = {
  parts: [[24, 3, 16, 12, '4px 4px 2px 2px', CAP], [28, 14, 8, 9, '2px', NECK], [14, 22, 36, 61, '12px 12px 10px 10px', 'tint']],
  area: { left: 26, top: 34, w: 46, h: 56 }
};
const PICTURES = {
  eye_drops: DROPPER,
  ear_nose_drops: DROPPER,
  cream_tube: {
    parts: [[13, 4, 38, 7, '2px', NECK], [14, 11, 36, 58, '3px 3px 15px 15px', 'tint'], [24, 69, 16, 14, '2px 2px 4px 4px', CAP]],
    area: { left: 25, top: 16, w: 44, h: 56 }
  },
  cream_pot: {
    parts: [[9, 28, 46, 13, '5px', CAP], [12, 41, 40, 36, '3px 3px 12px 12px', 'tint']],
    area: { left: 21, top: 48, w: 52, h: 33 }
  },
  liquid_medicine: {
    parts: [[23, 3, 18, 11, '3px', CAP], [26, 14, 12, 9, '1px', NECK], [11, 23, 42, 60, '14px 14px 8px 8px', 'tint'], [15, 45, 34, 20, '3px', 'var(--hl-card)']],
    area: { left: 20, top: 34, w: 54, h: 54 }
  },
  lens_case: {
    parts: [[24, 41, 16, 8, '2px', NECK], [3, 31, 28, 28, '50%', 'tint'], [33, 31, 28, 28, '50%', 'tint']],
    area: { left: 9, top: 40, w: 76, h: 22 }
  },
  mascara: {
    parts: [[23, 4, 18, 35, '5px 5px 2px 2px', CAP], [23, 40, 18, 44, '2px 2px 5px 5px', 'tint']],
    area: { left: 37, top: 48, w: 19, h: 42 }
  },
  sponge: {
    parts: [[5, 32, 54, 34, '8px', 'tint'], [5, 57, 54, 10, '1px 1px 8px 8px', '#4f7f5c']],
    area: { left: 11, top: 39, w: 72, h: 32 }
  },
  toothbrush: {
    parts: [[21, 4, 9, 80, '5px', CAP], ...[-2, -1, 0, 1, 2].map(i => [29, 16 + i * 5, 17, 4, '1px', 'tint', i])],
    area: { left: 45, top: 6, w: 26, h: 28 }
  }
};

// ---------- view model (same bindings on desktop and mobile) ----------
// `c` is the page component: c.state.{log, logForm, lf, lfErr, helpHours, logDays},
// c.setState, c.saveLog(log), c.M (healthlog-data.js).
export function logVals(c) {
  const st = c.state, log = st.log || emptyLog(), now = new Date();
  const today = dayKey(now);
  const lf = st.lf || {};
  const set = patch => c.setState({ lf: { ...lf, ...patch }, lfErr: '' });
  const tone = yes => ({
    bg: yes ? 'linear-gradient(135deg,var(--hl-h1),var(--hl-h1d))' : 'transparent',
    col: yes ? '#ffffff' : 'var(--hl-label)',
    bd: yes ? 'transparent' : 'var(--hl-line)'
  });
  const pillTone = {
    warn: ['#c2410c', '#ea580c'], good: ['var(--hl-h3d)', '#16a34a'], some: ['#b45309', '#d97706'],
    info: ['#1d4ed8', '#2563eb'], muted: ['var(--hl-label)', '#64748b']
  };
  const open = openSymptoms(log);
  const openForm = (kind, prefill) => c.setState({
    logForm: kind, lfErr: '',
    lf: kind === 'symptom'
      ? { symptom: '', startedOn: today, severity: 'mild', fever: false, notes: '' }
      : kind === 'opened'
      ? { name: '', kind: 'eye_drops', openedOn: today, discardAfterDays: String(RULES.eye_drops.defaultDays), expiresOn: '', notes: '' }
      : { name: '', kind: 'dish', symptomId: open.length ? open[0].id : '', takenOn: today, takenAt: nowHHMM(now), placeName: '', notes: '', ...(prefill || {}) }
  });

  // ---- "Thrown out" / "Replaced", with a few seconds to take it back
  const dispose = (o, replaced) => {
    const next = replaced ? replaceOpened(c.state.log, o.id, today) : throwOut(c.state.log, o.id, today);
    if (next === c.state.log) return;
    c.saveLog(next);
    clearTimeout(c._undoT);
    c.setState({ undo: { id: o.id, newId: replaced ? next.opened[0].id : '', text: (replaced ? 'Replaced ' : 'Threw out ') + o.name } });
    c._undoT = setTimeout(() => c.setState({ undo: null }), UNDO_MS);
  };
  const undoVals = {
    showUndo: !!st.undo, undoText: st.undo ? st.undo.text : '',
    onUndo: () => {
      const u = c.state.undo;
      if (!u) return;
      clearTimeout(c._undoT);
      c.saveLog(undoThrowOut(c.state.log, u.id, u.newId));
      c.setState({ undo: null });
    }
  };

  const inbox = inboxItems(log, now, warningItems(log, st.warn)).map(it => {
    if (it.type === 'warning') {
      const spot = open.length && st.nearby && st.nearby.spots.length ? st.nearby.spots[0] : null;
      return {
        ...it, icon: '🌤️', isHelp: false, isWarning: true, isThrowOut: false,
        lines: it.lines.map((text, i) => ({ text, key: 'l' + i })),
        hasNearby: !!spot,
        nearbyText: spot ? nearbyLine(spot) : '',
        hasMap: !!(spot && spot.map_link), mapLink: (spot && spot.map_link) || '',
        onLogNearby: () => spot && openForm('remedy', {
          name: spot.suggested_dish || spot.name, kind: 'restaurant_meal', placeName: spot.name, setuSpotId: spot.setu_spot_id
        }),
        onDismiss: () => c.saveLog(dismiss(c.state.log, it.key, it.runDate))
      };
    }
    if (it.type === 'throwout') {
      return {
        ...it, icon: kindIcon(it.item.kind), isHelp: false, isWarning: false, isThrowOut: true, lines: [],
        canReplace: !!ruleFor(it.item.kind).replace,
        onReplaced: () => dispose(it.item, true),
        onThrownOut: () => dispose(it.item, false),
        onLater: () => c.saveLog(dismiss(c.state.log, it.key, today))
      };
    }
    const r = it.remedy, hrs = (st.helpHours || {})[r.id] ?? '';
    const answer = eff => c.saveLog(answerRemedy(c.state.log, r.id, eff, (c.state.helpHours || {})[r.id]));
    return {
      ...it, icon: '🍵', isHelp: true, isWarning: false, isThrowOut: false, lines: [],
      hours: hrs,
      onHours: e => c.setState({ helpHours: { ...(c.state.helpHours || {}), [r.id]: e.target.value } }),
      answers: ANSWERS.map(a => ({ label: a.label, onPick: () => answer(a.effect) })),
      onSkip: () => c.saveLog(skipRemedy(c.state.log, r.id))
    };
  });

  const days = st.logDays || 30;
  const tl = timeline(log, st.visits, days, st.ingr).map(g => ({
    ...g,
    items: g.items.map(i => {
      const t = pillTone[i.tone] || pillTone.info;
      return {
        ...i,
        hasPill: !!i.pill,
        hasIngredients: !!i.ingredients,
        pillCol: t[0], pillBg: 'color-mix(in srgb,' + t[1] + ' 12%,transparent)',
        canEnd: i.type === 'symptom' && !!i.open,
        canDelete: i.type === 'symptom' || i.type === 'remedy',
        onEnd: () => c.saveLog(endSymptom(c.state.log, i.id, today)),
        onDelete: () => {
          if (c.state.confirmLogDel !== i.id) { c.setState({ confirmLogDel: i.id }); return; }
          c.setState({ confirmLogDel: '' });
          c.saveLog(i.type === 'symptom' ? removeSymptom(c.state.log, i.id) : removeRemedy(c.state.log, i.id));
        },
        delLabel: st.confirmLogDel === i.id ? 'Delete?' : '🗑'
      };
    })
  }));

  // ---- opened items (germ view)
  const germTone = {
    good: ['var(--hl-h3d)', '#16a34a', '#86efac'], some: ['#b45309', '#d97706', '#a3a35c'],
    warn: ['#c2410c', '#ea580c', '#84a332'], bad: ['#b91c1c', '#dc2626', '#4d7c0f']
  };
  // The picture of an item on a given day: tinted more as it ages, with germs that
  // multiply (or, where the limit is about wear, parts that bend out of shape).
  // In the last two stages the germs also wriggle; `moving` caps how many do, so a
  // long list stays light on a phone. Pages switch it off for reduced motion.
  const picture = (o, g, moving = 12) => {
    const t = germTone[g.tone], wear = !!ruleFor(o.kind).wear, pic = PICTURES[o.kind] || PICTURES.eye_drops, a = Math.min(1, g.age);
    const tint = 'color-mix(in srgb,' + (wear ? '#8d7f6f' : t[2]) + ' ' + Math.round(6 + a * 46) + '%,#dbeafe)';
    return {
      parts: pic.parts.map((p, i) => ({
        x: p[0], y: p[1], w: p[2], h: p[3], r: p[4], bg: p[5] === 'tint' ? tint : p[5],
        bd: p[5] === 'tint' ? '1.5px solid var(--hl-line)' : 'none',
        rot: p[6] ? Math.round(p[6] * a * 180) / 10 : 0, key: 'p' + i
      })),
      dots: germDots(o.id, wear ? 0 : g.dots, pic.area).map((d, i) => ({
        ...d, col: t[2],
        anim: g.stage >= 3 && i < moving ? 'hlGerm' + (i % 3) + ' ' + (1.4 + (i * 7 % 5) * 0.3).toFixed(1) + 's ease-in-out -' + (i * 3 % 7 * 0.4).toFixed(1) + 's infinite alternate' : 'none'
      }))
    };
  };
  const openedVM = inUse(log, today).map(({ item: o, germ: g }) => {
    const t = germTone[g.tone], rule = ruleFor(o.kind);
    const pct = Math.min(100, Math.round(Math.min(g.day - 1, g.days) / g.days * 100));
    return {
      id: o.id, name: o.name,
      sub: rule.start + ' ' + fmtDay(o.openedOn) + ' · ' + (g.stage === 4 ? (g.reason === 'expired' ? 'pack expired' : 'past ' + limitText(o)) : 'day ' + g.day + ' of ' + g.days),
      due: g.stage === 4 ? 'Throw it out' : g.daysLeft === 1 ? 'Throw out by tomorrow' : 'Throw out by ' + fmtDay(g.discardOn),
      stageLabel: g.label, pillCol: t[0], pillBg: 'color-mix(in srgb,' + t[1] + ' 14%,transparent)',
      barPct: g.stage === 4 ? 100 : pct, barBg: t[1],
      ...picture(o, g), peekLabel: 'See how ' + o.name + ' ages',
      onPeek: () => c.setState({ peek: { id: o.id, day: null } }),
      canReplace: !!rule.replace,
      onReplaced: () => dispose(o, true),
      onThrownOut: () => dispose(o, false),
      onEdit: () => c.setState({
        logForm: 'opened', lfErr: '', confirmLogDel: '',
        lf: { editId: o.id, kind: o.kind, name: o.name, openedOn: o.openedOn, discardAfterDays: String(o.discardAfterDays), expiresOn: o.expiresOn, notes: o.notes }
      }),
      onDelete: () => {
        if (c.state.confirmLogDel !== o.id) { c.setState({ confirmLogDel: o.id }); return; }
        c.setState({ confirmLogDel: '' });
        c.saveLog(removeOpened(c.state.log, o.id));
      },
      delLabel: st.confirmLogDel === o.id ? 'Delete?' : '🗑'
    };
  });

  // ---- Home: the item most in need of attention, once it is at least halfway
  const worst = inUse(log, today).filter(x => x.germ.stage >= 2).sort((a, b) => b.germ.stage - a.germ.stage || b.germ.age - a.germ.age);
  const worstVM = worst.length ? openedVM.find(o => o.id === worst[0].item.id) : null;
  const homeVals = {
    showWorst: !!worstVM, worst: worstVM || { parts: [], dots: [] },
    worstMore: worst.length > 1 ? '+' + (worst.length - 1) + ' more to watch' : 'All items',
    // no need to say "1 thing is waiting" right above the picture of that thing
    showInboxBanner: inbox.length > 0 && !(worstVM && inbox.length === 1 && inbox[0].type === 'throwout' && inbox[0].item.id === worstVM.id)
  };

  // ---- the slider: one item, large, on any day from opening to past its limit
  const peekVals = (() => {
    const o = st.peek && openedItems(log).find(x => x.id === st.peek.id && !x.discardedOn);
    if (!o) return { peekOpen: false };
    const end = Math.max(1, daysBetween(o.openedOn, germStage(o, o.openedOn).discardOn));
    const nowDay = Math.max(0, daysBetween(o.openedOn, today));
    const max = Math.max(end, nowDay) + Math.max(1, Math.ceil(end / 4));
    const at = Math.min(max, Math.max(0, st.peek.day == null ? nowDay : st.peek.day));
    const date = addDays(o.openedOn, at), g = germStage(o, date), t = germTone[g.tone], rule = ruleFor(o.kind);
    const off = at - nowDay, n = Math.abs(off), left = end - at;
    const go = d => () => c.setState({ peek: { id: o.id, day: d } });
    const days = k => k === 1 ? '1 day' : k + ' days';
    return {
      peekOpen: true, peekName: o.name, ...Object.fromEntries(Object.entries(picture(o, g, 60)).map(([k, v]) => ['peek_' + k, v])),
      peekDate: (off === 0 ? 'Today' : off > 0 ? 'In ' + days(n) : days(n) + ' ago') + ' · ' + fmtDay(date),
      peekStage: g.label, peekCol: t[0], peekBg: 'color-mix(in srgb,' + t[1] + ' 14%,transparent)', peekBar: t[1],
      peekLeft: left > 0 ? days(left) + ' before its throw-out day' : left === 0 ? 'Its throw-out day' : days(-left) + ' past its throw-out day',
      peekMax: String(max), peekFill: Math.round(at / max * 1000) / 10, peekAt: String(at), onPeekAt: e => go(+e.target.value)(),
      peekJumps: [[rule.start, 0], ['Today', nowDay], ['Throw-out day', end]].map(([label, d]) => ({ label, ...tone(at === d), onPick: go(d) })),
      peekNote: rule.wear
        ? 'The bristles bend as they wear. This shows the limit you set, not your own brush.'
        : 'On the real one you would see nothing. This shows the limit you set, not a measurement.',
      onPeekClose: () => c.setState({ peek: null })
    };
  })();

  const lfRule = ruleFor(lf.kind);
  const save = () => {
    if (st.logForm === 'opened') {
      if (!lfRule.nameOptional && !(lf.name || '').trim()) { c.setState({ lfErr: lfRule.ask + ' Add the name so you can tell it apart.' }); return; }
      if (!lf.openedOn) { c.setState({ lfErr: lfRule.start === 'Opened' ? 'Pick the day you opened it.' : 'Pick the day you first used it.' }); return; }
      c.saveLog(lf.editId ? editOpened(c.state.log, lf.editId, lf) : addOpened(c.state.log, lf));
      c.setState({ logForm: '', lf: {}, lfErr: '' });
      return;
    }
    if (st.logForm === 'symptom') {
      if (!(lf.symptom || '').trim()) { c.setState({ lfErr: 'What are you feeling? Add a word or two.' }); return; }
      if (!lf.startedOn) { c.setState({ lfErr: 'Pick the day it started.' }); return; }
      c.saveLog(addSymptom(c.state.log, lf));
    } else {
      if (!(lf.name || '').trim()) { c.setState({ lfErr: 'What did you have? Add its name.' }); return; }
      if (!lf.takenOn) { c.setState({ lfErr: 'Pick the day you had it.' }); return; }
      c.saveLog(addRemedy(c.state.log, lf));
    }
    c.setState({ logForm: '', lf: {}, lfErr: '' });
  };
  const symOpts = [{ id: '', label: 'None' }, ...open.map(s => ({ id: s.id, label: s.symptom }))];

  return {
    inbox, inboxCount: inbox.length, hasInbox: inbox.length > 0, noInbox: inbox.length === 0,
    inboxBannerText: inbox.length === 1 ? '1 thing is waiting for you' : inbox.length + ' things are waiting for you',
    openSymptomsLabel: open.length ? 'Open: ' + open.map(s => s.symptom).join(', ') : 'No open symptoms',
    logTimeline: tl, logEmpty: tl.length === 0,
    logMoreLabel: 'Show ' + (days + 60) + ' days',
    onLogMore: () => c.setState({ logDays: days + 60 }),
    onAddSymptom: () => openForm('symptom'),
    onAddRemedy: () => openForm('remedy'),
    logFormOpen: !!st.logForm,
    logFormSymptom: st.logForm === 'symptom',
    logFormRemedy: st.logForm === 'remedy',
    logFormOpened: st.logForm === 'opened',
    logFormTitle: st.logForm === 'symptom' ? 'Log a symptom' : st.logForm === 'opened' ? (lf.editId ? 'Edit item' : 'Add an opened item') : 'Log a food remedy',
    // opened items
    ...homeVals, ...peekVals, ...undoVals,
    opened: openedVM, hasOpened: openedVM.length > 0, noOpened: openedVM.length === 0,
    lfItemBtns: Object.keys(RULES).map(k => ({ label: RULES[k].label, ...tone(lf.kind === k), onPick: () => set({ kind: k, discardAfterDays: String(RULES[k].defaultDays) }) })),
    lfItemAsk: lfRule.ask, lfItemExample: lfRule.example, lfItemStart: lfRule.start + ' on', lfItemBasis: lfRule.basis,
    onAddOpened: () => openForm('opened'),
    lfOpenedOn: lf.openedOn || '', onLfOpenedOn: e => set({ openedOn: e.target.value }),
    lfDays: lf.discardAfterDays || '', onLfDays: e => set({ discardAfterDays: e.target.value }),
    lfDayBtns: lfRule.presets.map(pr => ({ label: pr.label, ...tone(String(lf.discardAfterDays) === String(pr.days)), onPick: () => set({ discardAfterDays: String(pr.days) }) })),
    lfExpires: lf.expiresOn || '', onLfExpires: e => set({ expiresOn: e.target.value }),
    lfDiscardHint: (() => {
      if (st.logForm !== 'opened' || !lf.openedOn) return '';
      const g = germStage({ openedOn: lf.openedOn, discardAfterDays: lf.discardAfterDays, expiresOn: lf.expiresOn }, today);
      return g.stage === 4 ? 'That is already past its limit — it will show as "Throw out".' : 'Throw out by ' + fmtDay(g.discardOn) + '.';
    })(),
    onLogClose: () => c.setState({ logForm: '', lfErr: '' }),
    onLogSave: save,
    lfErr: st.lfErr || false,
    // the field the error is about turns red, like the visit form
    lfSymptomBd: st.lfErr && !(lf.symptom || '').trim() ? '#dc2626' : 'var(--hl-line)',
    lfSymptomRing: st.lfErr && !(lf.symptom || '').trim() ? '0 0 0 3px color-mix(in srgb,#dc2626 22%,transparent)' : 'none',
    lfNameBd: st.lfErr && !(lf.name || '').trim() ? '#dc2626' : 'var(--hl-line)',
    lfNameRing: st.lfErr && !(lf.name || '').trim() ? '0 0 0 3px color-mix(in srgb,#dc2626 22%,transparent)' : 'none',
    // symptom form
    lfSymptom: lf.symptom || '', onLfSymptom: e => set({ symptom: e.target.value }),
    lfStarted: lf.startedOn || '', onLfStarted: e => set({ startedOn: e.target.value }),
    lfSevBtns: SEVERITY.map(s => ({ label: s.charAt(0).toUpperCase() + s.slice(1), ...tone(lf.severity === s), onPick: () => set({ severity: lf.severity === s ? '' : s }) })),
    lfFeverBtn: { label: lf.fever ? '🌡 Fever: yes' : '🌡 Fever: no', ...tone(!!lf.fever), onPick: () => set({ fever: !lf.fever }) },
    lfNotes: lf.notes || '', onLfNotes: e => set({ notes: e.target.value }),
    // remedy form
    lfName: lf.name || '', onLfName: e => set({ name: e.target.value }),
    lfKindBtns: KINDS.map(k => ({ label: k.emoji + ' ' + k.label, ...tone(lf.kind === k.key), onPick: () => set({ kind: k.key }) })),
    lfSymBtns: symOpts.map(o => ({ label: o.label, ...tone((lf.symptomId || '') === o.id), onPick: () => set({ symptomId: o.id }) })),
    lfTakenOn: lf.takenOn || '', onLfTakenOn: e => set({ takenOn: e.target.value }),
    lfTakenAt: lf.takenAt || '', onLfTakenAt: e => set({ takenAt: e.target.value }),
    lfPlace: lf.placeName || '', onLfPlace: e => set({ placeName: e.target.value }),
    lfAskHint: (() => {
      if (st.logForm !== 'remedy' || !lf.takenOn) return '';
      const t = askAt({ takenOn: lf.takenOn, takenAt: lf.takenAt, createdAt: now.toISOString() });
      return t ? "We'll ask if it helped " + fmtWhen(t) + '.' : '';
    })()
  };
}

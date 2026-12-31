// HealthLog — germ view: rules and stages for things that get riskier once opened.
//
// Germs are invisible, so an opened bottle looks the same on day 1 and day 60.
// This module turns "opened on / throw out after / pack expiry" into a stage
// the app can draw. Health Log owns these rules; other apps are meant to borrow
// them later through Akatsuki, so keep this file free of UI and storage code.
//
// The stage follows the stated rule (the leaflet's discard time), not a
// measurement: the picture exaggerates on purpose, the dates do not.

export const RULES = {
  eye_drops: {
    label: 'Eye drops',
    clock: 'opened',
    defaultDays: 28,
    presets: [
      { days: 1, label: 'Single-dose vial' },
      { days: 28, label: '4 weeks' },
      { days: 90, label: '3 months' }
    ],
    basis: 'Most multi-dose eye drops say to throw the bottle out 4 weeks after opening; single-dose vials are for one use. If the leaflet says something else, use that.'
  }
};

// 0 → 4. `dots` is how many germs the picture shows at that stage.
export const STAGES = [
  { stage: 0, label: 'Fresh', tone: 'good', dots: 0 },
  { stage: 1, label: 'Fine', tone: 'good', dots: 5 },
  { stage: 2, label: 'Halfway', tone: 'some', dots: 12 },
  { stage: 3, label: 'Throw out soon', tone: 'warn', dots: 22 },
  { stage: 4, label: 'Throw out', tone: 'bad', dots: 38 }
];

const DAY_MS = 86400000;
const dayNum = s => Math.round(new Date(s + 'T00:00:00').getTime() / DAY_MS);
const fromNum = n => {
  const d = new Date(n * DAY_MS);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
};

// item: { openedOn, discardAfterDays, expiresOn?, discardedOn? }, today: 'YYYY-MM-DD'
// → { stage, label, tone, dots, day, days, discardOn, daysLeft, reason }
//   day        1 on the opening day
//   discardOn  first day it should no longer be used
//   reason     'open' while counting down, 'limit' past the opened limit, 'expired' past the pack date
export function germStage(item, today) {
  const days = Math.max(1, +item.discardAfterDays || 28);
  const opened = dayNum(item.openedOn), now = dayNum(today);
  let discard = opened + days, reason = 'limit';
  // a printed expiry date is the last good day
  if (item.expiresOn) {
    const exp = dayNum(item.expiresOn) + 1;
    if (exp < discard) { discard = exp; reason = 'expired'; }
  }
  const elapsed = Math.max(0, now - opened);
  const daysLeft = discard - now;
  let stage;
  if (daysLeft <= 0) stage = 4;
  else {
    const f = elapsed / (discard - opened);
    stage = daysLeft <= 3 && discard - opened > 3 ? 3 : f < 0.25 ? 0 : f < 0.5 ? 1 : f < 0.75 ? 2 : 3;
  }
  const s = STAGES[stage];
  return {
    stage, label: s.label, tone: s.tone, dots: s.dots,
    day: elapsed + 1, days, discardOn: fromNum(discard), daysLeft,
    reason: stage === 4 ? reason : 'open'
  };
}

// Germ dots for the picture: fixed per item (seeded by its id) so they don't
// jump around on every render, and more of them as the stage rises.
// Positions are percentages of the picture box.
export function germDots(seed, count) {
  let h = 2166136261;
  for (const ch of String(seed)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 10000) / 10000; };
  const out = [];
  for (let i = 0; i < count; i++) {
    // the first dozen sit on the bottle, later ones spill around it
    const spill = i >= 12;
    out.push({
      left: spill ? 4 + rnd() * 88 : 26 + rnd() * 46,
      top: spill ? 8 + rnd() * 86 : 34 + rnd() * 56,
      size: 3 + Math.round(rnd() * 4),
      key: 'g' + i
    });
  }
  return out;
}

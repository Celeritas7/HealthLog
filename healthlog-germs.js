// HealthLog — germ view: rules and stages for things that get riskier once opened.
//
// Germs are invisible, so an opened bottle looks the same on day 1 and day 60.
// This module turns "opened on / throw out after / pack expiry" into a stage
// the app can draw. Health Log owns these rules; other apps are meant to borrow
// them later through Akatsuki, so keep this file free of UI and storage code.
//
// The stage follows the stated rule (the leaflet's discard time), not a
// measurement: the picture exaggerates on purpose, the dates do not.

// Each rule:
//   start         what starts the clock, as the card says it
//   defaultDays   suggested limit; presets are the quick choices
//   ask           what the form asks for; nameOptional = the label will do as a name
//   replace       true for things you swap for a new one, so the clock can restart
//   wear          true when the limit is about wear, not germs (no germs drawn)
//   basis         where the limit comes from, in plain words
// The limits are typical published figures, and guides differ; the leaflet or
// label on the product always wins, and every item can have its own number.
export const RULES = {
  eye_drops: {
    label: 'Eye drops', start: 'Opened', defaultDays: 28,
    ask: 'Which eye drops?', example: 'Name on the bottle, e.g. Hyalein 0.1%',
    presets: [{ days: 1, label: 'Single-dose vial' }, { days: 7, label: '1 week' }, { days: 28, label: '4 weeks' }, { days: 90, label: '3 months' }],
    basis: 'Most multi-dose eye drops say to throw the bottle out 4 weeks after opening; single-dose vials are for one use. Some guides give antibiotic eye drops only 1 week.'
  },
  cream_tube: {
    label: 'Cream in a tube', start: 'Opened', defaultDays: 90,
    ask: 'Which cream or ointment?', example: 'Name on the tube',
    presets: [{ days: 28, label: '4 weeks' }, { days: 90, label: '3 months' }, { days: 180, label: '6 months' }],
    basis: 'NHS guides give creams and ointments in a tube 3 to 6 months after opening. This starts from the shorter one.'
  },
  cream_pot: {
    label: 'Cream in a pot', start: 'Opened', defaultDays: 28,
    ask: 'Which cream or ointment?', example: 'Name on the pot',
    presets: [{ days: 28, label: '4 weeks' }, { days: 90, label: '3 months' }],
    basis: 'Fingers go into a pot, so it gets less time than a tube: NHS guides give 1 to 3 months. This starts from the shorter one.'
  },
  liquid_medicine: {
    label: 'Liquid medicine', start: 'Opened', defaultDays: 180,
    ask: 'Which medicine?', example: 'Name on the bottle',
    presets: [{ days: 7, label: '1 week' }, { days: 28, label: '4 weeks' }, { days: 90, label: '3 months' }, { days: 180, label: '6 months' }],
    basis: 'NHS guides allow syrups up to 6 months after opening, but many bottles say less. Antibiotic syrups mixed at the pharmacy last only days, so use the date on the label.'
  },
  ear_nose_drops: {
    label: 'Ear or nose drops', start: 'Opened', defaultDays: 90,
    ask: 'Which drops or spray?', example: 'Name on the bottle',
    presets: [{ days: 28, label: '4 weeks' }, { days: 90, label: '3 months' }],
    basis: 'NHS guides differ: some give ear drops and nose sprays 3 months after opening, others 1 month.'
  },
  lens_case: {
    label: 'Contact lens case', start: 'First used', defaultDays: 90, nameOptional: true, replace: true,
    ask: 'Name (optional)', example: 'Contact lens case',
    presets: [{ days: 28, label: '4 weeks' }, { days: 90, label: '3 months' }],
    basis: 'The CDC says to replace the case at least every 3 months. Empty it and use fresh solution every time.'
  },
  mascara: {
    label: 'Mascara', start: 'Opened', defaultDays: 90, nameOptional: true, replace: true,
    ask: 'Name (optional)', example: 'Mascara',
    presets: [{ days: 60, label: '2 months' }, { days: 90, label: '3 months' }, { days: 120, label: '4 months' }],
    basis: 'The FDA notes that makers usually advise 2 to 4 months: the wand carries germs back into the tube each time.'
  },
  sponge: {
    label: 'Kitchen sponge', start: 'First used', defaultDays: 7, nameOptional: true, replace: true,
    ask: 'Name (optional)', example: 'Kitchen sponge',
    presets: [{ days: 7, label: '1 week' }, { days: 14, label: '2 weeks' }],
    basis: 'US dietitians (Eat Right) suggest a new sponge every 1 to 2 weeks. How it looks is not a reliable sign.'
  },
  toothbrush: {
    label: 'Toothbrush', start: 'First used', defaultDays: 90, nameOptional: true, replace: true, wear: true,
    ask: 'Name (optional)', example: 'Toothbrush',
    presets: [{ days: 90, label: '3 months' }, { days: 120, label: '4 months' }],
    basis: 'The ADA says to replace it every 3 to 4 months, or sooner if the bristles fray. This one is about worn bristles, so the picture shows wear, not germs.'
  }
};
// An unknown kind (from a newer app version) falls back to the eye-drop rule.
export function ruleFor(kind) { return Object.hasOwn(RULES, kind) ? RULES[kind] : RULES.eye_drops; }

// 0 → 4. `dots` is how many germs the picture shows when that stage begins
// (0, 25, 50, 75 and 100% of the limit); in between they grow day by day.
export const STAGES = [
  { stage: 0, label: 'Fresh', tone: 'good', dots: 0 },
  { stage: 1, label: 'Fine', tone: 'good', dots: 5 },
  { stage: 2, label: 'Halfway', tone: 'some', dots: 12 },
  { stage: 3, label: 'Throw out soon', tone: 'warn', dots: 22 },
  { stage: 4, label: 'Throw out', tone: 'bad', dots: 38 }
];

// How many germs to draw at `age`, the share of the limit used up. Past the
// limit they keep growing, up to half as long again.
export function germCount(age) {
  const a = Math.min(1.5, Math.max(0, age));
  if (a >= 1) return Math.round(STAGES[4].dots + (a - 1) * 2 * 22);
  const i = Math.floor(a * 4), from = STAGES[i].dots, to = STAGES[i + 1].dots;
  return Math.round(from + (to - from) * (a * 4 - i));
}

const DAY_MS = 86400000;
const dayNum = s => Math.round(new Date(s + 'T00:00:00').getTime() / DAY_MS);
const fromNum = n => {
  const d = new Date(n * DAY_MS);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
};

// item: { openedOn, discardAfterDays, expiresOn?, discardedOn? }, today: 'YYYY-MM-DD'
// → { stage, label, tone, dots, age, day, days, discardOn, daysLeft, reason }
//   age        share of the limit used up: 0 when opened, 1 on the discard day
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
  const age = elapsed / Math.max(1, discard - opened);
  let stage;
  if (daysLeft <= 0) stage = 4;
  else stage = daysLeft <= Math.min(3, Math.ceil((discard - opened) / 4)) && discard - opened > 3 ? 3 : age < 0.25 ? 0 : age < 0.5 ? 1 : age < 0.75 ? 2 : 3;
  const s = STAGES[stage];
  return {
    stage, label: s.label, tone: s.tone, dots: germCount(age), age,
    day: elapsed + 1, days, discardOn: fromNum(discard), daysLeft,
    reason: stage === 4 ? reason : 'open'
  };
}

// Germ dots for the picture: fixed per item (seeded by its id) so they don't
// jump around on every render, and more of them as the stage rises.
// Positions are percentages of the picture box; `area` is where the item itself
// is drawn, as { left, top, w, h } in the same percentages.
export function germDots(seed, count, area) {
  const a = area || { left: 26, top: 34, w: 46, h: 56 };
  let h = 2166136261;
  for (const ch of String(seed)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 10000) / 10000; };
  const out = [];
  for (let i = 0; i < count; i++) {
    // the first dozen sit on the item, later ones spill around it
    const spill = i >= 12;
    out.push({
      left: spill ? 4 + rnd() * 88 : a.left + rnd() * a.w,
      top: spill ? 8 + rnd() * 86 : a.top + rnd() * a.h,
      size: 3 + Math.round(rnd() * 4),
      key: 'g' + i
    });
  }
  return out;
}

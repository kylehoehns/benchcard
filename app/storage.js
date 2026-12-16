// Persistence for a local-only app. There is no server to recover from, so a
// corrupt or half-written record must not cost the coach their roster.

import { ON_FLOOR } from './budget.js';
import { STRATEGY_KEYS } from './engine.js';

export const KEY = 'benchcard.v7';
export const BACKUP_KEY = 'benchcard.v7.bak';
/* Older schemas are read, never written. A new key rather than a new shape
   under the old one, because the service worker can leave a coach running
   yesterday's code against today's data: v3's sanitize looks for `players` at
   the top level, so a v4 record in the v3 key would load as an empty roster
   and read as "my team is gone". With separate keys, stale code sees its own
   last-known-good record and self-heals when the worker updates.

   v4 is the same record without `teams[].season`, so nothing about reading it
   is special: `sanitize` is shape-driven, not version-driven, and a record
   with no season simply gets an empty one. Its own backup key is read too --
   a coach whose v5 record is corrupt on the first boot after the upgrade has
   two v4 copies sitting there, and refusing to look at the second one would
   be throwing away a roster we can see.

   v6 is the same again: a v5 record is a v6 one without `teams[].settings`,
   and an absent settings block means today's defaults, so it loads with the
   app behaving exactly as it did yesterday. Its backup key is read for the
   same reason v4's is.

   v7 turns one day into a list: `teams[].day` becomes `teams[].days`, plus
   `teams[].activeDay`. A v6 record has no `days`, which is the migration --
   it becomes a one-day list holding exactly the day it had. A v6 build that
   somehow read a v7 record under its own key would see no `day` and rebuild
   an empty one, which is the misread a new key exists to avoid. */
export const V6_KEY = 'benchcard.v6';
export const V6_BACKUP_KEY = 'benchcard.v6.bak';
export const V5_KEY = 'benchcard.v5';
export const V5_BACKUP_KEY = 'benchcard.v5.bak';
export const V4_KEY = 'benchcard.v4';
export const V4_BACKUP_KEY = 'benchcard.v4.bak';
export const V3_KEY = 'benchcard.v3';
const LEGACY_KEYS = ['rotation-card.v2', 'rotation-card.v1'];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, fallback, lo, hi) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
};
/* A game's stint index: `live.at`, a swap's key, `live.hand` and `live.arrived`
   all live in 0..MAX_STINT. */
const MAX_STINT = 200;
const strArr = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);
const idMap = v => {
  if (!isObj(v)) return {};
  const out = {};
  for (const [k, n] of Object.entries(v)) if (Number.isFinite(Number(n))) out[k] = Number(n);
  return out;
};

/* ================================================================== *
 * the season -- v5's one addition
 *
 * `teams[].day` holds one day, and "New day" used to throw the previous
 * one away. A team now also carries `season: { games: [...] }`: every
 * game that finished, with the minutes each kid actually played. It is
 * what makes the app worth opening between Saturdays, and it is the
 * input the carryover work needs.
 *
 * Both halves of the shape live here -- the reader and the one writer --
 * so there is exactly one place that knows what a finished game looks
 * like. `seasonGame` is a constructor, not persistence, but splitting it
 * into a module of its own would be a second copy of this shape to
 * drift, which is the same argument backup.js makes for having no
 * second serializer.
 *
 * The season is HISTORY, and that is why it is swept differently from
 * everything else in a team. A constraint naming a departed player is
 * dropped on load, because it is an instruction about a future game and
 * a stale one puts the wrong kid on the floor. A finished game's minutes
 * are a fact about a game that already happened: a kid who left the team
 * in November still played those minutes in October, so this map is
 * deliberately NOT filtered against the current roster. Rewriting
 * history to match today's list is the one loss this whole record exists
 * to prevent.
 *
 * No tier, no level, no name -- ids and minutes. Levels are banned from
 * the card, the bench and the shared image (test/leak.test.js) and they
 * are banned from here for the same reason.
 * ================================================================== */

/* #367: a game's overtime periods, one whole number of minutes (1-10) each,
   four at most. Anything else is junk and goes; absent is none. */
export const OVERTIME_MAX = 4;
/* #368: the one rule for a length of overtime -- a game's periods above and the
   remembered length in the team settings below both ask it. */
export const validOvertime = m => Number.isInteger(m) && m >= 1 && m <= 10;
/* #369: an overtime period is { minutes, who, five? }. `who` is how its five
   is picked (next rotation, even out, keep the last five, the strongest five);
   `five` is the ids that choice settled on when the overtime was added, kept
   for the two that pin one. A bare number is the shape before #369 and loads
   as a Next rotation period. */
const OVERTIME_WHO = ['next', 'even', 'keep', 'strongest'];
export const PINS = ['keep', 'strongest'];
/* The one mapping from a period to its length: every reader that wants minutes
   (the engine's format, the season record) goes through here, and a legacy
   bare number is read the same as its upgraded entry. */
export const overtimeEntry = o => (typeof o === 'number' ? { minutes: o, who: 'next' } : o);
export const overtimeMinutes = list => (Array.isArray(list) ? list : []).map(o => overtimeEntry(o)?.minutes);
const cleanOvertime = (v, known) => (Array.isArray(v)
  ? v.map(o => (isObj(o) ? o : { minutes: o }))
    .filter(o => validOvertime(o.minutes))
    .slice(0, OVERTIME_MAX)
    .map(o => {
      const who = OVERTIME_WHO.includes(o.who) ? o.who : 'next';
      const five = PINS.includes(who) && Array.isArray(o.five) && known
        ? [...new Set(o.five.filter(id => known.has(id)))].slice(0, ON_FLOOR) : [];
      return { minutes: o.minutes, who, ...(five.length ? { five } : {}) };
    })
  : []);
// the season-record form: only the minutes, and only when there was overtime,
// so a game without any files exactly as it always has
const overtimeField = v => {
  const overtime = overtimeMinutes(cleanOvertime(v));
  return overtime.length ? { overtime } : {};
};

// a long season with tournaments is ~60 games; 200 is far past any real one
// and still bounded, and the newest are the ones carryover cares about
const SEASON_MAX = 200;

/* One game's `{ playerId: minutes }`, kept only where the minutes are real
   numbers -- and, when `validId` is handed, only for ids on that roster. */
export const cleanMinutes = (raw, validId) => {
  const minutes = {};
  for (const [id, n] of Object.entries(isObj(raw) ? raw : {})) {
    /* Stricter than `idMap` elsewhere in this file, and deliberately:
       `Number(null)` and `Number('')` are both 0, so the loose test would
       turn a corrupt entry into a player who was at the game and played
       none of it. In a ledger a coach reads, that is a different claim
       from "this entry is junk". */
    const v = typeof n === 'number' || (typeof n === 'string' && n.trim() !== '') ? Number(n) : NaN;
    // to the cent of a minute, the same rounding effectiveMinutes uses --
    // stint lengths divide unevenly and floats accumulate visible noise
    if (id && Number.isFinite(v) && (!validId || validId.has(id))) minutes[id] = Math.round(num(v, 0, 0, 999) * 100) / 100;
  }
  return minutes;
};

const sanitizeSeason = raw => {
  const s = isObj(raw) ? raw : {};
  const seen = new Set();
  const games = (Array.isArray(s.games) ? s.games : [])
    .filter(isObj)
    .map(g => {
      const minutes = cleanMinutes(g.minutes);
      return {
        id: typeof g.id === 'string' && g.id ? g.id : 's' + Math.random().toString(36).slice(2, 8),
        // the coach's local day, not UTC: a Saturday game archived at 8pm
        // Pacific is not Sunday's game. Anything else reads as "unknown".
        date: typeof g.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(g.date) ? g.date : '',
        day: typeof g.day === 'string' ? g.day : '',
        opponent: typeof g.opponent === 'string' ? g.opponent : '',
        periods: num(g.periods, 4, 1, 8),
        periodMinutes: num(g.periodMinutes, 8, 1, 40),
        ...overtimeField(g.overtime),
        minutes,
      };
    })
    // two entries for one game id would double a kid's season total, which is
    // the number the whole feature is for. First wins, as with players.
    .filter(g => !seen.has(g.id) && seen.add(g.id))
    .slice(-SEASON_MAX);
  return { games };
};

/* ================================================================== *
 * team settings -- v6's one addition
 *
 * How this team wants its plans made, as opposed to what happens in one
 * game. It belongs to the team because a league rule set for one squad
 * must never land on the other.
 *
 * **Absent means today's defaults**, which is what every record written
 * before this shipped says, so a v5 record and a v5 backup file both
 * load with the app behaving exactly as it did. No version branch here
 * or anywhere else in this file -- the shape is the migration, which is
 * what makes it idempotent and an old backup import for free.
 *
 * The block holds exactly the keys something reads: today `maxSubs`,
 * `tieBreak`, `minMinutes`, `makeUp`, `periods`, `periodMinutes`,
 * `color` and `overtimeMinutes`. The record is a file a coach
 * can open, and a key nothing
 * honours is a claim the app does not keep. Each later slice adds its
 * own, and every record written before it keeps loading.
 * ================================================================== */
export const DEFAULT_SETTINGS = Object.freeze({
  /* How many players may change at one break: engine.js's own default,
     lifted to where a coach can see it. A *preference*, not a hard cap --
     the search charges 40 per extra change rather than refusing one, so a
     plan can still go over, and `generatePlan` says so when it does
     (SUBS_EXCEEDED). 1-5: no change is not a rotation, 5 is the whole floor. */
  maxSubs: 3,
  /* Who lands on the high side when the clock will not divide evenly and
     somebody has to play a stint less. 'behind' is what the app has always
     done -- the tie goes to whoever is furthest behind their share of the
     season -- and 'levels' hands it to the coach's rotation levels instead.
     It is a tie-break and nothing else: caps, floors, locks and hand-set
     targets all outrank it, exactly as they did before. */
  tieBreak: 'behind',
  /* The league's floor, in minutes, applied to everyone who is available.
     0 is off, and 0 is what every record written before this key existed
     means. It composes into the per-player `minMinutes` map the engine has
     always read, so the solver is untouched; a coach's own per-player
     minimum wins when it is higher, and their cap wins when it is lower. */
  minMinutes: 0,
  /* #447: what `minMinutes` counts -- 'min' (minutes), 'pct' (percent of the
     game), 'periods' (minutes: a period's worth each) or 'full' (whole periods,
     start to finish, #450). 'min' is what every record written before this key
     existed means. */
  minUnit: 'min',
  /* #451: Everyone plays in each 'halves' or each 'periods', or 'off'. 'off' is
     what every record written before this key existed means. */
  playsIn: 'off',
  /* #566: the two "in a row" league rules, in stints (whole periods under
     Breaks only), 0 = off. Each new game starts from them; a game keeps its own
     number once made (`constraints.maxConsecutive` / `maxBench`). A record
     saved before these keys existed gets them from its games, in
     `sanitizeTeam`: the strictest. */
  maxConsecutive: 0,
  maxBench: 0,
  /* #563: what the team last chose on the Plan sheet's "Make up minutes from"
     row -- 'game', 'day' or 'season'. Read once, by `newGame`'s rule, at the
     moment a game is created; it never reaches the solver and never changes a
     game that already exists. 'day' is what every record written before this
     key existed means (an old `seasonDefault: true` means 'season'). */
  makeUp: 'day',
  /* #368: the length of the last overtime this team added, offered again on the
     next one. 2 is what a team that has never added any is offered. Whole
     minutes, 1-10: `validOvertime`'s rule, the same one a game's overtime
     periods keep. */
  overtimeMinutes: 2,
  /* The shape of one of this team's games. 4 and 8 are the literals `newGame`
     has always hardcoded, so every record written before these keys existed
     means exactly what it did. Read by `newGame` ONLY when there is no game to
     clone from -- the clone still wins inside a day and across "New day", so
     no behavior a coach relies on moves. It never reaches the solver, and it
     is not in the plan signature: the game's own `periods`/`periodMinutes`
     already are. The per-game override is the Rules fold, unchanged.
     Substitution granularity is deliberately NOT here -- it is a preference
     rather than a league rule, and it stays one tap where it is. */
  periods: 4,
  periodMinutes: 8,
  /* The team's color, in Settings and in the tint it hands the K1 controls
     (see app/render.js's applyTint). 'hardwood' is the default (#205): a
     coach who has not chosen one yet sees the app's own color from the
     first frame, on the welcome screen, through first run and on a new
     team. 'graphite' is still the neutral, no-attribute choice a coach can
     pick, but it no longer means "nobody chose". The values themselves live
     only in tokens.css -- this file names the nine slots, never a hex. */
  color: 'hardwood',
});

const TIE_BREAKS = Object.freeze(['behind', 'levels']);
export const MAKE_UPS = Object.freeze(['game', 'day', 'season']);

/* The nine team colors, in the order the picker lists them and the order
   the contrast test walks. One list: the picker, sanitizeSettings and
   contrast.test.js all read this rather than typing the names twice. Each
   name is its value capitalized -- 'graphite' -> 'Graphite' -- so a display
   name is derived, not a second array. */
export const COLORS = Object.freeze([
  'hardwood', 'graphite', 'royal', 'navy', 'maroon', 'red', 'forest', 'gold', 'purple',
]);
export const colorName = c => c.charAt(0).toUpperCase() + c.slice(1);

/* Stricter than `num` alone, and every number in the settings block goes
   through it: `Number(null)`, `Number('')` and `Number([])` are all 0, which
   `num` would then clamp into range -- a junk entry becoming a real
   instruction the coach never gave. NaN sends `num` to the default instead. */
const strictNum = v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')
  ? Number(v) : NaN);

/* #447: the most the league minimum can be in each unit it is counted in. */
const MIN_UNIT_MAX = { min: 60, pct: 100, periods: 8, full: 8 };
export const PLAYS_IN = ['off', 'halves', 'periods'];
/* #566: a team's "in a row" value is a whole number 0-20 (the game's own range).
   Anything else is not a value the coach gave, and `sanitizeTeam` re-derives it. */
const RUN_MAX = 20;
/* The two "in a row" rules: the key on a team's settings and on a game's
   constraints, and the rule kind it is. One place for the pair. */
export const RUN_KEYS = Object.freeze({ maxConsecutive: 'rest', maxBench: 'bench' });
const validRun = v => { const n = strictNum(v); return Number.isInteger(n) && n >= 0 && n <= RUN_MAX; };

export const sanitizeSettings = raw => {
  const s = isObj(raw) ? raw : {};
  const minUnit = Object.hasOwn(MIN_UNIT_MAX, s.minUnit) ? s.minUnit : DEFAULT_SETTINGS.minUnit;
  return {
    maxSubs: Math.round(num(strictNum(s.maxSubs), DEFAULT_SETTINGS.maxSubs, 1, 5)),
    // an unknown string is a record from a future or a broken app: fall back to
    // the default rather than to a stance nothing implements
    tieBreak: TIE_BREAKS.includes(s.tieBreak) ? s.tieBreak : DEFAULT_SETTINGS.tieBreak,
    /* The league floor. Junk is off rather than a number the coach never gave,
       which is why `Number('')` is not allowed through here either. Capped at
       60: longer than any youth game, so a typo cannot turn every plan into
       MINS_UNSATISFIABLE forever. */
    minMinutes: Math.round(num(strictNum(s.minMinutes), DEFAULT_SETTINGS.minMinutes, 0, MIN_UNIT_MAX[minUnit])),
    minUnit,
    // #451: strict, so an unreadable value is off, which is what every older record means
    playsIn: PLAYS_IN.includes(s.playsIn) ? s.playsIn : DEFAULT_SETTINGS.playsIn,
    ...Object.fromEntries(Object.keys(RUN_KEYS).map(k => [k, validRun(s[k]) ? Number(s[k]) : DEFAULT_SETTINGS[k]])),
    /* #563: shape-driven, no version branch. A saved choice is kept; else the
       old `seasonDefault: true` (strict, as it always was) means 'season'; else
       'day'. `seasonDefault` is not written back, so a second pass is a no-op. */
    makeUp: MAKE_UPS.includes(s.makeUp) ? s.makeUp : s.seasonDefault === true ? 'season' : DEFAULT_SETTINGS.makeUp,
    /* The team's game format. Strict for the reason the league minimum is:
       `Number(null)` and `Number('')` are both 0, and 0 periods is not a game
       -- clamping it to 1 would turn a junk entry into an instruction the
       coach never gave, so junk falls back to the default instead. The bounds
       are the Rules fold's own `min`/`max`, so a number that passes here can
       never be refused there. */
    periods: Math.round(num(strictNum(s.periods), DEFAULT_SETTINGS.periods, 1, 8)),
    periodMinutes: Math.round(num(
      strictNum(s.periodMinutes), DEFAULT_SETTINGS.periodMinutes, 1, 40)),
    // an unknown string, a wrong case, or anything that is not one of the
    // nine names is a record we cannot paint -- fall back to the default.
    // #61 renamed this key: a valid `color` wins, else a valid value under
    // the pre-#61 key, else the default.
    color: COLORS.includes(s.color) ? s.color
      : COLORS.includes(s.colour) ? s.colour : DEFAULT_SETTINGS.color, // legacy-spelling
    overtimeMinutes: validOvertime(s.overtimeMinutes) ? s.overtimeMinutes : DEFAULT_SETTINGS.overtimeMinutes,
  };
};

/**
 * How far each player is off their share of the season so far (B3).
 *
 * "Their share" is attendance-weighted, one game at a time: a filed game's
 * share is that game's own mean minutes across the players who were in it, and
 * a player's expected total is the sum of the shares of the games they were
 * actually in. The alternative -- an equal split of the whole season across
 * everyone on the roster -- hands a kid who missed three games a claim on a
 * game and a half of floor time that the kids who turned up every week would
 * pay for. This measures the unfairness the app itself creates: the remainder
 * minutes that stint arithmetic has to drop on somebody, game after game.
 *
 * A `minutes` map is keyed by everyone who was AVAILABLE for that game (the
 * solver returns a total for each, a 0 included), so "has a key" is the
 * attendance record and no schema change was needed. An id that has since left
 * the roster still counts toward its game's mean -- that is what the game
 * actually handed out, and dropping it would inflate everyone else's share and
 * invent deficits out of a departure.
 *
 * Pure, and it never looks at a player: ids and minutes only, no roster, no
 * levels. Returns minutes, positive meaning owed.
 */
export function seasonShare(games) {
  const played = {}, expected = {}, appearances = {};
  for (const g of Array.isArray(games) ? games : []) {
    const m = isObj(g) && isObj(g.minutes) ? g.minutes : {};
    const ids = Object.keys(m);
    if (!ids.length) continue;
    let sum = 0;
    for (const id of ids) sum += Number(m[id]) || 0;
    const share = sum / ids.length;
    for (const id of ids) {
      played[id] = (played[id] || 0) + (Number(m[id]) || 0);
      expected[id] = (expected[id] || 0) + share;
      appearances[id] = (appearances[id] || 0) + 1;
    }
  }
  const r = v => Math.round(v * 100) / 100;
  const deficit = {};
  for (const id of Object.keys(expected)) {
    deficit[id] = r(expected[id] - played[id]);
    expected[id] = r(expected[id]);
    played[id] = r(played[id]);
  }
  return { played, expected, deficit, appearances };
}

/** Local `YYYY-MM-DD`, the coach's own day. Same rule as backupFilename. */
export const seasonDate = (d = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/* Real, so "2026-02-30" (February has 28 days in 2026) is caught the same
   way "2026-13-40" is: constructing the date and reading the parts back
   catches a value `Date` would otherwise silently roll into March. */
const isRealCalendarDate = (y, mo, d) => {
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
};
export const validDayDate = v => {
  const m = typeof v === 'string' && DATE_RE.exec(v);
  return !!m && isRealCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
};

/**
 * A `YYYY-MM-DD` string as a local midnight `Date`, for display -- built
 * from parts, never `new Date(iso)`, which is UTC for this shape and reads a
 * day early for anyone west of Greenwich. Null for anything that is not that
 * shape, so a caller can fall back to an empty label rather than "Invalid
 * Date". The one parser for this shape; season-view.js's own date label and
 * the filed-day toast both read a `Date` through this rather than each
 * parsing the string over again.
 */
export const localDate = iso => {
  const m = DATE_RE.exec(String(iso || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/**
 * One finished game, from the game and the minutes actually played. The caller
 * supplies the minutes because only `state.js` can answer "who was really on
 * the floor" -- `effectiveMinutes`, never `plan.minutes`, so a coach's hand
 * swaps in bench mode are what gets counted. `date` is the DAY's own date
 * (#100), passed through exactly as handed -- never "now": a game filed the
 * morning after it was played still belongs to the day it was played on.
 */
export const seasonGame = (g, minutes, { dayName = '', date } = {}) => ({
  id: g.id,
  date,
  day: String(dayName || '').trim(),
  opponent: String(g.label || '').trim(),
  periods: g.periods,
  periodMinutes: g.periodMinutes,
  ...overtimeField(g.overtime),
  minutes: { ...minutes },
});

/**
 * Append finished games to a season, skipping any id it already holds, and
 * return how many were actually added. Idempotent on purpose: archiving twice
 * -- a double tap, an undo and a redo -- must not double anyone's minutes.
 */
export function addSeasonGames(season, games) {
  const have = new Set(season.games.map(g => g.id));
  const add = games.filter(g => !have.has(g.id) && have.add(g.id));
  season.games.push(...add);
  if (season.games.length > SEASON_MAX) season.games.splice(0, season.games.length - SEASON_MAX);
  return add.length;
}

const TIPOFF_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * `"HH:MM"` (24-hour, zero-padded) or `""` for anything else -- absent, a
 * stranger's typed text ("Sat 9:00"), an unpadded hour ("9:00") or an out of
 * range one ("25:00", "12:60"). The one gate `sanitizeGames` and `setTipoff`
 * (state.js) both write a game's `tipoff` through, so a malformed value can
 * only ever mean "no tip-off" -- never a half-valid time on screen.
 */
export const validTipoff = v => (typeof v === 'string' && TIPOFF_RE.test(v) ? v : '');

/**
 * The one time-label function (#102): every display site -- the pass, its
 * aria-label, `#gameSub`, "Evens out ...", "Same as ...?" and the card's
 * corner -- reads a tip-off through this rather than calling
 * `toLocaleTimeString` itself. Built from local parts (`new Date(2000, 0, 1,
 * h, m)`), never a parsed string -- a `Date` built from `"09:00"` directly
 * would be read as UTC. `locale` defaults to `undefined` (the phone's own),
 * a parameter rather than baked in so a test can pin `'en-US'`.
 */
export const tipoffLabel = (hhmm, locale) => {
  const m = TIPOFF_RE.exec(String(hhmm || ''));
  if (!m) return '';
  const d = new Date(2000, 0, 1, Number(m[1]), Number(m[2]));
  return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
};

/**
 * The printed card's top-right corner (#103): the day's short weekday and the
 * game's tip-off, "Sat 9:00 AM" -- or just "Sat" when the game has no
 * tip-off yet. Reuses `localDate` for the date (never `new Date('YYYY-MM-DD')`,
 * which is UTC and reads a day early west of Greenwich) and `tipoffLabel` for
 * the time, so there is exactly one place each is derived. `locale` is a
 * parameter, same reason `tipoffLabel`'s is: `undefined` reads the phone's
 * own, a test pins 'en-US'. Every day has a valid `date` (`sanitizeTeam`
 * falls back to today), so an invalid one here only ever means a stub or a
 * hand-edited record, not a real card.
 */
export const cornerLabel = (date, tipoff, locale) => {
  const wd = localDate(date)?.toLocaleDateString(locale, { weekday: 'short' }) ?? '';
  return [wd, tipoffLabel(tipoff, locale)].filter(Boolean).join(' ');
};

/**
 * Stable in-place sort of one day's games: timed games first, earliest tip-off
 * first (a plain string compare -- zero-padded "HH:MM" sorts correctly as
 * text), untimed games after in the order they already had. `Array#sort` is
 * itself stable, so two games with the same tip-off, or two with none, keep
 * their relative order for free -- the whole change #102 makes to a day's
 * order is calling this after the array changes.
 */
export function sortDay(games) {
  games.sort((a, b) => {
    if (a.tipoff && b.tipoff) return a.tipoff < b.tipoff ? -1 : a.tipoff > b.tipoff ? 1 : 0;
    if (a.tipoff) return -1;
    if (b.tipoff) return 1;
    return 0;
  });
  return games;
}

/**
 * Coerce one team into a valid shape. A team owns its roster, its day of games
 * and which of those games is open -- everything the solver reads. The rest of
 * the record (onboarded, tourSeen, ui) belongs to the device, not the team.
 */
export function sanitizeTeam(raw, { emptyConstraints, newGame, today = new Date() }) {
  if (!isObj(raw)) raw = {};

  const players = (Array.isArray(raw.players) ? raw.players : [])
    .filter(p => isObj(p) && typeof p.id === 'string' && p.id)
    .map((p, i) => ({
      id: p.id,
      name: typeof p.name === 'string' ? p.name : '',
      number: typeof p.number === 'string' ? p.number.replace(/[^0-9]/g, '').slice(0, 2) : '',
      shortName: typeof p.shortName === 'string' ? p.shortName.toUpperCase().slice(0, 5) : '',
      /* Where this player sits in the rotation, 1-5, middle by default. It
         exists so the solver can keep lineups from being lopsided while
         minutes stay even -- not as a rating, and deliberately never printed,
         never shown in bench mode and never in the shared image. An absent or
         junk value means 3, which makes the whole feature inert. */
      tier: num(p.tier, 3, 1, 5),
      /* The color slot, fixed to the player rather than to their position in
         the list. It used to be the array index, which meant dragging one
         player up the roster recolored everyone below them -- a coach who has
         learned "Leighton is the purple one" loses that for rearranging their
         list. Absent means "take my current index", so existing records keep
         exactly the colors they have today. */
      hue: p.hue == null ? i : num(p.hue, i, 0, 999),
    }));

  // duplicate ids would silently merge two kids into one
  const seen = new Set();
  const uniquePlayers = players.filter(p => !seen.has(p.id) && seen.add(p.id));
  const validId = new Set(uniquePlayers.map(p => p.id));
  const keep = ids => strArr(ids).filter(id => validId.has(id));
  const validPair = (pr, len) => Array.isArray(pr) && pr.length === len && pr.slice(0, 2).every(id => validId.has(id));
  const keepPairs = v => (Array.isArray(v) ? v : []).filter(pr => validPair(pr, 2));
  /* #644: a One of these on group is 2 to 5 distinct ids, all on this roster. */
  const keepGroups = v => (Array.isArray(v) ? v : [])
    .filter(g => Array.isArray(g) && g.length >= 2 && g.length <= 5 && new Set(g).size === g.length && g.every(id => validId.has(id)));
  /* #568: a Together rule is `[a, b]` or `[a, b, true]` (Always). Any other third
     field is dropped; the old game-wide `hardPairs` is copied onto each kept rule. */
  const keepTogether = (v, all) => (Array.isArray(v) ? v : [])
    .filter(pr => validPair(pr, 2) || validPair(pr, 3))
    // engine.js's isAlways: the flag is on only when exactly `true`.
    .map(([a, b, always]) => (all || always === true ? [a, b, true] : [a, b]));
  /* Same sweep for the id-keyed maps. `idMap` alone only checks that the value
     is a number, so a cap or a slot target naming a player who is not on this
     roster used to survive -- harmless-looking in v3, where the only way to get
     one was a hand-edited record, and squarely wrong now that the record holds
     more than one roster: team two's minute caps must not be able to name team
     one's players. `targetSlots` in particular feeds the budget's capacity
     arithmetic, so a stale entry there is a wrong total, not a no-op. */
  const keepMap = v => {
    const out = {};
    for (const [id, n] of Object.entries(idMap(v))) if (validId.has(id)) out[id] = n;
    return out;
  };

  const sanitizeGames = rawGames => (Array.isArray(rawGames) ? rawGames : [])
    .filter(isObj)
    .map(g => {
      const c = isObj(g.constraints) ? g.constraints : {};
      const closing = isObj(c.closing) ? c.closing : {};
      const out = keep(g.out);
      const sittingOut = new Set(out);
      // #504: Running late is the part of out that is expected; never a kid who is here
      const late = [...new Set(keep(g.late))].filter(id => sittingOut.has(id));
      /* #449: the lineups a rule edit starts from. Kept only whole: a string key
         and at least one row of five real ids -- one ghost and the
         row is short, so the next solve starts cold rather than from a guess. */
      const b = isObj(g.basis) ? g.basis : null;
      const rows = b && Array.isArray(b.lineups) ? b.lineups.map(r => (Array.isArray(r) ? keep(r) : [])) : [];
      const basis = b && typeof b.key === 'string' && b.key
        && rows.length && rows.every(r => r.length === ON_FLOOR && new Set(r).size === ON_FLOOR)
        ? { key: b.key, lineups: rows } : null;
      return {
        id: typeof g.id === 'string' && g.id ? g.id : 'g' + Math.random().toString(36).slice(2, 8),
        label: typeof g.label === 'string' ? g.label : '',
        tipoff: validTipoff(g.tipoff),
        periods: num(g.periods, 4, 1, 8),
        periodMinutes: num(g.periodMinutes, 8, 1, 40),
        overtime: cleanOvertime(g.overtime, validId),
        granMode: ['everyN', 'perPeriod', 'breaksOnly'].includes(g.granMode) ? g.granMode : 'everyN',
        granValue: num(g.granValue, 4, 1, 40),
        out,
        late,
        /* #563: the two flags are one choice. The fourth pair (day off, season
           on) plans as the season so far, so it loads as both on. Absent is
           off, which is what every record written before the switches says. */
        useCarryover: !!(g.useCarryover || g.useSeasonTargets),
        useSeasonTargets: !!g.useSeasonTargets,
        strategy: STRATEGY_KEYS.includes(g.strategy) ? g.strategy : 'balanced',
        // #545: the rotation order, as ids; one entry per player, the rest is read as the roster order
        order: [...new Set(keep(g.order))],
        // #547: the app built this list and has not been moved; absent means the coach's
        ...(g.orderBuilt === true ? { orderBuilt: true } : {}),
        // #569: the app filled in Platoon's groups, or Closers' five, and the coach has not changed them
        ...(g.unitsBuilt === true ? { unitsBuilt: true } : {}),
        ...(g.closersBuilt === true ? { closersBuilt: true } : {}),
        // #557: the app's list mixes the fives rather than giving the best players the most minutes
        ...(g.orderMix === true && g.orderBuilt === true ? { orderMix: true } : {}),
        // #572: the rotation stamp the coach last printed or shared; a non-empty string or absent
        ...(typeof g.printed === 'string' && g.printed ? { printed: g.printed } : {}),
        // how lineup strength is shaped across the game; see BALANCE in engine.js
        balance: ['even', 'start', 'finish', 'both'].includes(g.balance) ? g.balance : 'even',
        live: (() => {
          const l = isObj(g.live) ? g.live : {};
          const at = num(l.at, 0, 0, MAX_STINT);
          const ov = {};
          for (const [k, v] of Object.entries(isObj(l.overrides) ? l.overrides : {})) {
            // #247: a five already played stays as it was, whoever is out now;
            // only a five still to come must be made of kids at the game
            const kept = Number(k) < at ? keep(v) : keep(v).filter(id => !sittingOut.has(id));
            // a stale override that no longer names five real players who are
            // at the game is worse than none at all -- it puts an absent
            // player on the floor in bench mode and on the printed card
            if (Number.isFinite(Number(k)) && kept.length === 5) ov[Number(k)] = kept;
          }
          // #247 amendment 10: the stints the coach swapped by hand; absent on
          // a record from before the list, which `handStints` reads as "all"
          const hand = Array.isArray(l.hand)
            ? [...new Set(l.hand.filter(k => Number.isInteger(k) && k >= 0 && k <= MAX_STINT))].sort((a, b) => a - b)
            : null;
          // #247: where a late kid walked in, `{id: stint index}` of real ids
          const arrived = {};
          for (const [id, k] of Object.entries(isObj(l.arrived) ? l.arrived : {})) {
            if (validId.has(id) && Number.isInteger(k) && k >= 0 && k <= MAX_STINT) arrived[id] = k;
          }
          // #412: who is sat for the rest, `[id, ...]` of real ids; absent when none
          const sat = [...new Set(keep(l.sat))];
          // #135: `finished` is a saved fact, kept only when it is exactly
          // `true` -- absent means "not finished", the same "absent is off"
          // pattern useSeasonTargets uses. Nothing else in this block moves.
          return { at, overrides: ov, ...(hand ? { hand } : {}), ...(Object.keys(arrived).length ? { arrived } : {}),
                   ...(sat.length ? { sat } : {}),
                   ...(l.finished === true ? { finished: true } : {}) };
        })(),
        seed: num(g.seed, 1, 0, 2 ** 32) >>> 0,
        ...(basis ? { basis } : {}),
        constraints: {
          ...emptyConstraints(),
          minMinutes: keepMap(c.minMinutes), maxMinutes: keepMap(c.maxMinutes),
          targetSlots: keepMap(c.targetSlots),
          targetCapacity: c.targetCapacity == null || !Number.isFinite(Number(c.targetCapacity)) ? null : Number(c.targetCapacity),
          lockedTargets: keep(c.lockedTargets),
          pairs: keepTogether(c.pairs, c.hardPairs === true), avoids: keepPairs(c.avoids), keepOnFloor: keepGroups(c.keepOnFloor),
          openingFive: keep(c.openingFive).slice(0, 5),
          lastPeriodFive: keep(c.lastPeriodFive).slice(0, 5),
          ...Object.fromEntries(Object.keys(RUN_KEYS).map(k => [k, num(c[k], 0, 0, RUN_MAX)])),
          closing: { stints: num(closing.stints, 2, 1, 40), players: keep(closing.players).slice(0, 5) },
          units: (Array.isArray(c.units) ? c.units : []).map(keep),
        },
      };
    });

  /* Hoisted, because the fallback day below has to see it. A team whose
     record carries no game at all gets one built from the team's own format --
     the same answer `newTeam` gives, and the only sane one when there is
     nothing to clone from. */
  const settings = sanitizeSettings(raw.settings);
  const today0 = seasonDate(today);

  /* #101: a day has become a list of days. No version branch -- a record
     with `days` (an array) IS a v7 record; a record with no `days` and a
     `day` object is the migration, and it is read as a one-day list holding
     exactly that day. Each raw day is sanitized on its own, then merged by
     date (games in stored order), then dropped if it ends up with no games,
     then sorted -- so the shape is stable and running it twice is a no-op. */
  const hadDaysArray = Array.isArray(raw.days);
  const rawDays = hadDaysArray ? raw.days : [raw.day];
  const byDate = new Map();
  for (const rawDay of rawDays) {
    const d = isObj(rawDay) ? rawDay : {};
    const date = validDayDate(d.date) ? d.date : today0;
    const games = sanitizeGames(d.games);
    const name = typeof d.name === 'string' ? d.name : '';
    const existing = byDate.get(date);
    if (existing) existing.games.push(...games);
    else byDate.set(date, { name, date, games });
  }
  let days = [...byDate.values()]
    .filter(d => d.games.length > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // #102: tip-off order is the stored order -- a hand-edited backup, or one
  // dragged from an older build that never sorted, still lands in item 3's
  // order the moment it loads.
  for (const d of days) sortDay(d.games);
  // no empty days, but never zero days either for a migration or junk: a v6
  // record, or one with no `days` array at all, gets one day dated today
  // with one new game (#100's fallback). A real v7 `days` array left empty
  // is a coach who removed every game (#126) -- that stays zero days, or
  // the removal would come back on every reload.
  /* #566: a team value the saved settings do not hold takes the strictest of
     its games' own (the smallest non-zero, else 0). Shape-driven: once the
     settings hold a valid number it is kept, so a second pass changes nothing.
     Before the fallback game below, which takes it. */
  const rawSettings = isObj(raw.settings) ? raw.settings : {};
  for (const key of Object.keys(RUN_KEYS)) {
    if (validRun(rawSettings[key])) continue;
    const set = days.flatMap(d => d.games).map(g => g.constraints[key]).filter(v => v > 0);
    settings[key] = set.length ? Math.min(...set) : 0;
  }
  if (!days.length && !hadDaysArray) days = [{ name: '', date: today0, games: [newGame(0, null, settings)] }];

  const activeDay = num(raw.activeDay, 0, 0, days.length - 1);

  /* #632: games planned for a day that ended without being started, waiting
     for the coach's answer. An entry is the game, its day's date and name, the
     label it had there, and the minutes snapshotted when it was set aside --
     kept only for players still on the roster. A game with no id of its own or
     an entry with no real date is dropped, and a game id is held once. */
  const waiting = new Set();
  const unplayed = (Array.isArray(raw.unplayed) ? raw.unplayed : [])
    .filter(e => isObj(e) && isObj(e.game) && typeof e.game.id === 'string' && e.game.id && validDayDate(e.date))
    .map(e => ({
      game: sanitizeGames([e.game])[0],
      date: e.date,
      dayName: typeof e.dayName === 'string' ? e.dayName : '',
      label: typeof e.label === 'string' ? e.label : '',
      minutes: cleanMinutes(e.minutes, validId),
    }))
    .filter(e => !waiting.has(e.game.id) && waiting.add(e.game.id))
    .slice(-SEASON_MAX);
  // the game filing built to fill an empty day; kept only while that game is still in a day
  const filler = typeof raw.filler === 'string' && days.some(d => d.games.some(g => g.id === raw.filler)) ? raw.filler : '';

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : 't' + Math.random().toString(36).slice(2, 8),
    // `name` here, `teamName` in v3 -- read both so a migrated record keeps it
    name: typeof raw.name === 'string' ? raw.name
      : typeof raw.teamName === 'string' ? raw.teamName : '',
    players: uniquePlayers,
    days,
    activeDay,
    // v4 has no season. An absent one is not a broken one -- it is a coach who
    // has not finished a game yet, which is also every brand new team.
    season: sanitizeSeason(raw.season),
    unplayed,
    ...(filler ? { filler } : {}),
    // v5 has no settings, and an absent block is not a broken one either -- it
    // is a coach who has never opened the page, so it means the defaults.
    settings,
    activeGame: num(raw.activeGame, 0, 0, (days[activeDay]?.games.length ?? 0) - 1),
  };
}

/* The five views the app can be on, and the ONE place a superseded view key is
   translated into a current one.

   The allow-list is not a trust: a record written by a newer build, a hand-
   edited backup or a half-finished rename all arrive as a string `applyView`
   would happily hide every view for, so anything unrecognized lands on Today,
   which is the view the app is for (#23).

   `VIEW_WAS` is the legacy half of the same question. The Roster tab became
   Team in A40, and the key followed in slice 2 -- but a coach's BACKUP FILE is
   a `.json` written before that day, `restoreBackup` feeds it to this same
   `sanitize`, and a broken key would drop them on Games the one day they
   actually need the file. Translating costs a line, so there is no case for
   breaking it. Note there is still NO version branch here: an old key is a
   shape question like every other in this file, which is what keeps it
   idempotent.

   Nothing else in the app may translate a view key. `applyView` compares
   against `'team'` and nothing else, and `test/storage.test.js` scans every
   served module for a second implementation -- that is the defect this repo
   keeps finding, not the rename itself. A Map rather than an object literal
   because `{}['constructor']` is truthy and a prototype hit here would be a
   very quiet bug. */
/* Exported so render.js's `BACK_VIEWS` -- every screen but Today, the ones
   that carry a back button and a title -- can be derived from this one
   allow-list rather than hand-typing a second copy of it (#23 review). This
   is the allow-list itself, read-only from the outside; `sanitize` and
   `viewOf` below stay the only place it is written to or filtered against. */
export const VIEWS = ['today', 'games', 'team', 'season', 'settings'];
const VIEW_WAS = new Map([['roster', 'team']]);
const viewOf = raw => {
  const v = VIEW_WAS.get(raw) || raw;
  return VIEWS.includes(v) ? v : 'today';
};

/**
 * Coerce a whole record into a valid shape, keeping everything still usable.
 * Returns null only when there is nothing salvageable.
 *
 * Accepts every shape we have ever written. A v3 record has its roster at the
 * top level and no `teams` array; it becomes a one-team record, losing
 * nothing, and a coach who never adds a second team cannot tell the
 * difference. A v4 record is a v5 one without `teams[].season`, so it loads
 * with an empty season; a v5 record is a v6 one without `teams[].settings`, so
 * it loads with the defaults. There is no version branch anywhere in here, and
 * deliberately so: the shape is the migration, which is what makes it
 * idempotent and what makes an old backup file import for free.
 */
export function sanitize(raw, helpers) {
  if (!isObj(raw)) return null;

  const rawTeams = Array.isArray(raw.teams) && raw.teams.length ? raw.teams : [raw];
  // A cap, because every team is loaded and re-planned on boot. Twelve is far
  // past any real coach and still bounded.
  const teams = rawTeams.slice(0, 12).map(t => sanitizeTeam(t, helpers));
  const anyPlayers = teams.some(t => t.players.length);
  const onboarded = !!raw.onboarded || anyPlayers;
  /* #205 decision B: while a record is not onboarded, it can only hold a
     placeholder team nobody could have picked a color for -- Settings is
     unreachable until onboarded is true (setView forces welcome). So a
     `color` saved on it is not a choice, and it loads as the default
     instead of whatever was last written there. */
  if (!onboarded) for (const t of teams) t.settings.color = DEFAULT_SETTINGS.color;

  return {
    version: 7,
    onboarded,
    // the first-run tour is once per device, so this has to survive a reload;
    // an unrecognized value means "not seen yet", which is the safe way round
    tourSeen: !!raw.tourSeen,
    teams,
    activeTeam: num(raw.activeTeam, 0, 0, teams.length - 1),
    // the allow-list and the one legacy translation, both above
    view: viewOf(raw.view),
    ui: {
      copies: num(raw.ui?.copies, 2, 1, 4),
      showMinutes: !!raw.ui?.showMinutes,
      printScope: raw.ui?.printScope === 'day' ? 'day' : 'game',
      cardId: raw.ui?.cardId === 'number' ? 'number' : 'short',
      cardSize: raw.ui?.cardSize === 'half' ? 'half' : 'pocket',
      // Timeline or Card on the game screen (#29). An old record's cardOpen
      // (the folded card preview it replaces) is simply dropped.
      gameView: raw.ui?.gameView === 'card' ? 'card' : 'timeline',
      /* The tip jar, asked once and never again. `tipDone` is set by taking
         the link *or* by declining -- either way the coach has answered, and
         asking a second time is how a free tool starts feeling like shareware.
         `prints` only counts far enough to reach the threshold. */
      tipDone: !!raw.ui?.tipDone,
      /* Add to Home Screen, offered once and never again -- same contract as
         `tipDone`, and deliberately the same `prints` counter, because both
         are "the app has done something for this coach" moments. */
      installDone: !!raw.ui?.installDone,
      prints: num(raw.ui?.prints, 0, 0, 99),
      theme: ['auto', 'light', 'dark'].includes(raw.ui?.theme) ? raw.ui.theme : 'auto',
    },
  };
}

const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const read = key => { try { return parse(localStorage.getItem(key)); } catch { return null; } };
/* "Is there a team worth keeping in here" -- asked of the whole record, not
   one team, so a coach whose second team is empty still counts as onboarded. */
const hasRoster = s => s.teams.some(t => t.players.length);
const present = key => { try { return localStorage.getItem(key) !== null; } catch { return false; } };
/* "Did WE write this, whole?" -- and it is a different question from "did it
   sanitize", which is the question that cost a coach their deletion.
   `sanitize` is deliberately total: it coerces any object into a valid-looking
   record, so `{}` comes back as one empty team and "it sanitized" is equally
   true of junk. Emptiness cannot separate the two either, because emptiness is
   what they share -- removing the last team writes one team, no players and
   `onboarded: false`, which is exactly the shape a broken record has.

   What separates them is that a record this app wrote carries its own vital
   signs whether or not anyone is on the roster: the version we stamp, a teams
   array with at least one team in it (we never write none), and `onboarded` as
   an actual boolean, since `JSON.stringify` writes `false` rather than dropping
   the key. Bytes that broke, a half-written record, a `{}` left by something
   else -- none of those carry all three. So a complete record is allowed to say
   "this coach has no team", and that claim is honoured instead of overruled by
   a backup. Only the v7 keys are asked: the older schemas are read and never
   written, so "a record we wrote and then emptied" is not a state they can be
   in. */
const complete = raw => isObj(raw)
  && raw.version === 7
  && Array.isArray(raw.teams) && raw.teams.length > 0
  && typeof raw.onboarded === 'boolean';

/** Load, falling back to the last known-good snapshot before giving up. */
export function loadState(helpers) {
  let primaryUsable = null;
  for (const key of [KEY, BACKUP_KEY]) {
    const raw = read(key);
    const s = sanitize(raw, helpers);
    if (key === KEY) primaryUsable = !!s;
    /* a coach who has deleted every player still has their games and settings;
       only a genuinely absent record should drop back to first-run -- and a
       coach who deleted their last TEAM has a complete record that says so,
       which is not the same thing as a record with nothing in it */
    if (s && (hasRoster(s) || s.onboarded || complete(raw))) {
      if (key === KEY) return { state: s, recovered: false };
      /* Why the primary failed decides what the coach is told, and the three
         cases are not the same event. Bytes that would not turn into a record
         are genuinely unreadable. No bytes at all -- an evicted key, a wiped
         origin -- is not: there was simply nothing to read, and telling that
         coach their save was "unreadable" is a claim about data that never
         existed. The third case is the one this used to lie about: the key is
         present, it parses, and it was rejected for not being a whole record.
         Calling that "missing" is a false statement about data sitting right
         there, so it says `incomplete` and means it. `recovered` stays a plain
         boolean; this is additive so nothing reading the old flag has to
         change. */
      const from = !present(KEY) ? 'missing' : !primaryUsable ? 'unreadable' : 'incomplete';
      return { state: s, recovered: true, recoveredFrom: from };
    }
  }
  /* Older schemas, newest first. `sanitize` already understands every one of
     these shapes, so migrating is just reading -- and they are read, never
     written, so a coach who downgrades (or whose service worker has not
     updated yet) still finds the record their old code expects, intact.

     Each schema's backup key is in the list because the first boot after an
     upgrade is exactly when a half-written new record is most likely, and at
     that moment there are two readable copies of the old one on the device.
     Not looking at the second would be dropping a roster we can see. */
  for (const [key, from] of [[V6_KEY, 6], [V6_BACKUP_KEY, 6],
                              [V5_KEY, 5], [V5_BACKUP_KEY, 5], [V4_KEY, 4], [V4_BACKUP_KEY, 4], [V3_KEY, 3]]) {
    const old = sanitize(read(key), helpers);
    if (old && (hasRoster(old) || old.onboarded)) return { state: old, migrated: true, migratedFrom: from };
  }

  const legacy = helpers.migrateLegacy?.(LEGACY_KEYS.map(read));
  const s = sanitize(legacy, helpers);
  if (s && hasRoster(s)) return { state: s, migrated: true };
  return null;
}

/**
 * Write, promoting the previous good record to a backup first. Returns a
 * reason string on failure rather than swallowing it -- a full quota that
 * silently stops saving is the worst possible outcome here.
 */
export function saveState(state) {
  let payload;
  try { payload = JSON.stringify(state); }
  catch { return 'could not serialize'; }
  try {
    const prev = localStorage.getItem(KEY);
    /* Only a record we wrote WHOLE earns the backup slot, and `complete` is
       the same vital-signs test the loader uses to decide what it will accept.
       On the boot AFTER a recovery, `KEY` still holds the bytes `loadState`
       threw out -- so promoting whatever is there put `{not json` in the
       backup and left the coach with ONE good copy at the moment they most
       need two. Asking the bytes themselves rather than asking the loader
       keeps the two calls independent: junk under `KEY` is refused however it
       got there, including a write from another tab or a half-finished
       `setItem`. The cost when the test is wrong is a backup that is older
       than it could be, never a backup that is junk. */
    if (prev && prev !== payload && complete(parse(prev))) localStorage.setItem(BACKUP_KEY, prev);
    localStorage.setItem(KEY, payload);
    return null;
  } catch (e) {
    if (e && (e.name === 'QuotaExceededError' || e.code === 22)) return 'storage is full';
    return 'storage is unavailable (private browsing?)';
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { sanitize, sanitizeSettings, loadState, saveState, seasonGame, seasonDate, addSeasonGames,
         seasonShare, KEY, BACKUP_KEY, V6_KEY, V6_BACKUP_KEY, V5_KEY, V5_BACKUP_KEY, V4_KEY, V4_BACKUP_KEY,
         V3_KEY, DEFAULT_SETTINGS, COLORS, validTipoff, tipoffLabel, sortDay, cornerLabel } from '../app/storage.js';
import { CHARTS } from '../scripts/charts.mjs';

/* Every document that paints themed content before its first frame, and so
   carries its own copy of the theme resolution. The roster-size pages are
   generated from about.html's copy (scripts/charts.mjs), which is why they can
   join this list without adding a maintenance burden — but they are still
   checked, because the generator is a thing someone could take away. */
const THEMED = ['index.html', 'about.html', '404.html', ...CHARTS.map(c => c.file)];

const emptyConstraints = () => ({
  minMinutes: {}, maxMinutes: {}, pairs: [], avoids: [],
  openingFive: [], lastPeriodFive: [], maxConsecutive: 0,
  targetSlots: {}, lockedTargets: [], closing: { stints: 2, players: [] }, units: [],
});
const newGame = () => ({ id: 'gnew', label: '', tipoff: '', periods: 4, periodMinutes: 8,
  granMode: 'everyN', granValue: 4, out: [], useCarryover: false, strategy: 'balanced',
  seed: 1, constraints: emptyConstraints() });
const H = { emptyConstraints, newGame };

const good = () => ({
  version: 3,
  players: [
    { id: 'a', name: 'Marcus Webb', number: '4', shortName: '' },
    { id: 'b', name: 'Eli Tran', number: '', shortName: 'ELI' },
  ],
  day: { name: 'Sat', games: [{ ...newGame(), id: 'g1', out: ['b'],
    constraints: { ...emptyConstraints(), maxMinutes: { a: 12 }, pairs: [['a', 'b']] } }] },
  activeGame: 0, view: 'games',
  ui: { copies: 2, showMinutes: false, printScope: 'game', cardId: 'short', theme: 'auto' },
});

test('a valid record round-trips unchanged in substance', () => {
  const s = sanitize(good(), H);
  assert.equal(s.teams[0].players.length, 2);
  assert.equal(s.teams[0].days[0].games[0].constraints.maxMinutes.a, 12);
  assert.deepEqual(s.teams[0].days[0].games[0].constraints.pairs, [['a', 'b']]);
  assert.deepEqual(s.teams[0].days[0].games[0].out, ['b']);
});

test('keepOnFloor persists like the other two pair rules, and is empty when the key is absent', () => {
  // every record written before the rule shipped has no key at all, and the
  // whole point of storing it beside pairs/avoids is that it needs no v7
  assert.deepEqual(sanitize(good(), H).teams[0].days[0].games[0].constraints.keepOnFloor, []);

  const raw = good();
  raw.day.games[0].constraints.keepOnFloor = [['a', 'b'], ['a', 'ghost'], 'nope'];
  const c = sanitize(raw, H).teams[0].days[0].games[0].constraints;
  assert.deepEqual(c.keepOnFloor, [['a', 'b']], 'dangling and malformed entries are dropped');
});

test('#644 keepOnFloor keeps a group of 2 to 5 distinct valid ids, in the order saved', () => {
  const raw = good();
  raw.players = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, name: `Kid ${id}`, number: '', shortName: '' }));
  raw.day.games[0].constraints.keepOnFloor = [
    ['a', 'b', 'c'],                       // a group of three: kept
    ['f', 'e', 'd', 'c', 'b'],             // five: kept
    ['a', 'b', 'c', 'd', 'e', 'f'],        // six: too many
    ['a'],                                 // one: not a group
    ['a', 'b', 'a'],                       // a repeated id
    ['a', 'b', 'ghost'],                   // an unknown id
    ['a', 'b', true],                      // a flag where an id should be
  ];
  const c = sanitize(raw, H).teams[0].days[0].games[0].constraints;
  assert.deepEqual(c.keepOnFloor, [['a', 'b', 'c'], ['f', 'e', 'd', 'c', 'b']]);
});

test('late is the part of out that is only running late: a subset, de-duplicated, and empty when the key is absent', () => {
  // #504: a record from before the split has no key, so every kid already out is Out (not coming)
  assert.deepEqual(sanitize(good(), H).teams[0].days[0].games[0].late, []);

  const raw = good();
  raw.day.games[0].out = ['a', 'b'];
  raw.day.games[0].late = ['b', 'b', 'ghost'];
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].late, ['b'], 'unknown ids and repeats are dropped');

  raw.day.games[0].out = ['b'];
  raw.day.games[0].late = ['a', 'b'];
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].late, ['b'], 'a kid who is here cannot be running late');

  raw.day.games[0].late = 'b';
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].late, [], 'junk is empty');
});

test('garbage in returns null rather than a broken state', () => {
  for (const junk of [null, undefined, 'nope', 42, [], true]) {
    assert.equal(sanitize(junk, H), null, String(junk));
  }
});

test('constraints pointing at players who no longer exist are dropped, not kept dangling', () => {
  const raw = good();
  raw.day.games[0].constraints.maxMinutes.ghost = 10;
  raw.day.games[0].constraints.pairs.push(['a', 'ghost']);
  raw.day.games[0].constraints.openingFive = ['a', 'ghost'];
  raw.day.games[0].out.push('ghost');
  const s = sanitize(raw, H);
  const c = s.teams[0].days[0].games[0].constraints;
  assert.deepEqual(c.pairs, [['a', 'b']], 'the dangling pair is gone');
  assert.deepEqual(c.openingFive, ['a']);
  assert.deepEqual(s.teams[0].days[0].games[0].out, ['b']);
  // this case was set up here from the start and never actually asserted, so
  // a minutes cap naming a stranger survived sanitize until multi-team
  assert.deepEqual(Object.keys(c.maxMinutes), ['a'], 'so is the dangling cap');
});

test('duplicate player ids are collapsed so two kids cannot merge', () => {
  const raw = good();
  raw.players.push({ id: 'a', name: 'Impostor' });
  const s = sanitize(raw, H);
  assert.equal(s.teams[0].players.length, 2);
  assert.equal(s.teams[0].players.find(p => p.id === 'a').name, 'Marcus Webb', 'the first wins');
});

test('players missing an id are discarded, valid ones survive', () => {
  const raw = good();
  raw.players.push({ name: 'No Id' }, null, 'garbage');
  const s = sanitize(raw, H);
  assert.equal(s.teams[0].players.length, 2);
});

test('out-of-range numbers are clamped to something usable', () => {
  const raw = good();
  Object.assign(raw.day.games[0], { periods: 999, periodMinutes: -4, granValue: 0 });
  raw.day.games[0].constraints.maxConsecutive = 500;
  raw.activeGame = 99;
  const s = sanitize(raw, H);
  const g = s.teams[0].days[0].games[0];
  assert.ok(g.periods >= 1 && g.periods <= 8, `periods ${g.periods}`);
  assert.ok(g.periodMinutes >= 1, `periodMinutes ${g.periodMinutes}`);
  assert.ok(g.granValue >= 1, `granValue ${g.granValue}`);
  assert.ok(g.constraints.maxConsecutive <= 20);
  assert.equal(s.teams[0].activeGame, 0, 'an out-of-range active tab cannot point at nothing');
});

test('unknown enum values fall back instead of breaking the UI', () => {
  const raw = good();
  raw.day.games[0].granMode = 'telepathy';
  raw.day.games[0].strategy = 'vibes';
  raw.ui.theme = 'chartreuse';
  raw.ui.printScope = 'galaxy';
  raw.view = 'nowhere';
  const s = sanitize(raw, H);
  assert.equal(s.teams[0].days[0].games[0].granMode, 'everyN');
  assert.equal(s.teams[0].days[0].games[0].strategy, 'balanced');
  assert.equal(s.ui.theme, 'auto');
  assert.equal(s.ui.printScope, 'game');
  assert.equal(s.view, 'today', 'an unrecognized view opens Today (#23)');
});

test('a record with no ui.theme at all loads as auto, not just one holding a bad value', () => {
  /* The 'chartreuse' case above proves a JUNK value falls back. #22's
     Appearance group needs the other case too: an older record that never had
     the key, because it predates the theme entirely, or one saved with no `ui`
     block at all. Both must open on Automatic, not crash sanitize or read
     `undefined` straight through. */
  const noKey = good();
  delete noKey.ui.theme;
  assert.equal(sanitize(noKey, H).ui.theme, 'auto', 'ui.theme missing from an otherwise-present ui block');

  const noBlock = good();
  delete noBlock.ui;
  assert.equal(sanitize(noBlock, H).ui.theme, 'auto', 'no ui block at all');
});

test('a save written before #19 loads with its strategy, balance and level unchanged', () => {
  /* #19 renamed these words on screen only; the stored spelling is the one
     CONTEXT.md's "In code" lines give for each term, and storage.js must not
     translate it. See Strategies (Even/By hand/Steady) and Team and players
     (Level) there for the mapping.

     Alongside the four spec values this also pins a NON-default neighbour for
     each: 'balanced', 'even' and 3 are sanitizeTeam's own fallback for an
     unrecognized strategy, balance and tier, so a rewrite that always returned
     the fallback would still pass a test that only ever stored the fallback
     value. 'closers', 'start' and tier 5 are not the fallback and must come
     back exactly as written too. */
  const raw = good();
  raw.players[0].tier = 3;
  raw.players[1].tier = 5;
  raw.day.games[0].strategy = 'balanced';
  raw.day.games[0].balance = 'even';
  raw.day.games.push({ ...newGame(), id: 'g2', strategy: 'minutes', balance: 'even' });
  raw.day.games.push({ ...newGame(), id: 'g3', strategy: 'closers', balance: 'start' });
  const s = sanitize(raw, H);
  const games = s.teams[0].days[0].games;
  assert.equal(s.teams[0].players[0].tier, 3, 'tier 3 must stay 3, not become a level name');
  assert.equal(s.teams[0].players[1].tier, 5, 'tier 5 is not the fallback and must not be reset to it');
  assert.equal(games[0].strategy, 'balanced', 'balanced must not be rewritten to even/by-hand/etc');
  assert.equal(games[0].balance, 'even', 'the even shape must not be rewritten to steady');
  assert.equal(games[1].strategy, 'minutes', 'minutes must not be rewritten to by-hand or balanced');
  assert.equal(games[1].balance, 'even', 'a second game keeps its own balance value too');
  assert.equal(games[2].strategy, 'closers', 'closers is not the fallback and must not be reset to balanced');
  assert.equal(games[2].balance, 'start', 'start is not the fallback and must not be reset to even');
});

test('a record with no games gets one rather than rendering nothing', () => {
  const raw = good();
  raw.day.games = [];
  const s = sanitize(raw, H);
  assert.equal(s.teams[0].days[0].games.length, 1);
});

test('a missing constraints object is filled in, not left undefined', () => {
  const raw = good();
  delete raw.day.games[0].constraints;
  const s = sanitize(raw, H);
  const c = s.teams[0].days[0].games[0].constraints;
  assert.deepEqual(c.pairs, []);
  assert.deepEqual(c.closing, { stints: 2, players: [] });
  assert.equal(c.maxConsecutive, 0);
});

test('maxBench round-trips, is clamped like maxConsecutive, and a record without it loads as 0', () => {
  const load = v => {
    const raw = good();
    if (v !== undefined) raw.day.games[0].constraints.maxBench = v;
    return sanitize(raw, H).teams[0].days[0].games[0].constraints.maxBench;
  };
  assert.equal(load(3), 3);
  assert.equal(load(500), 20);
  assert.equal(load(-2), 0);
  assert.equal(load(undefined), 0);
});

test('sanitize is idempotent', () => {
  const once = sanitize(good(), H);
  assert.deepEqual(sanitize(once, H), once);
});

/* ---- #100: a day has a real calendar date ---- */

const TODAY = new Date(2026, 8, 28); // 2026-09-28
const NEXT_BOOT = new Date(2026, 8, 29); // a later sanitize, same stored day

test('an absent day.date is the migration: it lands on today, the phone\'s own day', () => {
  const s = sanitize(good(), { ...H, today: TODAY });
  assert.equal(s.teams[0].days[0].date, '2026-09-28');
});

test('a valid day.date is kept exactly as it was', () => {
  const raw = good();
  raw.day.date = '2025-12-25';
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].days[0].date, '2025-12-25', 'a real date must not be overwritten by today');
});

test('a malformed day.date is treated as absent, not kept as junk', () => {
  for (const bad of ['2026-13-40', 42, '', null, '2026-02-30', 'yesterday']) {
    const raw = good();
    raw.day.date = bad;
    const s = sanitize(raw, { ...H, today: TODAY });
    assert.equal(s.teams[0].days[0].date, '2026-09-28',
      `${JSON.stringify(bad)} should fall back to today, not survive`);
  }
});

test('a migrated day.date is stable: it does not drift forward on a later boot', () => {
  const once = sanitize(good(), { ...H, today: TODAY });
  const twice = sanitize(once, { ...H, today: NEXT_BOOT });
  assert.equal(twice.teams[0].days[0].date, '2026-09-28',
    'once a day is dated, it keeps that date no matter when it is next sanitized');
});

test('in-game overrides survive a reload, and stale ones are dropped', () => {
  const raw = good();
  raw.players.push(
    { id: 'c', name: 'Devon Ellis' }, { id: 'd', name: 'Kade Brenner' },
    { id: 'e', name: 'Aaron Volk' }, { id: 'f', name: 'Jack Morrison' });
  // `good()` sits 'b' out; clear that here so this test is about stale ids
  // only. Overrides naming a player who is out are covered in availability.test.js.
  raw.day.games[0].out = [];
  raw.day.games[0].live = { at: 3, overrides: {
    2: ['a', 'b', 'c', 'd', 'e'],       // valid
    4: ['a', 'b', 'c'],                  // too few — must be dropped
    5: ['a', 'b', 'c', 'd', 'ghost'],    // names a departed player — dropped
  } };
  const s = sanitize(raw, H);
  const live = s.teams[0].days[0].games[0].live;
  assert.equal(live.at, 3);
  assert.deepEqual(Object.keys(live.overrides), ['2']);
  assert.deepEqual(live.overrides[2], ['a', 'b', 'c', 'd', 'e']);
});

test('a game with no live block gets a valid one', () => {
  const s = sanitize(good(), H);
  assert.deepEqual(s.teams[0].days[0].games[0].live, { at: 0, overrides: {} });
});

/* #135: `sanitizeGames` keeps `live.finished` only when the saved value is
 * exactly `true`, and writes no key at all otherwise -- absent means "not
 * finished", the same pattern `useSeasonTargets` uses. */
test('a finished game keeps live.finished true through sanitize', () => {
  const raw = good();
  raw.day.games[0].live = { at: 3, overrides: {}, finished: true };
  const s = sanitize(raw, H);
  assert.deepEqual(s.teams[0].days[0].games[0].live, { at: 3, overrides: {}, finished: true });
});

test('live.finished is dropped, not kept as false, when it is not exactly true', () => {
  const raw = good();
  for (const bad of ['yes', 1, false]) {
    raw.day.games[0].live = { at: 2, overrides: {}, finished: bad };
    const s = sanitize(raw, H);
    assert.deepEqual(s.teams[0].days[0].games[0].live, { at: 2, overrides: {} },
      `finished: ${JSON.stringify(bad)} must not survive sanitize`);
  }
});

/* ---- #101: a team holds a list of days ---- */

// The v7 team shape every case below starts from -- `days` is the one thing
// that varies case to case; `extra` overrides a top-level field (activeDay,
// activeGame) for the clamping case.
const v7Record = (days, extra) => ({
  version: 7, onboarded: true,
  teams: [{
    id: 't1', name: 'Hawks', players: good().players, activeGame: 0,
    days, season: { games: [] }, settings: {},
    ...extra,
  }],
});

test('a v6 record with one day migrates to teams[].days = [day], the game and its plan intact', () => {
  const raw = good();
  raw.day.games[0].live = { at: 2, overrides: {} };
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].days.length, 1);
  assert.equal(s.teams[0].days[0].name, 'Sat');
  assert.equal(s.teams[0].days[0].date, '2026-09-28');
  assert.equal(s.teams[0].days[0].games.length, 1);
  assert.equal(s.teams[0].days[0].games[0].id, 'g1');
  assert.equal(s.teams[0].days[0].games[0].live.at, 2, 'the plan and live progress ride along');
  assert.equal(s.teams[0].activeGame, 0, 'activeGame still points at the same game');
  assert.equal(s.teams[0].activeDay, 0);
});

test('a v7 record keeps its days, sorted by date, and a malformed date becomes today', () => {
  const raw = v7Record([
    { name: 'Sun', date: '2026-09-27', games: [{ ...newGame(), id: 'g2' }] },
    { name: 'Sat', date: 'nope', games: [{ ...newGame(), id: 'g1' }] },
  ]);
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.deepEqual(s.teams[0].days.map(d => d.date), ['2026-09-27', '2026-09-28'],
    'a malformed date becomes today, which sorts after the 27th');
  assert.deepEqual(s.teams[0].days.map(d => d.games[0].id), ['g2', 'g1']);
});

test('two days with the same date merge, games in stored order', () => {
  const raw = v7Record([
    { name: 'Sat', date: '2026-09-26', games: [{ ...newGame(), id: 'g1' }] },
    { name: 'Sat evening', date: '2026-09-26', games: [{ ...newGame(), id: 'g2' }] },
  ]);
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].days.length, 1, 'the two same-dated days merge into one');
  assert.deepEqual(s.teams[0].days[0].games.map(g => g.id), ['g1', 'g2'],
    'games land in stored order, first day first');
});

test('a day with no games is dropped', () => {
  const raw = v7Record([
    { name: '', date: '2026-09-26', games: [] },
    { name: 'Sat', date: '2026-09-27', games: [{ ...newGame(), id: 'g1' }] },
  ]);
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].days.length, 1);
  assert.equal(s.teams[0].days[0].date, '2026-09-27');
});

test('#126: a v7 record with every day emptied loads with zero days, not a fallback game', () => {
  const raw = v7Record([{ name: 'Sat', date: '2026-09-20', games: [] }]);
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].days.length, 0, 'a real days array means the coach removed every game -- no fallback');
  assert.equal(s.teams[0].activeDay, 0);
  assert.equal(s.teams[0].activeGame, 0);
});

test('#126: a v7 record with days: [] loads with zero days, activeDay and activeGame both 0', () => {
  const raw = v7Record([]);
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].days.length, 0);
  assert.equal(s.teams[0].activeDay, 0);
  assert.equal(s.teams[0].activeGame, 0);
});

test('activeDay clamps into range, and activeGame clamps against that day\'s own games', () => {
  const raw = v7Record([
    { name: 'Sat', date: '2026-09-26', games: [{ ...newGame(), id: 'g1' }] },
    { name: 'Sun', date: '2026-09-27',
      games: [{ ...newGame(), id: 'g2' }, { ...newGame(), id: 'g3' }] },
  ], { activeDay: 9, activeGame: 9 });
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.equal(s.teams[0].activeDay, 1, 'clamped to the last day');
  assert.equal(s.teams[0].activeGame, 1, 'clamped to the last game of THAT day, not the first day\'s');
});

test('sanitize is idempotent over a multi-day team', () => {
  const raw = v7Record([
    { name: 'Sat', date: '2026-09-26', games: [{ ...newGame(), id: 'g1' }] },
    { name: 'Sun', date: '2026-09-27', games: [{ ...newGame(), id: 'g2' }] },
  ]);
  const once = sanitize(raw, { ...H, today: TODAY });
  const twice = sanitize(once, { ...H, today: NEXT_BOOT });
  assert.deepEqual(twice, once);
});

test('#102: an old `when` is dropped on load, whatever it said, with no version branch', () => {
  const raw = v7Record([{ name: 'Sat', date: '2026-09-26', games: [
    { ...newGame(), id: 'g1', when: 'Sat 9:00' },
    { ...newGame(), id: 'g2', when: '10:00' },
  ] }]);
  const s = sanitize(raw, { ...H, today: TODAY });
  const games = s.teams[0].days[0].games;
  assert.equal(games[0].tipoff, '', 'free text is not a time');
  assert.equal(games[1].tipoff, '', 'even one that looks like a time -- it was typed, not picked');
  assert.equal(games[0].id, 'g1', 'every other field rides along a dropped tipoff');
  assert.equal(games[0].periods, 4);
});

test('#102: a record with a valid tipoff keeps it; a malformed one is treated as absent', () => {
  const raw = v7Record([{ name: 'Sat', date: '2026-09-26', games: [
    { ...newGame(), id: 'g1', tipoff: '09:00' },
    { ...newGame(), id: 'g2', tipoff: '9:00' },
    { ...newGame(), id: 'g3', tipoff: '25:00' },
    { ...newGame(), id: 'g4', tipoff: '12:60' },
    { ...newGame(), id: 'g5', tipoff: 42 },
  ] }]);
  const s = sanitize(raw, { ...H, today: TODAY });
  const byId = Object.fromEntries(s.teams[0].days[0].games.map(g => [g.id, g.tipoff]));
  assert.equal(byId.g1, '09:00');
  assert.equal(byId.g2, '');
  assert.equal(byId.g3, '');
  assert.equal(byId.g4, '');
  assert.equal(byId.g5, '');
});

test('#102: loading sorts a day by tip-off -- timed first, earliest first, untimed after in order', () => {
  const raw = v7Record([{ name: 'Sat', date: '2026-09-26', games: [
    { ...newGame(), id: 'B', tipoff: '' },
    { ...newGame(), id: 'C', tipoff: '13:00' },
    { ...newGame(), id: 'A', tipoff: '09:00' },
    { ...newGame(), id: 'D', tipoff: '' },
  ] }]);
  const s = sanitize(raw, { ...H, today: TODAY });
  assert.deepEqual(s.teams[0].days[0].games.map(g => g.id), ['A', 'C', 'B', 'D']);
});

test('the record saves under benchcard.v7 / benchcard.v7.bak and stamps version 7', () => {
  assert.equal(KEY, 'benchcard.v7');
  assert.equal(BACKUP_KEY, 'benchcard.v7.bak');
  assert.equal(sanitize(good(), H).version, 7);
});

test('a v6 record under its own key loads through loadState, migrated, its day rebuilt as days', () => {
  const raw = good();
  raw.day.games[0].live = { at: 2, overrides: {} };
  const r = withStore({ [V6_KEY]: JSON.stringify(raw) }, () => loadState(H));
  assert.equal(r.migrated, true);
  assert.equal(r.migratedFrom, 6);
  assert.equal(r.state.teams[0].days.length, 1);
  assert.equal(r.state.teams[0].days[0].games[0].id, 'g1');
  assert.equal(r.state.teams[0].days[0].games[0].live.at, 2, 'the plan and live progress ride along');
});

test('card size falls back to pocket unless the record says half-sheet', () => {
  assert.equal(sanitize(good(), H).ui.cardSize, 'pocket');
  const half = good(); half.ui.cardSize = 'half';
  assert.equal(sanitize(half, H).ui.cardSize, 'half');
  const junk = good(); junk.ui.cardSize = 'billboard';
  assert.equal(sanitize(junk, H).ui.cardSize, 'pocket');
});

test('gameView defaults to timeline, round-trips card, rejects junk, and drops cardOpen (#29)', () => {
  assert.equal(sanitize(good(), H).ui.gameView, 'timeline', 'no gameView at all defaults to timeline');
  const card = good(); card.ui.gameView = 'card';
  assert.equal(sanitize(card, H).ui.gameView, 'card');
  const junk = good(); junk.ui.gameView = 'grid';
  assert.equal(sanitize(junk, H).ui.gameView, 'timeline');
  const old = good(); old.ui.cardOpen = true;
  assert.equal(sanitize(old, H).ui.cardOpen, undefined, 'cardOpen is no longer kept');
});

test('tourSeen persists so the first-run tour never runs twice', () => {
  assert.equal(sanitize(good(), H).tourSeen, false);
  const seen = good(); seen.tourSeen = true;
  assert.equal(sanitize(seen, H).tourSeen, true);
  // a missing or junk value must land on "not seen" rather than undefined,
  // so the flag is always a real boolean by the time the UI reads it
  for (const junk of [undefined, null, 0, '']) {
    const r = good(); r.tourSeen = junk;
    assert.equal(sanitize(r, H).tourSeen, false, String(junk));
  }
});

/* loadState reads `localStorage` as a bare global, so a Map-backed stub is all
   it takes to run the recovery paths under node. The map is handed to `fn` as
   well, because a test about what `saveState` WROTE has to read it back. */
const withStore = (entries, fn) => {
  const m = new Map(Object.entries(entries));
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) },
  });
  try { return fn(m); }
  finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else delete globalThis.localStorage;
  }
};

test('a save written before #19 loads unchanged through loadState too, not sanitize() alone', () => {
  /* S9: sanitize() being right does not prove loadState() is. A rename step
     added only in loadState -- after `const s = sanitize(raw, helpers)`, on
     the record it is about to return -- would sail past every test above,
     because all of them call sanitize() directly and never boot through the
     real load path. Same fixture as the sanitize() test, driven through
     loadState() instead. */
  const raw = good();
  raw.players[0].tier = 3;
  raw.players[1].tier = 5;
  raw.day.games[0].strategy = 'balanced';
  raw.day.games[0].balance = 'even';
  raw.day.games.push({ ...newGame(), id: 'g2', strategy: 'minutes', balance: 'even' });
  raw.day.games.push({ ...newGame(), id: 'g3', strategy: 'closers', balance: 'start' });
  const r = withStore({ [KEY]: JSON.stringify(raw) }, () => loadState(H));
  const games = r.state.teams[0].days[0].games;
  assert.equal(r.state.teams[0].players[0].tier, 3, 'tier 3 must stay 3 through loadState too');
  assert.equal(r.state.teams[0].players[1].tier, 5, 'tier 5 must stay 5 through loadState too');
  assert.equal(games[0].strategy, 'balanced', 'balanced must not be rewritten by loadState');
  assert.equal(games[0].balance, 'even', 'even must not be rewritten to steady by loadState');
  assert.equal(games[1].strategy, 'minutes', 'minutes must not be rewritten by loadState');
  assert.equal(games[1].balance, 'even', 'the second game keeps its own balance through loadState');
  assert.equal(games[2].strategy, 'closers', 'closers must not be reset to balanced by loadState');
  assert.equal(games[2].balance, 'start', 'start must not be reset to even by loadState');
});

test('a readable main record loads without claiming a recovery', () => {
  const r = withStore({ [KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(r.recovered, false);
  assert.equal(r.recoveredFrom, undefined);
  assert.equal(r.state.teams[0].players.length, 2);
});

test('a corrupt main record recovers and is reported as unreadable', () => {
  const r = withStore({ [KEY]: '{not json', [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(r.recovered, true);
  assert.equal(r.recoveredFrom, 'unreadable');
  assert.equal(r.state.teams[0].players.length, 2);
});

test('an absent main record recovers but is reported as missing, not unreadable', () => {
  // an evicted key is not a corrupt one: there was nothing to read, so telling
  // the coach their save was unreadable would invent a corruption
  const r = withStore({ [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(r.recovered, true);
  assert.equal(r.recoveredFrom, 'missing');
});

test('a main record that parses but is not a whole record recovers as incomplete', () => {
  /* Present, readable, and rejected. It used to be reported as "missing",
     which is a false statement about bytes sitting right there -- the key is
     neither absent nor unreadable, it just is not a record we wrote. */
  const empty = { ...good(), players: [], onboarded: false };
  const r = withStore({ [KEY]: JSON.stringify(empty), [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(r.recovered, true);
  assert.equal(r.recoveredFrom, 'incomplete');
  // and the half-written shapes that reach an object still recover the same way
  for (const junk of ['{}', '{"teams":[]}', '{"version":6}']) {
    const j = withStore({ [KEY]: junk, [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
    assert.equal(j.recovered, true, junk);
    assert.equal(j.recoveredFrom, 'incomplete', junk);
    assert.equal(j.state.teams[0].players.length, 2, junk);
  }
});

/* ---- A36: deleting the last team must stay deleted ---- *
 *
 * `removeTeam()` on the last team writes one team, no players and
 * `onboarded: false`, and `saveState` promotes the pre-delete record to the
 * backup at the same moment. The loader used to reject that record for being
 * empty, take the backup, and hand the coach back the team they had just
 * deleted -- under a banner blaming a save failure that never happened. */
const emptiedByDelete = () => ({
  version: 7, onboarded: false, tourSeen: true,
  teams: [{ id: 't9', name: '', players: [], days: [{ name: '', games: [] }], activeDay: 0,
            season: { games: [] }, settings: {}, activeGame: 0 }],
  activeTeam: 0, view: 'games', ui: {},
});

test('a record emptied by removing the last team loads as empty, not recovered', () => {
  const r = withStore({ [KEY]: JSON.stringify(emptiedByDelete()),
                        [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(r.recovered, false, 'the backup must not overrule a deliberate deletion');
  assert.equal(r.recoveredFrom, undefined);
  assert.equal(r.state.onboarded, false, 'an empty app is expressed as not onboarded');
  assert.equal(r.state.teams.length, 1);
  assert.equal(r.state.teams[0].players.length, 0, 'the deleted team must not come back');
});

test('completeness, not emptiness, is what lets the empty record through', () => {
  /* Each of these is the same empty record with one vital sign missing, and
     each must still fall back to the backup: the point is not "empty is fine",
     it is "a whole record we wrote is entitled to say the coach has no team". */
  const missingSign = [
    ['no version', r => { delete r.version; }],
    ['a version we never wrote', r => { r.version = 5; }],
    ['no teams array', r => { delete r.teams; }],
    ['an empty teams array', r => { r.teams = []; }],
    ['onboarded absent rather than false', r => { delete r.onboarded; }],
    ['onboarded as a non-boolean', r => { r.onboarded = 0; }],
  ];
  for (const [what, break_] of missingSign) {
    const rec = emptiedByDelete(); break_(rec);
    const r = withStore({ [KEY]: JSON.stringify(rec),
                          [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
    assert.equal(r.recovered, true, what);
    assert.equal(r.state.teams[0].players.length, 2, what);
  }
});

test('the backup still rescues an absent or unreadable primary', () => {
  // the half the fix must not break: the guard exists because this happens
  const gone = withStore({ [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(gone.recovered, true);
  assert.equal(gone.recoveredFrom, 'missing');
  assert.equal(gone.state.teams[0].players.length, 2);

  const junk = withStore({ [KEY]: '{not json', [BACKUP_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(junk.recovered, true);
  assert.equal(junk.recoveredFrom, 'unreadable');
  assert.equal(junk.state.teams[0].players.length, 2);
});

/* ---- A37: the boot after a recovery must not eat the good backup ---- *
 *
 * `saveState` promotes whatever is under `KEY` to the backup before writing,
 * and on the boot AFTER a recovery `KEY` still holds the bytes `loadState`
 * threw out. Promoting those replaced the last known-good copy with `{not
 * json`. Not data loss on the day -- the recovered record is under `KEY` by
 * the time it happens -- but it leaves the coach with one copy instead of two
 * at exactly the moment they most need two. */
const bakPlayers = m => sanitize(JSON.parse(m.get(BACKUP_KEY)), H).teams[0].players.length;

test('a recovery boot leaves the good backup alone instead of promoting the junk', () => {
  /* Every shape the loader can reject and then recover from: bytes that do not
     parse, and bytes that parse into something we did not write whole. */
  for (const junk of ['{not json', '{}', '{"teams":[]}', '{"version":6}', '{"version":5,"teams":[{}],"onboarded":false}']) {
    withStore({ [KEY]: junk, [BACKUP_KEY]: JSON.stringify(good()) }, m => {
      const r = loadState(H);
      assert.equal(r.recovered, true, junk);
      assert.equal(saveState(r.state), null, junk);
      assert.notEqual(m.get(BACKUP_KEY), junk, `${junk} was promoted over the last known-good copy`);
      assert.equal(bakPlayers(m), 2, `the backup no longer holds a roster after ${junk}`);
      assert.equal(JSON.parse(m.get(KEY)).teams[0].players.length, 2, junk);
    });
  }
});

test('an ordinary save still promotes the record it is replacing', () => {
  // the half the fix must not break: the backup exists because this happens
  const first = JSON.stringify(sanitize(good(), H));
  withStore({ [KEY]: first }, m => {
    const next = sanitize(good(), H);
    next.teams[0].players = [];
    assert.equal(saveState(next), null);
    assert.equal(m.get(BACKUP_KEY), first, 'the previous record must reach the backup slot');
    assert.equal(bakPlayers(m), 2);
  });
});

test('a record emptied by removing the last team is still promoted', () => {
  /* The A36 interplay, and the reason the promotion asks `complete` rather
     than "does it have a roster": a deliberate deletion is a whole record and
     is entitled to the backup slot like any other. Gating on players would
     quietly stop backing up the app's own empty state. */
  const emptied = JSON.stringify(emptiedByDelete());
  withStore({ [KEY]: emptied }, m => {
    const next = sanitize(good(), H);
    assert.equal(saveState(next), null);
    assert.equal(m.get(BACKUP_KEY), emptied, 'a whole record that says "no team" is still a good copy');
  });
});

test('nothing usable anywhere returns null rather than a phantom recovery', () => {
  assert.equal(withStore({}, () => loadState(H)), null);
  assert.equal(withStore({ [KEY]: '{not json', [BACKUP_KEY]: 'also junk' }, () => loadState(H)), null);
});

/* ================================================================== *
 * v3 → v4: one roster at the top level becomes one team
 *
 * The migration is the riskiest change in this file's history: there is
 * no server, so a coach's only copy of their roster is the record these
 * tests describe. Everything below asserts that nothing is lost.
 * ================================================================== */

test('a v3 record migrates to a single team with nothing lost', () => {
  const raw = good();                       // a genuine v3 shape: no `teams`
  raw.teamName = 'Wildcats 6th Grade';
  const s = sanitize(raw, H);

  assert.equal(s.version, 7);
  assert.equal(s.teams.length, 1, 'one roster in, one team out');
  const t = s.teams[0];
  assert.equal(t.name, 'Wildcats 6th Grade', 'teamName becomes the team name');
  assert.equal(t.players.length, 2);
  assert.deepEqual(t.players.map(p => p.id), ['a', 'b'], 'player ids are untouched');
  assert.equal(t.days[0].name, 'Sat');
  assert.equal(t.days[0].games.length, 1);
  assert.equal(t.days[0].games[0].constraints.maxMinutes.a, 12, 'constraints survive');
  assert.deepEqual(t.days[0].games[0].constraints.pairs, [['a', 'b']]);
  assert.deepEqual(t.days[0].games[0].out, ['b'], 'availability survives');
  assert.ok(t.id, 'the migrated team gets an id');
});

test('a v4 record round-trips both teams', () => {
  const a = good(), b = good();
  b.players = [{ id: 'z', name: 'Nia Brooks', number: '2', shortName: '' }];
  b.day = { name: 'Sun', games: [{ ...newGame(), id: 'g9', out: [] }] };
  const s = sanitize({ version: 4, onboarded: true, activeTeam: 1,
    teams: [{ ...a, name: 'Hawks' }, { ...b, name: 'Ravens' }] }, H);

  assert.equal(s.teams.length, 2);
  assert.deepEqual(s.teams.map(t => t.name), ['Hawks', 'Ravens']);
  assert.equal(s.activeTeam, 1);
  assert.deepEqual(s.teams[1].players.map(p => p.id), ['z']);
  assert.equal(s.teams[1].days[0].name, 'Sun');
});

test('one team cannot borrow another team\'s players', () => {
  // 'a' exists on team one only. A constraint on team two naming it is stale,
  // and honouring it would put a kid on a floor they are not on.
  const one = good();
  const two = good();
  two.players = [{ id: 'z', name: 'Nia', number: '', shortName: '' }];
  two.day.games[0].constraints.maxMinutes = { a: 12, z: 8 };
  two.day.games[0].constraints.pairs = [['a', 'z']];
  two.day.games[0].out = ['a'];
  const s = sanitize({ version: 4, teams: [one, two] }, H);

  const c = s.teams[1].days[0].games[0].constraints;
  assert.deepEqual(Object.keys(c.maxMinutes), ['z'], 'the other team\'s player is dropped');
  assert.deepEqual(c.pairs, [], 'a pair naming a stranger is not kept dangling');
  assert.deepEqual(s.teams[1].days[0].games[0].out, [], 'nor is their availability');
  assert.equal(s.teams[0].days[0].games[0].constraints.maxMinutes.a, 12, 'team one is untouched');
});

test('activeTeam cannot point past the end', () => {
  const s = sanitize({ version: 4, onboarded: true, activeTeam: 9, teams: [good()] }, H);
  assert.equal(s.activeTeam, 0);
});

test('a record with an empty teams array still gets a team', () => {
  const s = sanitize({ version: 4, onboarded: true, teams: [] }, H);
  assert.equal(s.teams.length, 1, 'falls back to reading the record as one team');
  assert.equal(s.teams[0].days[0].games.length, 1, 'and that team has a game');
});

test('teams are capped so a corrupt record cannot stall the boot', () => {
  const s = sanitize({ version: 4, onboarded: true, teams: Array(50).fill(good()) }, H);
  assert.equal(s.teams.length, 12);
});

test('sanitize is idempotent across the migration', () => {
  const once = sanitize(good(), H);
  const twice = sanitize(once, H);
  // ids are generated when absent, so compare everything else
  assert.deepEqual(twice.teams.map(t => ({ ...t, id: 0 })), once.teams.map(t => ({ ...t, id: 0 })));
  assert.equal(twice.version, 7);
});

test('onboarded survives a migration even with every player deleted', () => {
  const raw = good();
  raw.players = [];
  raw.onboarded = true;
  const s = sanitize(raw, H);
  assert.equal(s.onboarded, true, 'a coach who cleared their roster is not sent back to first run');
});

/* ================================================================== *
 * removing a player has to sweep every reference to their id
 *
 * Reported from a phone mid-game: five rows on the bench-mode screen
 * reading "undefined" behind "?" avatars. A live override is a whole
 * five the coach picked by hand; removing one of them left the other
 * four plus a dead id, and the bench view renders whatever the override
 * says. `sanitize` drops unresolvable overrides on load, so a reload
 * fixed it and it looked intermittent.
 * ================================================================== */

test('sanitize drops a live override holding an id that no longer exists', () => {
  const raw = good();
  raw.day.games[0].live = { at: 1, overrides: { 0: ['a', 'b', 'ghost', 'x', 'y'] } };
  const s = sanitize(raw, H);
  assert.deepEqual(s.teams[0].days[0].games[0].live.overrides, {},
    'an override that cannot be resolved must not survive a load');
});

test('an override of exactly five real players does survive', () => {
  const raw = good();
  raw.players.push(
    { id: 'c', name: 'Cole', number: '', shortName: '' },
    { id: 'd', name: 'Dev', number: '', shortName: '' },
    { id: 'e', name: 'Eli', number: '', shortName: '' },
  );
  raw.day.games[0].out = [];   // `good()` sits 'b' out; see availability.test.js
  raw.day.games[0].live = { at: 0, overrides: { 2: ['a', 'b', 'c', 'd', 'e'] } };
  const s = sanitize(raw, H);
  assert.deepEqual(s.teams[0].days[0].games[0].live.overrides[2], ['a', 'b', 'c', 'd', 'e']);
});

/* ================================================================== *
 * a player's color belongs to the player, not to their row
 * ================================================================== */

test('hue defaults to the current index, so existing records keep their colors', () => {
  const raw = good();
  const s = sanitize(raw, H);
  assert.deepEqual(s.teams[0].players.map(p => p.hue), [0, 1],
    'a record written before hues existed must look exactly as it did');
});

test('reordering the roster does not change anyone\'s color', () => {
  /* The bug this replaced: color was HUES[indexOf(player)], so dragging one
     player up the list recolored everyone below them. A coach who has learned
     "Leighton is the purple one" should not lose that for tidying their
     roster. */
  const raw = good();
  const first = sanitize(raw, H).teams[0].players;
  const before = Object.fromEntries(first.map(p => [p.id, p.hue]));

  // write it back reversed, the way a drag-to-reorder would
  raw.players = [...first].reverse();
  const after = sanitize(raw, H).teams[0].players;
  for (const p of after) {
    assert.equal(p.hue, before[p.id], `${p.id} changed color by being moved`);
  }
});

test('a hue survives a round trip rather than being reassigned', () => {
  const raw = good();
  raw.players[0].hue = 7;
  raw.players[1].hue = 3;
  const s = sanitize(raw, H);
  assert.deepEqual(s.teams[0].players.map(p => p.hue), [7, 3]);
});

test('the pre-paint theme script reads the key the app actually writes', () => {
  /* Both HTML files open with an inline copy of the theme resolution, because
     it has to run before the first paint and a shared module is two round
     trips away. That copy read `benchcard.v3` long after storage.js moved to
     v4, so a fresh install had nothing to read and fell back to
     prefers-color-scheme -- an explicit "dark" flashed white for ~130ms on
     every cold load, which is the one thing the script exists to prevent.
     Pin the key here so the next schema bump cannot quietly do it again. */
  for (const file of THEMED) {
    const src = readFileSync(new URL(`../app/${file}`, import.meta.url), 'utf8');
    const head = src.slice(0, src.indexOf('</script>'));
    const keys = [...head.matchAll(/localStorage\.getItem\('([^']+)'\)|get\('([^']+)'\)/g)]
      .map(m => m[1] || m[2]);
    assert.ok(keys.includes(KEY),
      `${file}'s pre-paint script does not read ${KEY}, the key storage.js writes`);
    assert.equal(keys[0], KEY,
      `${file} must try ${KEY} before any older key, or a stale record wins`);
    for (const old of [V6_KEY, V5_KEY, V4_KEY, V3_KEY]) {
      assert.ok(keys.includes(old),
        `${file} should still fall back to ${old} for a coach who has not been migrated`);
    }
    /* Newest first, all the way down: a returning coach whose v7 record has
       not been written yet must not pay a flash of the wrong theme, and a
       coach who has one must not have an older key answer ahead of it. */
    assert.deepEqual(keys, [KEY, V6_KEY, V5_KEY, V4_KEY, V3_KEY],
      `${file} must try the keys newest first, or a stale record wins`);
  }
});

test('the pre-paint theme scripts have not drifted apart', () => {
  const body = f => {
    const src = readFileSync(new URL(`../app/${f}`, import.meta.url), 'utf8');
    /* From the opening <script> tag, not from the top of the file: the head
       above it (meta tags, #24's text-scale opt-in among them) is per-page
       markup, not part of the theme script this test compares. */
    return src.slice(src.indexOf('<script>'), src.indexOf('</script>'))
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
      .replace(/\s+/g, ' ').trim();
  };
  /* The roster-size pages lift this script out of about.html at build time
     rather than keeping a copy (scripts/charts.mjs), so they cannot drift --
     but they are checked here anyway, because "cannot drift" is a property of
     a build step somebody could remove. */
  for (const f of THEMED) {
    if (f === 'index.html') continue;
    assert.equal(body(f), body('index.html'),
      `index.html and ${f} resolve the theme differently; arriving at one from the other will flash`);
  }
});

/* The other inline script in index.html: the one that paints the timeline's
   shape while the modules are still on the wire. It made exactly the mistake
   the theme script above made -- read one key, `benchcard.v3`, and kept
   reading it after v4 and v5 shipped -- so it parsed `null` and returned
   before drawing anything on every cold load since the multi-team migration.
   Nothing threw and nothing logged; the skeleton was simply never there.
   Both chains are pinned here now. */
const skeletonScript = () => {
  const src = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  const at = src.indexOf('tl-skel');
  return src.slice(src.lastIndexOf('<script>', at) + '<script>'.length, src.indexOf('</script>', at));
};

test('the timeline skeleton reads the key the app actually writes', () => {
  const keys = [...skeletonScript().matchAll(/localStorage\.getItem\('([^']+)'\)|get\('([^']+)'\)/g)]
    .map(m => m[1] || m[2]);
  assert.deepEqual(keys, [KEY, V6_KEY, V5_KEY, V4_KEY, V3_KEY],
    'the skeleton must try the keys newest first, the same chain as the theme script');
});

test('the timeline skeleton paints for a coach on the current schema', () => {
  // run the real inline script rather than reading it: the whole failure mode
  // here was code that looked right
  const paint = (store) => {
    const tl = { innerHTML: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const doc = { getElementById: id => (id === 'timeline' ? tl : null) };
    new Function('localStorage', 'document', skeletonScript())(
      { getItem: k => (k in store ? store[k] : null) }, doc);
    return tl;
  };
  const rows = tl => (tl.innerHTML.match(/tl-row/g) || []).length;

  const record = sanitize(good(), H);           // a v5 record, roster under teams[]
  record.teams[0].players = 'abcdefgh'.split('').map((id, i) =>
    ({ id, name: `P${i}`, number: String(i), shortName: '', hue: i }));

  const painted = paint({ [KEY]: JSON.stringify(record) });
  assert.equal(rows(painted), 8, 'one skeleton row per player on the active team');
  assert.equal(painted.attrs['aria-busy'], 'true');

  // the active team is the one being drawn, not team 0
  const two = JSON.parse(JSON.stringify(record));
  two.teams.push({ ...record.teams[0], players: record.teams[0].players.slice(0, 6) });
  two.activeTeam = 1;
  assert.equal(rows(paint({ [KEY]: JSON.stringify(two) })), 6);

  // an older key still answers for a coach who has not been migrated yet
  const v3 = { ...good(), onboarded: true };
  v3.players = record.teams[0].players.slice(0, 7);
  assert.equal(rows(paint({ [V3_KEY]: JSON.stringify(v3) })), 7,
    'a v3 record keeps its roster at the top level');

  // and a first-timer gets nothing -- the welcome screen is about to replace
  // this whole view, so a fake rotation would just flash at them
  assert.equal(paint({}).innerHTML, '');
  assert.equal(rows(paint({ [KEY]: JSON.stringify({ ...record, onboarded: false }) })), 0);
  assert.equal(rows(paint({ [KEY]: '{ not json' })), 0);
});

/* This test used to read `#welMinutes`, a plain `<input type="number">` on
   the welcome screen's own setup pane, and check its `max` against the same
   ceiling `periodMinutes` sanitizes to. #36 deletes that input along with the
   whole setup pane: the first-run flow's step 2 asks the same question with
   `stepperRow` + `stepFormat` instead (reuse, not a second control), the same
   MINUTES_LO/MINUTES_HI = 4/20 range the in-game fold already uses -- which
   is the narrower range this test's own comment already said the in-game
   control had moved to in #27, and `stepFormat`'s clamping is covered
   generically (any min/max) by test/sentence.test.js. There is no ceiling
   left at this seam to compare against storage's: the stepper's range is
   deliberately narrower, not "the same question" any more. */

/* ================================================================== *
 * v4 → v5: a season keeps its finished games
 *
 * The second migration in this file's history, and the same rule as the
 * first: there is no server, so the record these tests describe is the
 * coach's only copy of their roster. v4 is READ and never written, and a
 * v4 record has no `teams[].season` -- it must load into an empty one,
 * not a broken one, and lose nothing else on the way.
 * ================================================================== */

// a genuine v4 shape: `teams`, no `season` anywhere
const v4 = () => ({
  version: 4,
  onboarded: true,
  tourSeen: true,
  activeTeam: 1,
  view: 'roster',
  ui: { copies: 3, showMinutes: true, printScope: 'day', cardId: 'number',
        cardSize: 'half', cardOpen: true, tipDone: true, installDone: true,
        prints: 4, theme: 'dark' },
  teams: [
    { id: 't1', name: 'Hawks', activeGame: 0, players: [
        { id: 'a', name: 'Marcus Webb', number: '4', shortName: '', tier: 5, hue: 3 },
        { id: 'b', name: 'Eli Tran', number: '', shortName: 'ELI', tier: 2, hue: 7 }],
      day: { name: 'Sat', games: [{ ...newGame(), id: 'g1', label: 'Northgate', out: ['b'],
        live: { at: 2, overrides: {} },
        constraints: { ...emptyConstraints(), maxMinutes: { a: 12 }, pairs: [['a', 'b']] } }] } },
    { id: 't2', name: 'Ravens', activeGame: 0, players: [
        { id: 'z', name: 'Nia Brooks', number: '2', shortName: '', tier: 3, hue: 0 }],
      day: { name: '', games: [{ ...newGame(), id: 'g9' }] } },
  ],
});

test('a v4 record migrates forward with an empty season and nothing else lost', () => {
  const s = sanitize(v4(), H);

  assert.equal(s.version, 7);
  assert.equal(s.teams.length, 2, 'both teams survive');
  assert.deepEqual(s.teams.map(t => t.name), ['Hawks', 'Ravens']);
  assert.equal(s.activeTeam, 1);
  for (const t of s.teams) {
    assert.deepEqual(t.season, { games: [] },
      'a v4 team has no season, and an absent one must load empty rather than undefined');
  }
  // everything a coach would notice, checked field by field: this is the
  // migration, so "it still parses" is not the bar
  const t = s.teams[0];
  assert.deepEqual(t.players.map(p => p.id), ['a', 'b'], 'player ids are untouched');
  assert.deepEqual(t.players.map(p => p.name), ['Marcus Webb', 'Eli Tran']);
  assert.deepEqual(t.players.map(p => p.number), ['4', '']);
  assert.deepEqual(t.players.map(p => p.shortName), ['', 'ELI']);
  assert.deepEqual(t.players.map(p => p.tier), [5, 2], 'levels survive');
  assert.deepEqual(t.players.map(p => p.hue), [3, 7], 'colors survive');
  assert.equal(t.days[0].name, 'Sat');
  assert.equal(t.days[0].games[0].label, 'Northgate');
  assert.deepEqual(t.days[0].games[0].out, ['b'], 'availability survives');
  assert.equal(t.days[0].games[0].live.at, 2, 'how far into the game survives');
  assert.equal(t.days[0].games[0].constraints.maxMinutes.a, 12, 'constraints survive');
  assert.deepEqual(t.days[0].games[0].constraints.pairs, [['a', 'b']]);
  assert.equal(s.teams[1].players[0].name, 'Nia Brooks');
  assert.equal(s.tourSeen, true);
  assert.equal(s.view, 'team',
    'the view key was renamed in A40 slice 2 and an old record carries the old '
    + 'string; `sanitize` translates it, which is what stops a backup file '
    + 'written last season landing on the wrong page');
  assert.deepEqual(s.ui, sanitize(v4(), H).ui);
  assert.equal(s.ui.theme, 'dark');
  assert.equal(s.ui.prints, 4);
  assert.equal(s.ui.installDone, true);
});

test('the v4 → v5 migration is shape-driven, so it is idempotent', () => {
  const once = sanitize(v4(), H);
  assert.deepEqual(sanitize(once, H), once);
});

const seasonRecord = () => {
  const s = sanitize(v4(), H);
  s.teams[0].season.games = [
    { id: 'g1', date: '2026-11-08', day: 'Sat at Northgate', opponent: 'Northgate',
      periods: 4, periodMinutes: 8, minutes: { a: 18.5, b: 13.5 } },
    { id: 'g2', date: '2026-11-15', day: '', opponent: 'Kingsway',
      periods: 2, periodMinutes: 16, minutes: { a: 16, b: 16 } },
  ];
  return s;
};

test('a v5 record round-trips unchanged, season included', () => {
  const s = seasonRecord();
  assert.deepEqual(sanitize(s, H), s, 'a v5 record must survive a load byte for byte');
  // and through a write/read of the actual stored bytes, which is what a
  // reload really is
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify(s)), H), s);
});

test('a finished game keeps its date, format, opponent and minutes', () => {
  const g = sanitize(seasonRecord(), H).teams[0].season.games[0];
  assert.equal(g.id, 'g1');
  assert.equal(g.date, '2026-11-08');
  assert.equal(g.day, 'Sat at Northgate');
  assert.equal(g.opponent, 'Northgate');
  assert.equal(g.periods, 4);
  assert.equal(g.periodMinutes, 8);
  assert.deepEqual(g.minutes, { a: 18.5, b: 13.5 });
});

test('the season carries no rotation level, ever', () => {
  const raw = seasonRecord();
  raw.teams[0].season.games[0].tier = 5;
  raw.teams[0].season.games[0].tiers = { a: 5 };
  const g = sanitize(raw, H).teams[0].season.games[0];
  assert.ok(!('tier' in g) && !('tiers' in g),
    'a level is a coaching judgement about a child and is banned from the record');
  assert.deepEqual(Object.keys(g).sort(),
    ['date', 'day', 'id', 'minutes', 'opponent', 'periodMinutes', 'periods']);
});

test('season minutes are NOT swept against the roster — history is not rewritten', () => {
  /* The opposite rule to constraints, deliberately. A cap naming a departed
     player is an instruction about a future game and honouring it would put
     the wrong kid on the floor, so it is dropped. A finished game's minutes
     are a fact: a kid who left in November still played those minutes in
     October, and deleting them is the exact loss this record exists to stop. */
  const raw = seasonRecord();
  raw.teams[0].season.games[0].minutes.departed = 12;
  const g = sanitize(raw, H).teams[0].season.games[0];
  assert.equal(g.minutes.departed, 12, 'a player who left the team still played');
});

test('junk in a season game is coerced rather than dropping the game', () => {
  const raw = seasonRecord();
  raw.teams[0].season.games.push({
    id: 'g3', date: 'last Saturday', day: 42, opponent: null,
    periods: 999, periodMinutes: -4,
    minutes: { a: 'lots', b: 8.005, c: -3, d: 1e9, e: null, f: '', g: true, h: '12' },
  });
  const g = sanitize(raw, H).teams[0].season.games[2];
  assert.equal(g.date, '', 'a date that is not YYYY-MM-DD reads as unknown, not as itself');
  assert.equal(g.day, '');
  assert.equal(g.opponent, '');
  assert.ok(g.periods >= 1 && g.periods <= 8, `periods ${g.periods}`);
  assert.ok(g.periodMinutes >= 1, `periodMinutes ${g.periodMinutes}`);
  assert.deepEqual(g.minutes, { b: 8.01, c: 0, d: 999, h: 12 },
    'unnumbers go, the rest is clamped and rounded to the cent of a minute');
});

test('a season that is missing, junk or half-written loads as an empty one', () => {
  for (const junk of [undefined, null, 42, 'season', [], {}, { games: null }, { games: 'g1' }]) {
    const raw = sanitize(v4(), H);
    raw.teams[0].season = junk;
    assert.deepEqual(sanitize(raw, H).teams[0].season, { games: [] }, String(junk));
  }
  const raw = sanitize(v4(), H);
  raw.teams[0].season = { games: [null, 'g1', 7, {}] };
  const games = sanitize(raw, H).teams[0].season.games;
  assert.equal(games.length, 1, 'only the object survives; it gets an id and empty minutes');
  assert.deepEqual(games[0].minutes, {});
});

test('two entries for one game id collapse, so nobody is counted twice', () => {
  const raw = seasonRecord();
  raw.teams[0].season.games.push({ ...raw.teams[0].season.games[0], minutes: { a: 99 } });
  const games = sanitize(raw, H).teams[0].season.games;
  assert.equal(games.length, 2, 'the duplicate is gone');
  assert.equal(games[0].minutes.a, 18.5, 'the first wins');
});

test('a season is capped, newest kept, so a corrupt record cannot stall the boot', () => {
  const raw = sanitize(v4(), H);
  raw.teams[0].season.games = Array.from({ length: 500 }, (_, i) => ({
    id: 'g' + i, date: '2026-11-08', opponent: '', periods: 4, periodMinutes: 8, minutes: {},
  }));
  const games = sanitize(raw, H).teams[0].season.games;
  assert.equal(games.length, 200);
  assert.equal(games.at(-1).id, 'g499', 'the newest games are the ones carryover cares about');
});

test('one team\'s season is its own', () => {
  const raw = seasonRecord();
  assert.deepEqual(sanitize(raw, H).teams[1].season, { games: [] },
    'a second team does not inherit the first one\'s history');
});

/* ---- the pure writers: one place knows what a finished game looks like ---- */

test('seasonGame takes the day\'s date exactly as handed, never "now"', () => {
  /* #100: a day carries its own date now, and it may not be today -- a
     part-played game filed the morning after must keep yesterday's date, not
     the moment `seasonGame` happens to run. So `date` is passed through
     unchanged rather than derived from a clock. */
  const g = seasonGame(
    { id: 'g1', periods: 4, periodMinutes: 8 }, { a: 10 }, { date: '2026-09-27' });
  assert.equal(g.date, '2026-09-27', 'the day\'s own date, not today\'s');
});

test('seasonGame takes the minutes it is handed, not the plan\'s', () => {
  const g = seasonGame(
    { id: 'g1', label: '  Northgate  ', periods: 4, periodMinutes: 8 },
    { a: 18.5, b: 13.5 },
    { dayName: ' Sat at Northgate ', date: '2026-11-08' });
  assert.deepEqual(g, { id: 'g1', date: '2026-11-08', day: 'Sat at Northgate',
    opponent: 'Northgate', periods: 4, periodMinutes: 8, minutes: { a: 18.5, b: 13.5 } });
  assert.deepEqual(sanitize({ teams: [{ ...v4().teams[0], season: { games: [g] } }] }, H)
    .teams[0].season.games[0], g, 'and what it builds is what the sanitizer accepts');
});

test('seasonGame stamps the coach\'s own day, not UTC', () => {
  // a Saturday game archived at 8pm Pacific is not Sunday's game
  assert.equal(seasonDate(new Date(2026, 10, 8, 20, 30)), '2026-11-08');
  assert.equal(seasonDate(new Date(2027, 0, 1, 0, 5)), '2027-01-01');
});

/* ---- #102: validTipoff, tipoffLabel, sortDay ---- */

test('validTipoff accepts zero-padded HH:MM and rejects everything else', () => {
  for (const [v, want, why] of [
    ['09:00', '09:00'],
    ['23:59', '23:59'],
    ['00:00', '00:00'],
    ['', '', 'absent is fine, and stays absent'],
    ['9:00', '', 'not zero-padded'],
    ['25:00', '', 'no such hour'],
    ['12:60', '', 'no such minute'],
    [42, '', 'not even a string'],
    ['Sat 9:00', '', 'old free text'],
  ]) assert.equal(validTipoff(v), want, why);
});

test('tipoffLabel reads the locale time built from local parts, empty for no tip-off', () => {
  assert.equal(tipoffLabel(''), '');
  assert.match(tipoffLabel('09:00', 'en-US'), /^9:00\s*AM$/);
  assert.match(tipoffLabel('13:30', 'en-US'), /^1:30\s*PM$/);
});

/* #103: the card's corner. One pure function, reusing `localDate` (never
   `new Date('YYYY-MM-DD')`, UTC) for the weekday and `tipoffLabel` for the
   time -- `locale` is a parameter so this pins 'en-US'. Values are the
   spec's own worked examples (docs/specs/103-card-weekday-tipoff.md, "What
   would settle it" item 1), not recomputed the way cornerLabel itself would. */
test('cornerLabel joins the weekday and the tip-off, en-US', () => {
  assert.match(cornerLabel('2026-09-26', '09:00', 'en-US'), /^Sat\s9:00\s*AM$/);
  assert.match(cornerLabel('2026-09-30', '12:30', 'en-US'), /^Wed\s12:30\s*PM$/);
});

test('cornerLabel drops the time when there is none, and the weekday when the date is invalid', () => {
  assert.equal(cornerLabel('2026-09-26', '', 'en-US'), 'Sat');
  assert.match(cornerLabel('not-a-date', '09:00', 'en-US'), /^9:00\s*AM$/);
  assert.equal(cornerLabel('not-a-date', '', 'en-US'), '');
});

test('sortDay stably sorts timed games first by tip-off, untimed after in their own order', () => {
  const b = { id: 'b', tipoff: '' };
  const c = { id: 'c', tipoff: '13:00' };
  const a = { id: 'a', tipoff: '09:00' };
  const d = { id: 'd', tipoff: '' };
  const games = [b, c, a, d];
  sortDay(games);
  assert.deepEqual(games.map(g => g.id), ['a', 'c', 'b', 'd']);
});

test('a game copies its minutes rather than aliasing the plan\'s object', () => {
  const mins = { a: 10 };
  const g = seasonGame({ id: 'g1', periods: 4, periodMinutes: 8 }, mins);
  mins.a = 99;
  assert.equal(g.minutes.a, 10);
});

test('archiving the same game twice cannot double a kid\'s minutes', () => {
  const season = { games: [] };
  const one = seasonGame({ id: 'g1', label: 'Northgate', periods: 4, periodMinutes: 8 }, { a: 18 });
  assert.equal(addSeasonGames(season, [one]), 1);
  assert.equal(addSeasonGames(season, [one]), 0, 'the second archive adds nothing');
  assert.equal(season.games.length, 1);
  assert.equal(addSeasonGames(season, [one, { ...one, id: 'g2' }]), 1, 'the new one still lands');
  assert.deepEqual(season.games.map(g => g.id), ['g1', 'g2']);
});

test('a duplicate inside one archive batch is filed once', () => {
  const season = { games: [] };
  const one = seasonGame({ id: 'g1', periods: 4, periodMinutes: 8 }, { a: 18 });
  assert.equal(addSeasonGames(season, [one, one]), 1);
});

test('appending past the cap drops the oldest, not the newest', () => {
  const season = { games: Array.from({ length: 200 }, (_, i) => ({ id: 'g' + i, minutes: {} })) };
  addSeasonGames(season, [seasonGame({ id: 'new', periods: 4, periodMinutes: 8 }, {})]);
  assert.equal(season.games.length, 200);
  assert.equal(season.games.at(-1).id, 'new');
  assert.equal(season.games[0].id, 'g1', 'the oldest game left, the new one stayed');
});

/* ---- what loadState does with an old key ---- */

test('a v4 record under the old key loads, migrated, when there is nothing newer', () => {
  const r = withStore({ [V4_KEY]: JSON.stringify(v4()) }, () => loadState(H));
  assert.equal(r.migrated, true);
  assert.equal(r.migratedFrom, 4);
  assert.equal(r.state.version, 7);
  assert.equal(r.state.teams.length, 2);
  assert.deepEqual(r.state.teams[0].players.map(p => p.name), ['Marcus Webb', 'Eli Tran']);
  assert.deepEqual(r.state.teams[0].season, { games: [] });
});

test('the v4 record is read, never written — a downgraded coach still finds it', () => {
  const m = new Map([[V4_KEY, JSON.stringify(v4())]]);
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) },
  });
  try {
    const before = m.get(V4_KEY);
    const r = loadState(H);
    assert.equal(saveState(r.state), null);
    assert.equal(m.get(V4_KEY), before, 'v4 is left exactly as it was');
    assert.ok(m.has(KEY), 'the migrated record is written under the current key');
    assert.equal(JSON.parse(m.get(KEY)).version, 7);
  } finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else delete globalThis.localStorage;
  }
});

test('v5 wins over v4, and v4 over v3, so an upgrade never loads yesterday', () => {
  const v5 = seasonRecord();
  const older = v4();
  older.teams[0].name = 'STALE';
  const r = withStore({ [KEY]: JSON.stringify(v5), [V4_KEY]: JSON.stringify(older),
                        [V3_KEY]: JSON.stringify(good()) }, () => loadState(H));
  assert.equal(r.recovered, false);
  assert.equal(r.migrated, undefined);
  assert.equal(r.state.teams[0].name, 'Hawks');
  assert.equal(r.state.teams[0].season.games.length, 2, 'the season came with it');

  const noV5 = withStore({ [V4_KEY]: JSON.stringify(older), [V3_KEY]: JSON.stringify(good()) },
    () => loadState(H));
  assert.equal(noV5.migratedFrom, 4, 'v4 outranks v3');
});

test('a truncated v5 record falls back to the v5 backup, then to v4', () => {
  // half-written bytes: a quota failure or a tab killed mid-setItem
  const cut = JSON.stringify(seasonRecord()).slice(0, 140);
  const r = withStore({ [KEY]: cut, [BACKUP_KEY]: JSON.stringify(seasonRecord()) },
    () => loadState(H));
  assert.equal(r.recovered, true);
  assert.equal(r.recoveredFrom, 'unreadable');
  assert.equal(r.state.teams[0].season.games.length, 2, 'the season came back too');

  // no backup either, but the v4 record the migration read is still sitting
  // there untouched -- which is the entire reason it is never written
  const toV4 = withStore({ [KEY]: cut, [V4_KEY]: JSON.stringify(v4()) }, () => loadState(H));
  assert.equal(toV4.migratedFrom, 4);
  assert.equal(toV4.state.teams[0].players.length, 2);

  // and the v4 backup is read as well: the first boot after an upgrade is
  // exactly when a half-written v5 record is most likely, and at that moment
  // there are two readable v4 copies on the device
  const toV4Bak = withStore({ [KEY]: cut, [V4_BACKUP_KEY]: JSON.stringify(v4()) }, () => loadState(H));
  assert.equal(toV4Bak.migratedFrom, 4);
  assert.equal(toV4Bak.state.teams[0].players.length, 2);
});

test('a truncated record with nothing behind it is null, not a phantom team', () => {
  const cut = JSON.stringify(seasonRecord()).slice(0, 140);
  assert.equal(withStore({ [KEY]: cut }, () => loadState(H)), null);
});

/* ================================================================== *
 * v5 → v6: a team gains settings
 *
 * The same discipline the season got. `teams[].settings` is how this
 * team wants its plans made; an ABSENT block means today's defaults, so
 * a v5 record -- and a v5 backup file a coach saved last week -- loads
 * with the app behaving exactly as it did. There is still no version
 * branch in storage.js: the shape is the migration.
 * ================================================================== */

// a genuine v5 shape: `teams[].season`, and no `settings` anywhere
const v5record = () => {
  const r = JSON.parse(JSON.stringify(seasonRecord()));
  r.version = 5;
  for (const t of r.teams) delete t.settings;
  return r;
};

test('a v5 record has no settings block at all, or this file is testing nothing', () => {
  for (const t of v5record().teams) {
    assert.equal('settings' in t, false, 'the v5 fixture must not carry v6\'s addition');
  }
});

test('a v5 record migrates forward with default settings and nothing else lost', () => {
  const s = sanitize(v5record(), H);

  assert.equal(s.version, 7);
  assert.equal(s.teams.length, 2, 'both teams survive');
  for (const t of s.teams) {
    assert.deepEqual(t.settings, { ...DEFAULT_SETTINGS },
      'a v5 team has no settings, and an absent block must load as the defaults');
  }
  assert.equal(s.teams[0].settings.maxSubs, 3,
    'the default is the number engine.js has always used, so nothing changes for anyone');

  // field by field, the way the v4 → v5 test does it: "it still parses" is
  // not the bar for a migration a coach's only roster goes through
  const t = s.teams[0];
  assert.deepEqual(t.players.map(p => p.id), ['a', 'b'], 'player ids are untouched');
  assert.deepEqual(t.players.map(p => p.name), ['Marcus Webb', 'Eli Tran']);
  assert.deepEqual(t.players.map(p => p.tier), [5, 2], 'levels survive');
  assert.deepEqual(t.players.map(p => p.hue), [3, 7], 'colors survive');
  assert.equal(t.days[0].name, 'Sat');
  assert.equal(t.days[0].games[0].label, 'Northgate');
  assert.deepEqual(t.days[0].games[0].out, ['b'], 'availability survives');
  assert.equal(t.days[0].games[0].live.at, 2);
  assert.equal(t.days[0].games[0].constraints.maxMinutes.a, 12, 'constraints survive');
  assert.deepEqual(t.days[0].games[0].constraints.pairs, [['a', 'b']]);
  assert.equal(t.season.games.length, 2, 'the season survives, which is the whole of v5');
  assert.deepEqual(t.season.games[0].minutes, { a: 18.5, b: 13.5 },
    'the minutes a coach would quote to a parent are untouched');
  assert.equal(s.teams[1].players[0].name, 'Nia Brooks');
  assert.equal(s.activeTeam, 1);
  assert.equal(s.tourSeen, true);
  assert.equal(s.view, 'team',
    'the view key was renamed in A40 slice 2 and an old record carries the old '
    + 'string; `sanitize` translates it, which is what stops a backup file '
    + 'written last season landing on the wrong page');
  assert.equal(s.ui.theme, 'dark');
  assert.equal(s.ui.prints, 4);
});

test('the v5 → v6 migration is shape-driven, so it is idempotent', () => {
  const once = sanitize(v5record(), H);
  assert.deepEqual(sanitize(once, H), once);
});

test('a v6 record round-trips unchanged, settings included', () => {
  const s = sanitize(v5record(), H);
  s.teams[0].settings.maxSubs = 5;
  s.teams[1].settings.maxSubs = 1;
  assert.deepEqual(sanitize(s, H), s, 'a v6 record must survive a load byte for byte');
  // and through a write and a read of the actual stored bytes, which is what
  // a reload really is
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify(s)), H), s);
});

test('a junk or out-of-range maxSubs lands on something a coach can use', () => {
  const at = raw => sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: raw }] }, H).teams[0].settings.maxSubs;
  assert.equal(at({ maxSubs: 9 }), 5, 'five is the whole floor; nothing above it means anything');
  assert.equal(at({ maxSubs: 0 }), 1, 'zero changes is not a rotation');
  assert.equal(at({ maxSubs: -4 }), 1);
  assert.equal(at({ maxSubs: 2.6 }), 3, 'a fraction of a player does not exist');
  for (const junk of [undefined, null, 'three', {}, [], NaN]) {
    assert.equal(at({ maxSubs: junk }), 3, String(junk));
  }
  for (const junk of [undefined, null, 'nope', 42, []]) {
    assert.equal(at(junk), 3, `a settings block of ${String(junk)} is the defaults`);
  }
});

test('a settings block holds only what the app reads, so the file makes no claim it does not keep', () => {
  const s = sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: { maxSubs: 4, tieBreak: 'levels', leagueMin: 12 } }] }, H);
  assert.deepEqual(Object.keys(s.teams[0].settings),
    ['maxSubs', 'tieBreak', 'minMinutes', 'minUnit', 'playsIn', 'maxConsecutive', 'maxBench', 'makeUp', 'periods', 'periodMinutes', 'color', 'overtimeMinutes'],
    'a key nothing honours must not survive into the record a coach can open');
  assert.equal(s.teams[0].settings.maxSubs, 4);
  assert.equal(s.teams[0].settings.tieBreak, 'levels');
  // `leagueMin` above is the junk key now: the honoured one is `minMinutes`,
  // and a record that never mentioned it means off
  assert.equal(s.teams[0].settings.minMinutes, 0);
});

test('#368: the remembered overtime length is a whole number of minutes from 1 to 10, else 2', () => {
  const at = raw => sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: raw }] }, H).teams[0].settings.overtimeMinutes;
  assert.equal(at({ overtimeMinutes: 3 }), 3);
  assert.equal(at({ overtimeMinutes: 1 }), 1);
  assert.equal(at({ overtimeMinutes: 10 }), 10);
  for (const junk of [0, 11, -3, 2.5, '3', '', null, undefined, 'ten', {}, [], NaN]) {
    assert.equal(at({ overtimeMinutes: junk }), 2, String(junk));
  }
  assert.equal(at(undefined), 2, 'a record from before the key existed means 2');
});

test('a junk or out-of-range league minimum is off, not a rule the coach never gave', () => {
  const at = raw => sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: raw }] }, H).teams[0].settings.minMinutes;
  assert.equal(at({ minMinutes: 10 }), 10);
  assert.equal(at({ minMinutes: '12' }), 12, 'a number typed into a field is a string');
  assert.equal(at({ minMinutes: 8.6 }), 9, 'a fraction of a minute is not a league rule');
  assert.equal(at({ minMinutes: -4 }), 0);
  assert.equal(at({ minMinutes: 900 }), 60, 'longer than any youth game is a typo');
  for (const junk of [undefined, null, '', ' ', 'ten', {}, [], NaN]) {
    assert.equal(at({ minMinutes: junk }), 0, String(junk));
  }
  assert.equal(at(undefined), 0, 'a v5 record has no settings block at all');
});

test('a junk or unknown tie-break stance falls back to the default, not to nothing', () => {
  const at = raw => sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: raw }] }, H).teams[0].settings.tieBreak;
  assert.equal(at({ tieBreak: 'levels' }), 'levels');
  assert.equal(at({ tieBreak: 'behind' }), 'behind');
  for (const junk of [undefined, null, '', 'Levels', 'strongest', 3, {}, [], true]) {
    assert.equal(at({ tieBreak: junk }), 'behind',
      `a stance nothing implements must not reach the solver: ${String(junk)}`);
  }
  assert.equal(at(undefined), 'behind', 'no settings block at all is the default stance');
});

test('a team\'s color round-trips, an unknown or malformed one falls back to hardwood, and a record with none loads hardwood', () => {
  const at = raw => sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: raw }] }, H).teams[0].settings.color;
  for (const c of COLORS) {
    assert.equal(at({ color: c }), c);
  }
  for (const junk of ['teal', 'Royal', null, 42, {}, [], undefined, '']) {
    assert.equal(at({ color: junk }), 'hardwood', `an unreadable color must not reach the paint: ${String(junk)}`);
  }
  assert.equal(at(undefined), 'hardwood', 'no settings block at all is the default color');
  assert.equal(DEFAULT_SETTINGS.color, 'hardwood');
});

test('the picker lists Hardwood first and Graphite second, then the other seven', () => {
  assert.deepEqual(COLORS,
    ['hardwood', 'graphite', 'royal', 'navy', 'maroon', 'red', 'forest', 'gold', 'purple']);
});

/* #205 decision B: a device that saved a welcome record before this change
   has a placeholder team with color: 'graphite' saved on it -- nobody chose
   that color, because Settings cannot be reached while onboarded is false.
   Once the record IS onboarded, a saved color is a real choice and must
   survive, same as decision 1. */
test('a not-onboarded record\'s team color loads as the default, an onboarded one keeps its saved color', () => {
  const emptyTeam = { ...emptiedByDelete().teams[0], settings: { color: 'graphite' } };
  const notOnboarded = { version: 7, onboarded: false, teams: [emptyTeam] };
  const s1 = sanitize(notOnboarded, H);
  assert.equal(s1.teams[0].settings.color, 'hardwood');

  const onboarded = { version: 7, onboarded: true, teams: [emptyTeam] };
  const s2 = sanitize(onboarded, H);
  assert.equal(s2.teams[0].settings.color, 'graphite');

  // sanitize is idempotent: running it again on its own output must not
  // change the answer either way.
  assert.equal(sanitize(s1, H).teams[0].settings.color, 'hardwood');
  assert.equal(sanitize(s2, H).teams[0].settings.color, 'graphite');
});

test('two teams\' colors are their own — there is no cascade', () => {
  const raw = { version: 6, onboarded: true, teams: [
    { ...good(), settings: { color: 'royal' } },
    { ...good(), settings: { color: 'forest' } },
  ] };
  const s = sanitize(raw, H);
  assert.equal(s.teams[0].settings.color, 'royal');
  assert.equal(s.teams[1].settings.color, 'forest');
});

/* #61 renamed the settings key that names a team's color. A record saved
   before the rename holds only the pre-#61 key, and sanitizeSettings must
   still find its color — a valid `color` wins, else a valid value under the
   pre-#61 key, else graphite. */
test('a saved choice survives the old-key rename', () => {
  assert.equal(sanitizeSettings({ colour: 'navy' }).color, 'navy'); // legacy-spelling
  assert.ok(!('colour' in sanitizeSettings({ colour: 'navy' })), 'the old key must not survive'); // legacy-spelling
});

test('a valid color wins over a valid pre-#61 value', () => {
  assert.equal(sanitizeSettings({ color: 'royal', colour: 'navy' }).color, 'royal'); // legacy-spelling
});

test('an invalid color falls back to a valid pre-#61 value before hardwood', () => {
  assert.equal(sanitizeSettings({ color: 'bogus', colour: 'navy' }).color, 'navy'); // legacy-spelling
});

test('an invalid pre-#61 value falls back to hardwood', () => {
  assert.equal(sanitizeSettings({ colour: 'bogus' }).color, 'hardwood'); // legacy-spelling
  assert.equal(sanitizeSettings({}).color, 'hardwood');
});

test('loadState reads a v6 record whose active team has only the pre-#61 key, and saveState writes it back under color', () => {
  const raw = { version: 6, onboarded: true,
    teams: [{ ...good(), settings: { colour: 'navy' } }] }; // legacy-spelling
  const r = withStore({ [KEY]: JSON.stringify(raw) }, m => {
    const loaded = loadState(H);
    assert.equal(loaded.state.teams[0].settings.color, 'navy');
    assert.equal(saveState(loaded.state), null);
    return m;
  });
  const saved = JSON.parse(r.get(KEY));
  assert.equal(saved.teams[0].settings.color, 'navy');
  assert.ok(!('colour' in saved.teams[0].settings), 'the saved record must not carry the old key'); // legacy-spelling
});

test('a record written before the stance existed loads with the old behavior', () => {
  // the whole no-version-branch bargain: absent means default, so a v6 record
  // from before this key keeps solving exactly as it did
  const s = sanitize({ version: 6, onboarded: true,
    teams: [{ ...good(), settings: { maxSubs: 2 } }] }, H);
  assert.equal(s.teams[0].settings.maxSubs, 2, 'the key that was there survives');
  assert.equal(s.teams[0].settings.tieBreak, DEFAULT_SETTINGS.tieBreak);
});

test('one team\'s settings are its own — there is no cascade', () => {
  const raw = { version: 6, onboarded: true, teams: [
    { ...good(), settings: { maxSubs: 5 } },
    { ...good(), settings: { maxSubs: 1 } },
  ] };
  const s = sanitize(raw, H);
  assert.equal(s.teams[0].settings.maxSubs, 5);
  assert.equal(s.teams[1].settings.maxSubs, 1, 'a league rule for one squad never lands on the other');
  s.teams[0].settings.maxSubs = 2;
  assert.equal(s.teams[1].settings.maxSubs, 1, 'and the two objects are not shared');
});

/* ---- what loadState does with a v5 key ---- */

test('a v5 record under the old key loads, migrated, when there is no v7 yet', () => {
  const r = withStore({ [V5_KEY]: JSON.stringify(v5record()) }, () => loadState(H));
  assert.equal(r.migrated, true);
  assert.equal(r.migratedFrom, 5);
  assert.equal(r.state.version, 7);
  assert.equal(r.state.teams.length, 2);
  assert.deepEqual(r.state.teams[0].players.map(p => p.name), ['Marcus Webb', 'Eli Tran']);
  assert.equal(r.state.teams[0].season.games.length, 2, 'the season came with it');
  assert.deepEqual(r.state.teams[0].settings, { ...DEFAULT_SETTINGS });
});

test('the v5 record is read, never written — a downgraded coach still finds it', () => {
  const m = new Map([[V5_KEY, JSON.stringify(v5record())]]);
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) },
  });
  try {
    const before = m.get(V5_KEY);
    const r = loadState(H);
    assert.equal(saveState(r.state), null);
    assert.equal(m.get(V5_KEY), before, 'v5 is left exactly as it was');
    assert.ok(m.has(KEY), 'the migrated record is written under v7');
    assert.equal(JSON.parse(m.get(KEY)).version, 7);
  } finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else delete globalThis.localStorage;
  }
});

test('v6 wins over v5, and v5 over v4, so an upgrade never loads yesterday', () => {
  const now = sanitize(v5record(), H);
  now.teams[0].name = 'Hawks';
  now.teams[0].settings.maxSubs = 2;
  const stale = v5record();
  stale.teams[0].name = 'STALE';
  const r = withStore({ [KEY]: JSON.stringify(now), [V5_KEY]: JSON.stringify(stale),
                        [V4_KEY]: JSON.stringify(v4()) }, () => loadState(H));
  assert.equal(r.recovered, false);
  assert.equal(r.migrated, undefined);
  assert.equal(r.state.teams[0].name, 'Hawks');
  assert.equal(r.state.teams[0].settings.maxSubs, 2, 'the coach\'s own number, not a default');

  const noV6 = withStore({ [V5_KEY]: JSON.stringify(stale), [V4_KEY]: JSON.stringify(v4()) },
    () => loadState(H));
  assert.equal(noV6.migratedFrom, 5, 'v5 outranks v4');
});

test('a truncated v6 record falls back to the v6 backup, then to v5, then to the v5 backup', () => {
  // half-written bytes: a quota failure or a tab killed mid-setItem
  const record = sanitize(v5record(), H);
  record.teams[0].settings.maxSubs = 4;
  const cut = JSON.stringify(record).slice(0, 140);

  const toBak = withStore({ [KEY]: cut, [BACKUP_KEY]: JSON.stringify(record) }, () => loadState(H));
  assert.equal(toBak.recovered, true);
  assert.equal(toBak.recoveredFrom, 'unreadable');
  assert.equal(toBak.state.teams[0].settings.maxSubs, 4, 'the settings came back too');
  assert.equal(toBak.state.teams[0].season.games.length, 2);

  // no v6 backup either, but the v5 record the migration read is still sitting
  // there untouched -- which is the entire reason it is never written
  const toV5 = withStore({ [KEY]: cut, [V5_KEY]: JSON.stringify(v5record()) }, () => loadState(H));
  assert.equal(toV5.migratedFrom, 5);
  assert.equal(toV5.state.teams[0].players.length, 2);
  assert.equal(toV5.state.teams[0].season.games.length, 2);

  // and the v5 backup as well: the first boot after an upgrade is exactly when
  // a half-written v6 record is most likely, and at that moment there are two
  // readable v5 copies on the device
  const toV5Bak = withStore({ [KEY]: cut, [V5_BACKUP_KEY]: JSON.stringify(v5record()) },
    () => loadState(H));
  assert.equal(toV5Bak.migratedFrom, 5);
  assert.equal(toV5Bak.state.teams[0].players.length, 2);

  // and with nothing behind it at all, still null rather than a phantom team
  assert.equal(withStore({ [KEY]: cut }, () => loadState(H)), null);
});

/* ================================================================== *
 * how far off their share (B3)
 *
 * The input to season carryover, and the number a coach would have to be
 * able to defend to a parent. "Their share" is attendance-weighted, one
 * game at a time: a game's share is its own mean, and a player is only
 * ever measured against the games they were actually in.
 * ================================================================== */
const sgame = (id, minutes) => ({ id, date: '2026-01-10', day: '', opponent: '',
  periods: 4, periodMinutes: 8, minutes });
const round = v => Math.round(v * 100) / 100;

test('a perfectly even season leaves nobody owed anything', () => {
  const even = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(id => [id, 32]));
  const { deficit } = seasonShare([sgame('s1', even), sgame('s2', even)]);
  assert.deepEqual(deficit, { a: 0, b: 0, c: 0, d: 0, e: 0 });
});

test('the share is the game\'s own mean, so missing a game owes you nothing', () => {
  /* The decision this pins, and the one that would be easiest to get wrong:
     an equal split of the whole season across the roster would hand the kid
     who missed a game a claim on a game\'s worth of floor time, paid for by
     the kids who turned up. Attendance is not a debt. */
  const full = { a: 20, b: 20, c: 20, d: 20 };
  const { deficit, expected, appearances } = seasonShare([
    sgame('s1', full),
    sgame('s2', { a: 30, b: 30, c: 30 }),      // d was not there
  ]);
  assert.equal(deficit.d, 0, 'the absent player is neither owed nor in credit');
  assert.equal(expected.d, 20, 'and is only ever measured against the game they were in');
  assert.equal(appearances.d, 1);
  assert.equal(deficit.a, 0);
});

test('within-game unfairness is what accumulates, and it accumulates', () => {
  // the same kid two minutes light three weeks running
  const light = { a: 14, b: 16, c: 16, d: 18 };
  const { deficit } = seasonShare([sgame('s1', light), sgame('s2', light), sgame('s3', light)]);
  assert.equal(round(deficit.a), 6, 'three games at two minutes down is six minutes owed');
  assert.equal(round(deficit.d), -6, 'and the kid who took them is six up');
  assert.equal(round(deficit.b), 0);
});

test('a player who has left the roster still counts toward the mean they were part of', () => {
  /* Dropping them would inflate everyone else\'s share and invent deficits out
     of a departure. The season is history; it is not rewritten to match
     today\'s list. */
  const withGone = seasonShare([sgame('s1', { a: 10, b: 20, gone: 30 })]);
  assert.equal(round(withGone.expected.a), 20, 'the mean of the three who played');
  assert.equal(round(withGone.deficit.a), 10);
  assert.equal(round(withGone.deficit.gone), -10, 'and the departed id is still measured');
});

test('an empty season and an empty game are both nothing, not a throw', () => {
  assert.deepEqual(seasonShare([]).deficit, {});
  assert.deepEqual(seasonShare(undefined).deficit, {});
  assert.deepEqual(seasonShare([sgame('s1', {}), null, 'nope']).deficit, {});
});

test('a one-game season is a real season, just a small one', () => {
  const { deficit } = seasonShare([sgame('s1', { a: 12, b: 20 })]);
  assert.equal(round(deficit.a), 4);
  assert.equal(round(deficit.b), -4);
});

/* ---- the switch that reads it back ---- */

test('season carryover is off on a record written before it existed', () => {
  const s = sanitize(good(), H);
  assert.equal(s.teams[0].days[0].games[0].useSeasonTargets, false,
    'a coach who has never opened the season must see no change whatsoever');
});

test('season carryover round-trips once a coach turns it on', () => {
  const rec = good();
  rec.day.games[0].useSeasonTargets = true;
  assert.equal(sanitize(rec, H).teams[0].days[0].games[0].useSeasonTargets, true);
  // and it is a boolean whatever was on the record
  rec.day.games[0].useSeasonTargets = 'yes please';
  assert.equal(sanitize(rec, H).teams[0].days[0].games[0].useSeasonTargets, true);
  rec.day.games[0].useSeasonTargets = 0;
  assert.equal(sanitize(rec, H).teams[0].days[0].games[0].useSeasonTargets, false);
});

/* ================================================================== *
 * the view key, and the one place a superseded one is translated
 *
 * A40 renamed the Roster tab to Team in three steps: the label (slice 1),
 * the per-team settings (slice 2A) and finally the stored key (slice 2B).
 * `state.view` is persisted, so the last step is a data question, and the
 * case that decides it is NOT the returning coach on this device -- the
 * user waived those -- but the `.json` BACKUP FILE a coach exported before
 * the rename. `restoreBackup` runs it through this same `sanitize`, so a
 * broken key means landing on Games the one day the file is actually
 * needed, silently. Hence a translation rather than a break.
 *
 * The risk the translation carries is the one this repo keeps re-finding: a
 * SECOND implementation of the same question, in `applyView` or in the
 * markup, drifting away from this one. So there is a structural arm below
 * as well as a behavioral one, and it is written to catch a mapping being
 * ADDED, not only one being renamed.
 * ================================================================== */

const viewRec = (view) => ({ ...good(), view });

test('a record stored on the old `roster` key loads on Team', () => {
  assert.equal(sanitize(viewRec('roster'), H).view, 'team',
    "a backup file written before A40 slice 2 carries `view: 'roster'`, and it "
    + 'must land on the page that used to be called that');
});

test('a record already on `team` survives untouched', () => {
  assert.equal(sanitize(viewRec('team'), H).view, 'team');
  // and translating is idempotent, which is what keeps `sanitize` shape-driven
  // rather than version-driven: running it twice may never move the key again
  assert.equal(sanitize(sanitize(viewRec('roster'), H), H).view, 'team');
});

test('every other view key is untouched, and anything unknown still lands on Today', () => {
  for (const v of ['today', 'games', 'season', 'settings']) {
    assert.equal(sanitize(viewRec(v), H).view, v, `the ${v} view stopped round-tripping`);
  }
  for (const v of ['teams', 'welcome', 'ROSTER', '', null, 42, {}, undefined, 'constructor']) {
    assert.equal(sanitize(viewRec(v), H).view, 'today',
      `${JSON.stringify(v)} is not a view this app has, and a record carrying it `
      + 'must not be able to hide every view at once');
  }
});

test('a missing view opens Today, and Today survives a round trip', () => {
  const noView = good(); delete noView.view;
  assert.equal(sanitize(noView, H).view, 'today', 'a missing view is the same as an unrecognized one');
  assert.equal(sanitize(viewRec('today'), H).view, 'today');
});

test('every destination `setView(...)` names in app/*.js is a view `sanitize` accepts unchanged', () => {
  /* There is no tab bar to read a view list off any more (#23) -- Today, the
     team menu, the back button and the gear are the ways a screen changes --
     so this scans every literal destination `setView` is ever called with,
     the same property the old tab-reading version of this test checked. */
  const files = readdirSync(new URL('../app/', import.meta.url)).filter((f) => f.endsWith('.js'));
  const dests = new Set();
  for (const f of files) {
    const src = readFileSync(new URL(`../app/${f}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/setView\(\s*(?:\w+\s*\?\s*)?'([^']+)'/g)) dests.add(m[1]);
  }
  assert.ok(dests.size >= 3, 'no setView(...) calls with a literal destination were found');
  for (const v of dests) {
    if (v === 'welcome') continue;
    assert.equal(sanitize(viewRec(v), H).view, v,
      `app/*.js calls setView('${v}'), which \`sanitize\` does not accept as-is: a coach who `
      + 'lands there, reloads, and comes back would land somewhere else');
  }
});

test('storage.js is the only place a view key is translated', () => {
  /* Written as a scan of every served module rather than a list, because the
     failure this is for is a SECOND translation being ADDED -- in `applyView`,
     in a new view module, in a file that does not exist yet -- and a hand-kept
     list closes over exactly today's set (A20 slice 1). The first version of
     this guard matched `view === 'roster'` and went GREEN against
     `if (v === 'roster') v = 'team';` dropped into `applyView`, which is the
     precise mutation it exists to catch.

     Comments are stripped first, on purpose: `roster` is still the right NOUN
     for the list of players, `SECTIONS.roster` is still the right repaint key,
     and balance.js explains itself with the word. What may not survive is the
     string LITERAL, which is only ever a key. */
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const files = readdirSync(new URL('../app/', import.meta.url)).filter((f) => f.endsWith('.js'));
  assert.ok(files.length > 20 && files.includes('render.js'), 'the module scan found nothing to scan');
  for (const f of files) {
    const raw = readFileSync(new URL(`../app/${f}`, import.meta.url), 'utf8');
    const src = strip(raw);
    assert.ok(src.length > raw.length * 0.2, `${f}: the comment stripper ate the file`);
    const hits = [...src.matchAll(/['"]roster['"]/g)].length;
    const want = f === 'storage.js' ? 1 : 0;
    assert.equal(hits, want, f === 'storage.js'
      ? 'storage.js must carry the one translation of the superseded view key, and only one'
      : `${f} names the superseded view key '${'roster'}'. The translation lives in ONE place, `
        + '`VIEW_WAS` in storage.js; a second one here is exactly the drift this guard exists to stop');
  }
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/data-view=["']roster|id="view-roster"/.test(html), 'index.html uses the superseded view key');
  /* ONE mirror is allowed and it is the pre-paint script, which runs before any
     module exists and so cannot import `VIEW_WAS`. A41's script is inline for
     that reason and A42 made it read the view. It is pinned to storage.js's map
     member-for-member by test/first-paint.test.js, which is what keeps it a
     mirror rather than a second implementation -- but only ONE copy of it can
     be pinned, so a second literal in this file is the drift again. */
  const inHtml = [...strip(html).matchAll(/'roster'/g)].length;
  assert.equal(inHtml, 1,
    'index.html must carry exactly one `\'roster\'` -- the pre-paint script\'s mirror of '
    + `VIEW_WAS, pinned by test/first-paint.test.js. Found ${inHtml}`);
  assert.ok(/setAttribute\('data-boot'/.test(strip(html).split("'roster'")[1] || ''),
    'the one `\'roster\'` in index.html is no longer inside the pre-paint script');
  const storage = readFileSync(new URL('../app/storage.js', import.meta.url), 'utf8');
  assert.match(storage, /VIEW_WAS = new Map\(\[\['roster', 'team'\]\]\)/,
    'the one translation is gone -- an old backup file now restores onto the wrong page');
});

/* #247: a reload keeps what was played. */
test('a played override survives a reload even when it names a kid who is out, and arrivals are kept', () => {
  const raw = good();
  raw.players.push(
    { id: 'c', name: 'Devon Ellis' }, { id: 'd', name: 'Kade Brenner' },
    { id: 'e', name: 'Aaron Volk' }, { id: 'f', name: 'Jack Morrison' });
  raw.day.games[0].out = ['b'];
  raw.day.games[0].live = { at: 3, arrived: { f: 2, ghost: 1, c: 'x' }, overrides: {
    1: ['a', 'b', 'c', 'd', 'e'],       // played, names 'b' who is out now: kept
    4: ['a', 'b', 'c', 'd', 'e'],       // still to come, names 'b': dropped
  } };
  const live = sanitize(raw, H).teams[0].days[0].games[0].live;
  assert.deepEqual(live.overrides, { 1: ['a', 'b', 'c', 'd', 'e'] });
  assert.deepEqual(live.arrived, { f: 2 }, 'only real player ids with a stint index');
});

test('a game with no arrivals gets no arrived block', () => {
  const live = sanitize(good(), H).teams[0].days[0].games[0].live;
  assert.equal('arrived' in live, false);
});

/* #247 amendment 10: `hand` is a list of the stint indices the coach swapped. */
test('a reload keeps the hand list as valid stint indices, and a record without one stays without', () => {
  const raw = good();
  raw.day.games[0].live = { at: 3, overrides: {}, hand: [4, 1, 1, -2, 1.5, 201, 'x', 0] };
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].live.hand, [0, 1, 4]);
  const plain = good();
  plain.day.games[0].live = { at: 3, overrides: {} };
  assert.equal('hand' in sanitize(plain, H).teams[0].days[0].games[0].live, false);
});

test('an arrival past the last stint a game can have is dropped', () => {
  const raw = good();
  raw.day.games[0].live = { at: 3, overrides: {}, arrived: { a: 200, b: 201 } };
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].live.arrived, { a: 200 });
});

/* #367: a game's overtime periods, a list of whole minutes. */
const otOf = v => {
  const raw = good();
  if (v !== undefined) raw.day.games[0].overtime = v;
  return sanitize(raw, H).teams[0].days[0].games[0].overtime.map(o => o.minutes);
};

test('a game saved with overtime reloads with it', () => {
  assert.deepEqual(otOf([2, 8]), [2, 8]);
});

test('a game record with no overtime key loads with []', () => {
  assert.deepEqual(otOf(undefined), []);
});

test('junk overtime is cleaned: non-arrays go, non-whole or out-of-range entries go, four at most', () => {
  for (const junk of ['2', 5, { 0: 2 }, null, true]) assert.deepEqual(otOf(junk), [], String(junk));
  assert.deepEqual(otOf([0, 11, 2.5, -3, '4', null, NaN, 3, 1, 10]), [3, 1, 10]);
  assert.deepEqual(otOf([1, 2, 3, 4, 5, 6]), [1, 2, 3, 4]);
});

/* #369: an overtime entry is { minutes, who, five? }; the old shape was a bare
   number of minutes. */
const entriesOf = v => {
  const raw = good();
  raw.day.games[0].overtime = v;
  return sanitize(raw, H).teams[0].days[0].games[0].overtime;
};

test('a game saved with the old overtime shape loads as Next rotation periods', () => {
  assert.deepEqual(entriesOf([2, 8]), [{ minutes: 2, who: 'next' }, { minutes: 8, who: 'next' }]);
});

test('an overtime entry keeps its choice, and an unknown choice becomes Next rotation', () => {
  assert.deepEqual(entriesOf([
    { minutes: 4, who: 'even' },
    { minutes: 3, who: 'bogus' },
    { minutes: 5 },
    { minutes: 99, who: 'even' },
  ]), [{ minutes: 4, who: 'even' }, { minutes: 3, who: 'next' }, { minutes: 5, who: 'next' }]);
});

test('a stored five keeps only players on the team, at most five', () => {
  const [e] = entriesOf([{ minutes: 4, who: 'keep', five: ['a', 'zz', 'b', 'a'] }]);
  assert.deepEqual(e, { minutes: 4, who: 'keep', five: ['a', 'b'] });
  const raw = good();
  raw.players = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(id => ({ id, name: id.toUpperCase(), number: '', shortName: '' }));
  raw.day.games[0].overtime = [{ minutes: 4, who: 'strongest', five: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }];
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].overtime[0].five, ['a', 'b', 'c', 'd', 'e']);
});

test('a five on a choice that does not use one is dropped', () => {
  assert.deepEqual(entriesOf([{ minutes: 4, who: 'next', five: ['a'] }]), [{ minutes: 4, who: 'next' }]);
});

test('a filed season game keeps only the minutes of its overtime', () => {
  assert.deepEqual(seasonGame({ id: 'x', label: '', periods: 2, periodMinutes: 16,
    overtime: [{ minutes: 2, who: 'keep', five: ['a'] }, { minutes: 8, who: 'even' }] },
  { a: 1 }, { date: '2026-11-08' }).overtime, [2, 8]);
  const raw = seasonRecord();
  raw.teams[0].season.games[0].overtime = [{ minutes: 2, who: 'even' }, 99, 8];
  assert.deepEqual(sanitize(raw, H).teams[0].season.games[0].overtime, [2, 8]);
});

test('a filed season game keeps its overtime, cleaned the same way', () => {
  const raw = seasonRecord();
  raw.teams[0].season.games[0].overtime = [2, 99, 8];
  const games = sanitize(raw, H).teams[0].season.games;
  assert.deepEqual(games[0].overtime, [2, 8]);
  assert.deepEqual(seasonGame({ id: 'x', label: '', periods: 2, periodMinutes: 16, overtime: [2, 8] },
    { a: 1 }, { date: '2026-11-08' }).overtime, [2, 8]);
});

/* #412: a sit for the rest is a list of valid, unique player ids; absent when empty. */
test('a reload keeps sat as valid unique player ids, and a record without any stays without', () => {
  const raw = good();
  raw.day.games[0].live = { at: 3, overrides: {}, sat: ['a', 'ghost', 'a', 7, 'b'] };
  assert.deepEqual(sanitize(raw, H).teams[0].days[0].games[0].live.sat, ['a', 'b']);
  const none = good();
  none.day.games[0].live = { at: 3, overrides: {}, sat: ['ghost'] };
  assert.equal('sat' in sanitize(none, H).teams[0].days[0].games[0].live, false);
  assert.equal('sat' in sanitize(good(), H).teams[0].days[0].games[0].live, false);
});

/* #447: the league minimum is an amount and a unit. A record without a unit is
   minutes, so every saved team loads as it was. */
test('#447: the league minimum has a unit; a saved team without one is minutes, and the amount is clamped per unit', () => {
  const at = raw => sanitizeSettings(raw);
  assert.deepEqual([at({ minMinutes: 16 }).minMinutes, at({ minMinutes: 16 }).minUnit], [16, 'min']);
  assert.equal(at({ minMinutes: 16, minUnit: 'furlongs' }).minUnit, 'min', 'junk falls back to minutes');
  assert.equal(at({ minMinutes: 16, minUnit: 7 }).minUnit, 'min');
  assert.deepEqual([at({ minMinutes: 150, minUnit: 'pct' }).minMinutes, at({ minMinutes: 150, minUnit: 'pct' }).minUnit], [100, 'pct']);
  assert.equal(at({ minMinutes: 12, minUnit: 'periods' }).minMinutes, 8);
  assert.equal(at({ minMinutes: 99, minUnit: 'min' }).minMinutes, 60);
  assert.equal(at({}).minUnit, 'min');
});

/* #450 / #451: the league minimum can be counted in full periods, and a team
   can ask everyone to play in each half or period. Saved teams have neither. */
test('#450 #451: full periods is a unit (0-8); Everyone plays in is off unless it is halves or periods', () => {
  const at = raw => sanitizeSettings(raw);
  assert.equal(at({ minMinutes: 2, minUnit: 'periods' }).minUnit, 'periods');
  assert.equal(at({ minMinutes: 2, minUnit: 'full' }).minUnit, 'full');
  assert.equal(at({ minMinutes: 12, minUnit: 'full' }).minMinutes, 8);
  assert.equal(at({}).playsIn, 'off');
  assert.equal(at({ playsIn: 'halves' }).playsIn, 'halves');
  assert.equal(at({ playsIn: 'periods' }).playsIn, 'periods');
  for (const junk of ['quarters', 7, null, true, 'Halves']) assert.equal(at({ playsIn: junk }).playsIn, 'off');
});

/* #449: `basis` is the lineups a rule edit starts from. */
const withBasis = (basis) => {
  const raw = good();
  raw.players.push(
    { id: 'c', name: 'Devon Ellis' }, { id: 'd', name: 'Kade Brenner' },
    { id: 'e', name: 'Aaron Volk' }, { id: 'f', name: 'Jack Morrison' });
  raw.day.games[0].out = [];
  raw.day.games[0].basis = basis;
  return sanitize(raw, H).teams[0].days[0].games[0];
};

test('#449 a well-formed basis survives a reload', () => {
  const basis = { key: 'abc123', lineups: [['a', 'b', 'c', 'd', 'e'], ['b', 'c', 'd', 'e', 'f']] };
  assert.deepEqual(withBasis(basis).basis, basis);
});

test('#449 a malformed basis is dropped, and a game with none stays without', () => {
  assert.equal('basis' in withBasis(undefined), false, 'no basis, no field');
  assert.equal('basis' in withBasis({ key: 'k', lineups: [['a', 'b', 'c', 'd', 'ghost']] }), false, 'a ghost id leaves a row short');
  assert.equal('basis' in withBasis({ key: 'k', lineups: [['a', 'b', 'c', 'd']] }), false, 'four to a row');
  assert.equal('basis' in withBasis({ key: 'k', lineups: [] }), false, 'no rows');
  assert.equal('basis' in withBasis({ key: 5, lineups: [['a', 'b', 'c', 'd', 'e']] }), false, 'key is not a string');
  assert.equal('basis' in withBasis('lineups'), false, 'not an object');
});

/* #632: games waiting for "Did you play this game?" are saved with the team,
   gated like everything else on it. */
const waitingEntry = (over = {}) => ({
  game: { ...newGame(), id: 'gk', label: 'Kingsway' }, date: '2026-09-26', dayName: 'Sat', label: 'Kingsway',
  minutes: { a: 16, b: 12.5 }, ...over,
});
const withWaiting = (unplayed, extra = {}) => sanitize({ ...good(), ...extra, unplayed }, H).teams[0];

test('a waiting game survives a save and load, with its minutes and its day', () => {
  const t = withWaiting([waitingEntry()]);
  assert.equal(t.unplayed.length, 1);
  assert.equal(t.unplayed[0].game.id, 'gk');
  assert.equal(t.unplayed[0].date, '2026-09-26');
  assert.equal(t.unplayed[0].dayName, 'Sat');
  assert.equal(t.unplayed[0].label, 'Kingsway');
  assert.deepEqual(t.unplayed[0].minutes, { a: 16, b: 12.5 });
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify({ teams: [t], onboarded: true })), H).teams[0].unplayed, t.unplayed);
});

test('a team with no waiting list loads with an empty one', () => {
  assert.deepEqual(sanitize(good(), H).teams[0].unplayed, []);
});

test('a waiting entry that is not a game, has no game id, or has no real date is dropped', () => {
  const t = withWaiting([
    waitingEntry(), null, 'x', waitingEntry({ game: null }), waitingEntry({ game: { label: 'no id' } }),
    waitingEntry({ date: '' }), waitingEntry({ date: '2026-13-45' }), waitingEntry({ date: 'Sat' }),
  ]);
  assert.deepEqual(t.unplayed.map(u => u.game.id), ['gk']);
});

test('a waiting game is held once, however many entries name it', () => {
  assert.equal(withWaiting([waitingEntry(), waitingEntry({ label: 'again' })]).unplayed.length, 1);
});

test("a waiting game's minutes keep only players on the roster, and only real numbers", () => {
  const t = withWaiting([waitingEntry({ minutes: { a: 16, gone: 9, b: '', c: null } })]);
  assert.deepEqual(t.unplayed[0].minutes, { a: 16 });
});

test('the waiting list is capped at 200, the oldest dropped first', () => {
  const many = Array.from({ length: 205 }, (_, i) => waitingEntry({ game: { ...newGame(), id: `w${i}` } }));
  const t = withWaiting(many);
  assert.equal(t.unplayed.length, 200);
  assert.equal(t.unplayed[0].game.id, 'w5');
});

test('the filler id is kept only while that game is in a day', () => {
  assert.equal(withWaiting([], { filler: 'g1' }).filler, 'g1');
  assert.equal(withWaiting([], { filler: 'nope' }).filler, undefined);
  assert.equal(withWaiting([], { filler: 7 }).filler, undefined);
});

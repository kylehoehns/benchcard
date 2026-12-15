/* #644: One of these on takes a group of 2 to 5. The engine seam: a plan from
 * `generatePlan` with a three-player group, and every message that names it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePlan, buildOrder, orderShortNote, buildStints } from '../app/engine.js';

const NAMES = ['Ana', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo'];
const players = NAMES.map((name, i) => ({ id: `p${i}`, name }));
const ALL = players.map(p => p.id);
const QUARTERS = { periods: 4, periodMinutes: 8 };
const EVERY_4 = { mode: 'everyN', value: 4 };
const GROUP = ['p0', 'p1', 'p2'];
const plan = (constraints, over = {}) => generatePlan({
  players, availableIds: ALL, format: QUARTERS, granularity: EVERY_4, seed: 7, constraints, ...over,
});
const errs = p => p.issues.filter(i => i.severity === 'error');
const offStints = (p, group) => p.stints.filter(r => !group.some(id => r.onFloor.includes(id))).length;

test('1: a three-player group always has one on the floor, and no KEEPON_PARTIAL', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const p = plan({ keepOnFloor: [GROUP] }, { seed });
    assert.ok(p.ok, `seed ${seed}`);
    assert.equal(p.stints.length, 8);
    assert.equal(offStints(p, GROUP), 0, `seed ${seed} left all three on the bench`);
    assert.ok(!p.issues.some(i => i.code === 'KEEPON_PARTIAL'));
  }
  // Ana and Ben cannot cover 32 between them, so Cal has to be in the cover
  const capped = plan({ keepOnFloor: [GROUP], maxMinutes: { p0: 12, p1: 12 } });
  assert.ok(capped.ok);
  assert.equal(offStints(capped, GROUP), 0, 'Cal was left out of the cover');
});

test('3: caps that cover 24 of 32 minutes refuse the group, 33 does not', () => {
  const low = plan({ keepOnFloor: [GROUP], maxMinutes: { p0: 8, p1: 8, p2: 8 } });
  assert.equal(low.ok, false);
  const e = errs(low).find(x => x.code === 'KEEPON_UNSATISFIABLE');
  assert.ok(e);
  assert.equal(e.message, "Ana, Ben or Cal has to be on the floor at all times, but their caps only cover 24 of the game's 32 minutes. Raise a cap or drop the rule.");
  assert.deepEqual(e.playerIds, GROUP);
  const high = plan({ keepOnFloor: [GROUP], maxMinutes: { p0: 11, p1: 11, p2: 11 } });
  assert.ok(!errs(high).some(x => x.code === 'KEEPON_UNSATISFIABLE'));
});

test('4: a starting five without any of the group is FORCED_GROUP_KEEPON, naming all three', () => {
  const p = plan({ keepOnFloor: [GROUP], openingFive: ['p3', 'p4', 'p5', 'p6', 'p7'] });
  assert.equal(p.ok, false);
  const e = errs(p).find(x => x.code === 'FORCED_GROUP_KEEPON');
  assert.ok(e);
  assert.equal(e.message, 'The starting five is a full 5 without Ana, Ben or Cal, but you have one of them on the floor at all times. Change one of them.');
});

test('7: Cal away plans as Ana-or-Ben with no dropped warning; Ben and Cal away is KEEPON_DROPPED', () => {
  const noCal = plan({ keepOnFloor: [GROUP] }, { availableIds: ALL.filter(id => id !== 'p2') });
  assert.ok(noCal.ok);
  assert.ok(!noCal.issues.some(i => i.code === 'KEEPON_DROPPED'));
  assert.equal(offStints(noCal, ['p0', 'p1']), 0);
  const noBenCal = plan({ keepOnFloor: [GROUP] }, { availableIds: ALL.filter(id => id !== 'p1' && id !== 'p2') });
  const w = noBenCal.issues.find(i => i.code === 'KEEPON_DROPPED');
  assert.ok(w);
  assert.equal(w.message, 'The One of these on rule for Ana, Ben and Cal is ignored: fewer than two of them are available.');
  assert.deepEqual(w.playerIds, GROUP);
});

test('KEEPON_PARTIAL for a group says all of them are off, with names joined "and"', () => {
  // five change at every break, so the first five (Ana, Ben, Cal among them) sit together every other stint
  const p = plan({ keepOnFloor: [GROUP] }, { strategy: 'order', order: ALL, maxSubs: 5 });
  const w = p.issues.find(i => i.code === 'KEEPON_PARTIAL');
  assert.ok(w, 'the order sits all three at once');
  assert.equal(w.message, 'Ana, Ben and Cal are all off the floor for 4 stints — the order sits all of them then.');
  assert.deepEqual(w.playerIds, GROUP);
});

test('UNIT_KEEPON names the whole group', () => {
  const p = plan({ keepOnFloor: [GROUP], units: [['p3', 'p4', 'p5', 'p6', 'p7'], ['p0', 'p8', 'p9', 'p1', 'p2']] }, { strategy: 'platoon' });
  const u = p.issues.find(i => i.code === 'UNIT_KEEPON');
  assert.ok(u);
  assert.match(u.message, /^Group 1 has none of Ana, Ben or Cal, but you have one of them on the floor at all times\./);
});

test('a rotation order keeps one of a three-player group on, and says so when it cannot', () => {
  const stints = buildStints(QUARTERS, EVERY_4);
  const { order, short } = buildOrder({ ids: ALL, stints, maxSubs: 5, constraints: { keepOnFloor: [GROUP] }, periods: 4 });
  assert.equal(order.length, 10);
  assert.deepEqual(short, []);
  const label = id => NAMES[Number(id.slice(1))];
  const note = orderShortNote([{ kind: 'keepon', ids: GROUP }], label);
  assert.match(note.message, /keep Ana, Ben or Cal on the floor/);
});

test('buildOrder itself asks for a three-id keepon note when the group cannot be covered', () => {
  const ids = ALL;
  const stints = buildStints(QUARTERS, EVERY_4);
  const priority = Object.fromEntries(ids.map((id, i) => [id, i < 3 ? 0 : 1]));
  const constraints = { keepOnFloor: [GROUP], maxMinutes: { p0: 0, p1: 0, p2: 0 } };
  const { short } = buildOrder({ ids, stints, maxSubs: 1, priority, constraints, periods: 4 });
  assert.deepEqual(short.filter(s => s.kind === 'keepon'), [{ kind: 'keepon', ids: GROUP }]);
});

// 20 players, 1-minute stints: the pair's 32 minutes are forced, the three's are not
const bigPlan = group => generatePlan({
  players: Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, name: `N${i}` })),
  availableIds: Array.from({ length: 20 }, (_, i) => `p${i}`),
  format: QUARTERS, granularity: { mode: 'everyN', value: 1 }, seed: 1, constraints: { keepOnFloor: [group] },
});

test('the "split the game" note is for a pair; a group of three whose minutes sum to the game gets none', () => {
  const three = bigPlan(GROUP);
  assert.ok(!three.issues.some(i => i.code === 'SPREAD_RULE'), three.issues.map(i => i.message).join('|'));
  const pair = generatePlan({
    players: Array.from({ length: 14 }, (_, i) => ({ id: `p${i}`, name: `N${i}` })),
    availableIds: Array.from({ length: 14 }, (_, i) => `p${i}`),
    format: QUARTERS, granularity: { mode: 'everyN', value: 1 }, seed: 1, constraints: { keepOnFloor: [['p0', 'p1']] },
  });
  assert.equal(pair.issues.find(i => i.code === 'SPREAD_RULE')?.message,
    'N0 and N1 split the game because One of these on keeps one of them on the floor, so everyone else plays less.');
});

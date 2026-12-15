import { test } from 'node:test';
import assert from 'node:assert/strict';

/* The Plan sheet's pure helpers (#28), the seam docs/specs/28-plan-sheet.md's
 * Proof section names for `state.js`: `ruleItems`, `removeRule` and
 * `ruleComplete`. Exercised on hand-built games, never through a rendered
 * DOM -- that is rules.js's job and the smoke suite's seam.
 *
 * The document/matchMedia stub, `withTeam` and `player` are shared with
 * test/sentence.test.js through test/state-fixture.js -- see that file's own
 * comment for why it lives there and not under test/helpers/.
 */

import { S, bareGame, withTeam, player } from './state-fixture.js';

/* ---------------- ruleComplete ---------------- */

test('ruleComplete: minimum needs a player and a whole number 1-40', () => {
  assert.equal(S.ruleComplete('minimum', { id: 'p0', minutes: 0 }), false);
  assert.equal(S.ruleComplete('minimum', { id: 'p0', minutes: 41 }), false);
  assert.equal(S.ruleComplete('minimum', { id: 'p0', minutes: 12.5 }), false);
  assert.equal(S.ruleComplete('minimum', { id: 'p0', minutes: 1 }), true);
  assert.equal(S.ruleComplete('minimum', { id: 'p0', minutes: 40 }), true);
  assert.equal(S.ruleComplete('minimum', { minutes: 12 }), false, 'no player chosen');
  assert.equal(S.ruleComplete('minimum', {}), false, 'empty draft');
});

test('ruleComplete: cap needs a player and a whole number 0-40', () => {
  assert.equal(S.ruleComplete('cap', { id: 'p0', minutes: 0 }), true);
  assert.equal(S.ruleComplete('cap', { id: 'p0', minutes: 40 }), true);
  assert.equal(S.ruleComplete('cap', { id: 'p0', minutes: 41 }), false);
  assert.equal(S.ruleComplete('cap', { id: 'p0', minutes: 12.5 }), false);
  assert.equal(S.ruleComplete('cap', {}), false, 'empty draft');
});

test('ruleComplete: together and apart need two different players', () => {
  for (const kind of ['together', 'apart']) {
    assert.equal(S.ruleComplete(kind, { a: 'p0', b: 'p0' }), false, `${kind}: same player twice`);
    assert.equal(S.ruleComplete(kind, { a: 'p0' }), false, `${kind}: only one player`);
    assert.equal(S.ruleComplete(kind, {}), false, `${kind}: empty draft`);
    assert.equal(S.ruleComplete(kind, { a: 'p0', b: 'p1' }), true, `${kind}: two different players`);
  }
});

test('ruleComplete: One of these on needs 2 to 5 different players', () => {
  assert.equal(S.ruleComplete('keepon', {}), false, 'empty draft');
  assert.equal(S.ruleComplete('keepon', { ids: ['p0'] }), false, 'one');
  assert.equal(S.ruleComplete('keepon', { ids: ['p0', 'p0'] }), false, 'same player twice');
  assert.equal(S.ruleComplete('keepon', { ids: ['p0', 'p1'] }), true, 'two');
  assert.equal(S.ruleComplete('keepon', { ids: ['p0', 'p1', 'p2', 'p3', 'p4'] }), true, 'five');
  assert.equal(S.ruleComplete('keepon', { ids: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'] }), false, 'six');
});

test('ruleComplete: starting five and Starts the last period need 1-5 players', () => {
  for (const kind of ['starts', 'lastq']) {
    assert.equal(S.ruleComplete(kind, { ids: [] }), false, `${kind}: none chosen`);
    assert.equal(S.ruleComplete(kind, {}), false, `${kind}: empty draft`);
    assert.equal(S.ruleComplete(kind, { ids: ['p0'] }), true, `${kind}: one`);
    assert.equal(S.ruleComplete(kind, { ids: ['p0', 'p1', 'p2', 'p3', 'p4'] }), true, `${kind}: five`);
    assert.equal(S.ruleComplete(kind, { ids: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'] }), false, `${kind}: six is too many`);
  }
});

test('ruleComplete: Plays at most N in a row needs a choice of 1-4', () => {
  assert.equal(S.ruleComplete('rest', { n: 0 }), false);
  assert.equal(S.ruleComplete('rest', {}), false);
  assert.equal(S.ruleComplete('rest', { n: 1 }), true);
  assert.equal(S.ruleComplete('rest', { n: 4 }), true);
  assert.equal(S.ruleComplete('rest', { n: 5 }), false);
});

test('ruleComplete: no kind chosen is never complete', () => {
  assert.equal(S.ruleComplete(null, {}), false);
  assert.equal(S.ruleComplete(undefined, { id: 'p0', minutes: 10 }), false);
});

/* ---------------- ruleItems ---------------- */

test('ruleItems: decision 5 sentences, in order, for a game with one of each rule', () => {
  const g = bareGame({
    constraints: {
      ...S.emptyConstraints(),
      minMinutes: { p0: 16 },
      maxMinutes: { p1: 20 },
      pairs: [['p2', 'p3']],
      avoids: [['p4', 'p5']],
      keepOnFloor: [['p6', 'p7']],
      openingFive: ['p0'],
      lastPeriodFive: ['p0', 'p1', 'p2'],
      maxConsecutive: 1,
    },
  });
  const players = [
    player('p0', 'Marcus Williams'), player('p1', 'Devon Ellis'), player('p2', 'Hana Kim'),
    player('p3', 'Eli Tran'), player('p4', 'A Four'), player('p5', 'A Five'),
    player('p6', 'A Six'), player('p7', 'A Seven'),
  ];
  const items = withTeam(players, [g], { minMinutes: 10 }, () => S.ruleItems(g));
  const texts = items.map(i => i.text);
  assert.deepEqual(texts, [
    'Everyone plays at least 10 min',
    'Marcus plays at least 16 min',
    'Devon plays at most 20 min',
    'Hana and Eli together',
    'A Four and A Five apart',
    'A Six or A Seven is always on the floor',
    'Marcus starts the game',
    'Marcus, Devon and Hana start the last period',
    'Each player plays at most 1 stint in a row (4 min)',
  ]);
});

test('ruleItems: the league minimum is not removable, every other rule is', () => {
  const g = bareGame({ constraints: { ...S.emptyConstraints(), minMinutes: { p0: 16 } } });
  const items = withTeam([player('p0', 'Marcus Williams')], [g], { minMinutes: 10 },
    () => S.ruleItems(g));
  assert.equal(items[0].removable, false, 'the league minimum');
  assert.equal(items[1].removable, true, 'a per-player minimum');
});

test('ruleItems: skips a minimum for a player who is not available', () => {
  const g = bareGame({ out: ['p1'], constraints: { ...S.emptyConstraints(), minMinutes: { p0: 16, p1: 12 } } });
  const players = [player('p0', 'Marcus Williams'), player('p1', 'Devon Ellis')];
  const items = withTeam(players, [g], {}, () => S.ruleItems(g));
  assert.deepEqual(items.map(i => i.text), ['Marcus plays at least 16 min']);
});

test('ruleItems: Plays at most above one reads the plural', () => {
  const g = bareGame({ constraints: { ...S.emptyConstraints(), maxConsecutive: 3 } });
  const items = withTeam([player('p0')], [g], {}, () => S.ruleItems(g));
  assert.deepEqual(items.map(i => i.text), ['Each player plays at most 3 stints in a row (12 min)']);
});

test('ruleItems: length always equals ruleCount(g)', () => {
  const g = bareGame({
    constraints: {
      ...S.emptyConstraints(),
      minMinutes: { p0: 16 }, maxMinutes: { p1: 20 },
      pairs: [['p2', 'p3']], avoids: [['p4', 'p5']], keepOnFloor: [['p6', 'p7']],
      openingFive: ['p0'], lastPeriodFive: ['p0'], maxConsecutive: 2,
    },
  });
  const players = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(id => player(id));
  withTeam(players, [g], { minMinutes: 8 }, () => {
    assert.equal(S.ruleItems(g).length, S.ruleCount(g));
  });
});

test('ruleItems: Sits at most reads as a sentence with its minutes, singular at one', () => {
  for (const [n, text] of [[1, 'Each player sits at most 1 stint in a row (4 min)'], [2, 'Each player sits at most 2 stints in a row (8 min)']]) {
    const g = bareGame({ constraints: { ...S.emptyConstraints(), maxBench: n } });
    const items = withTeam([player('p0')], [g], {}, () => S.ruleItems(g));
    assert.deepEqual(items.map(i => [i.kind, i.text, i.removable]), [['bench', text, true]]);
    assert.equal(S.ruleCount(g), 1);
  }
});

test('ruleItems: on unequal stints the minutes read "up to" the most any run holds', () => {
  /* one period of 14, a break every 5: stints of 5, 5 and 4 */
  const g = bareGame({ periods: 1, periodMinutes: 14, granValue: 5,
    constraints: { ...S.emptyConstraints(), maxBench: 2, maxConsecutive: 2 } });
  const texts = withTeam([player('p0')], [g], {}, () => S.ruleItems(g).map(i => i.text));
  assert.deepEqual(texts, [
    'Each player plays at most 2 stints in a row (up to 10 min)',
    'Each player sits at most 2 stints in a row (up to 10 min)',
  ]);
});

test('Sits at most: removeRule clears it, replaceRule sets it, ruleComplete wants 1-4', () => {
  const c = { ...S.emptyConstraints(), maxBench: 3, maxConsecutive: 2 };
  assert.deepEqual(S.replaceRule(c, { kind: 'bench' }, { n: 1 }), { kind: 'bench' });
  assert.equal(c.maxBench, 1);
  assert.equal(c.maxConsecutive, 2);
  S.removeRule(c, { kind: 'bench' });
  assert.equal(c.maxBench, 0);
  assert.equal(c.maxConsecutive, 2);
  assert.equal(S.ruleComplete('bench', { n: 0 }), false);
  assert.equal(S.ruleComplete('bench', { n: 1 }), true);
  assert.equal(S.ruleComplete('bench', { n: 4 }), true);
  assert.equal(S.ruleComplete('bench', { n: 5 }), false);
});

test('ruleItems: no rules at all is an empty list', () => {
  const g = bareGame({});
  const items = withTeam([player('p0')], [g], {}, () => S.ruleItems(g));
  assert.deepEqual(items, []);
});

/* ---------------- removeRule ---------------- */

test('removeRule: deletes exactly the named minimum', () => {
  const c = { ...S.emptyConstraints(), minMinutes: { p0: 16, p1: 12 } };
  S.removeRule(c, { kind: 'minimum', id: 'p0' });
  assert.deepEqual(c.minMinutes, { p1: 12 });
});

test('removeRule: deletes exactly the named pair, out of several', () => {
  const c = { ...S.emptyConstraints(), pairs: [['p0', 'p1'], ['p2', 'p3']] };
  S.removeRule(c, { kind: 'together', pair: ['p2', 'p3'] });
  assert.deepEqual(c.pairs, [['p0', 'p1']]);
});

test('removeRule: clears the starting five', () => {
  const c = { ...S.emptyConstraints(), openingFive: ['p0', 'p1'] };
  S.removeRule(c, { kind: 'starts' });
  assert.deepEqual(c.openingFive, []);
});

test('removeRule: clears the Starts the last period rule and leaves the other rules', () => {
  const c = { ...S.emptyConstraints(), openingFive: ['p0', 'p1'], lastPeriodFive: ['p2', 'p3'],
    maxConsecutive: 3, pairs: [['p0', 'p1']] };
  S.removeRule(c, { kind: 'lastq' });
  assert.deepEqual(c.lastPeriodFive, []);
  assert.deepEqual(c.openingFive, ['p0', 'p1']);
  assert.equal(c.maxConsecutive, 3);
  assert.deepEqual(c.pairs, [['p0', 'p1']]);
});

test('removeRule: clears Plays at most N in a row', () => {
  const c = { ...S.emptyConstraints(), maxConsecutive: 3 };
  S.removeRule(c, { kind: 'rest' });
  assert.equal(c.maxConsecutive, 0);
});

/* ---------------- One of these on groups (#644) ---------------- */

test('removeRule takes out a One of these on group whatever order its ids come in', () => {
  const c = { keepOnFloor: [['p0', 'p1', 'p2'], ['p3', 'p4']] };
  S.removeRule(c, { kind: 'keepon', ids: ['p2', 'p0', 'p1'] });
  assert.deepEqual(c.keepOnFloor, [['p3', 'p4']]);
});

test('replaceRule refuses to turn a group into one equal, as a set, to another saved group', () => {
  const c = { keepOnFloor: [['p0', 'p1', 'p2'], ['p3', 'p4', 'p5']] };
  const done = S.replaceRule(c, { kind: 'keepon', ids: ['p0', 'p1', 'p2'] }, { ids: ['p5', 'p3', 'p4'] });
  assert.equal(done, false);
  assert.deepEqual(c.keepOnFloor, [['p0', 'p1', 'p2'], ['p3', 'p4', 'p5']]);
  const ok = S.replaceRule(c, { kind: 'keepon', ids: ['p0', 'p1', 'p2'] }, { ids: ['p0', 'p1', 'p6'] });
  assert.deepEqual(ok, { kind: 'keepon', ids: ['p0', 'p1', 'p6'] });
});

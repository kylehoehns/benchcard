/* #644: One of these on takes 2 to 5 players. Driven through test/coach.js:
 * add the rule through Add a rule, read the rule list, remove a player, edit
 * the rule, reopen. Each test asserts only what a coach sees or what is kept.
 * Skipped where there is no Chrome. */

import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Coach, hasChrome } from './coach.js';

const skip = !(await hasChrome()) && 'no Chrome on this machine';

const NAMES = ['Ana', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo'];
const ID = Object.fromEntries(NAMES.map((n, i) => [n, `p${i}`]));

describe('a coach keeps one of several ball handlers on the floor', { skip }, () => {
  let coach;
  before(async () => { coach = await Coach.open(); });
  after(async () => { await coach?.close(); });
  afterEach(() => { assert.deepEqual(coach.errors, [], 'the page logged an error'); });

  const openRules = async () => coach.tap((await coach.controls()).find(n => /^Rules, /.test(n)));
  const openPlan = async () => {
    await coach.tap('Hawks, 9:00 AM, planned');
    await openRules();
  };
  const onGame = (edits = {}) => coach.onGameDayWith(edits, undefined, { names: NAMES, alone: true });
  const addGroup = async (...who) => {
    await coach.tap('Add a rule');
    await coach.tap('One of these on');
    for (const n of who) await coach.tap(n);
    await coach.tap('Add rule');
  };
  const keepOn = async () => (await coach.savedDays())[0].games[0].constraints.keepOnFloor;
  const rule = (...ks) => ({ keepOnFloor: ks.map(k => k.map(n => ID[n])) });
  const withRules = (...ks) => ({ constraints: {
    pairs: [], avoids: [], minMinutes: {}, maxMinutes: {}, openingFive: [], lastPeriodFive: [], maxConsecutive: 0, maxBench: 0,
    targetSlots: {}, lockedTargets: [], closing: { stints: 2, players: [] }, units: [], ...rule(...ks) } });

  test('8: the picker says Pick 2 to 5, Add rule waits for two, the sixth tile is blocked, and the group is saved', async () => {
    await onGame();
    await openPlan();
    await coach.tap('Add a rule');
    await coach.tap('One of these on');
    assert.equal(await coach.text('#planKindBody .pickhd'), 'Pick 2 to 5 0 of 5');
    assert.equal(await coach.kindLine(), 'At least one of these players is always on the floor, like your ball handlers.');
    assert.equal(await coach.isDisabled('Add rule'), true, 'nobody picked');
    await coach.tap('Ana');
    assert.equal(await coach.isDisabled('Add rule'), true, 'one picked');
    await coach.tap('Ben');
    assert.equal(await coach.isDisabled('Add rule'), false, 'two picked');
    for (const n of ['Cal', 'Dee', 'Eli']) await coach.tap(n);
    assert.equal(await coach.isDisabled('Add rule'), false, 'five picked');
    assert.equal(await coach.isDisabled('Fay'), true, 'the sixth tile is blocked');
    await coach.tap('Eli');
    await coach.tap('Dee');
    await coach.tap('Add rule');
    assert.deepEqual(await keepOn(), [[ID.Ana, ID.Ben, ID.Cal]]);
  });

  test('2: the rule list reads the whole group, and a pair still reads as before', async () => {
    await onGame();
    await openPlan();
    await addGroup('Ana', 'Ben', 'Cal');
    assert.ok(await coach.sees('Ana, Ben or Cal is always on the floor'));
    await addGroup('Dee', 'Eli');
    assert.ok(await coach.sees('Dee or Eli is always on the floor'));
    await coach.tap('Close');
    await coach.comeBackDaysLater(0);
    await openRules();
    assert.ok(await coach.sees('Ana, Ben or Cal is always on the floor'), 'kept after a reopen');
  });

  test('6: removing a player from the team shrinks the group, and drops it at one', async () => {
    await onGame(withRules(['Ana', 'Ben', 'Cal']));
    await coach.tap('Team Smoke Test · 10 players ›');
    await coach.openPlayer('Cal');
    await coach.tap('Remove from team');
    assert.deepEqual(await keepOn(), [[ID.Ana, ID.Ben]]);
    await coach.openPlayer('Ben');
    await coach.tap('Remove from team');
    assert.deepEqual(await keepOn(), []);
  });

  test('9: the same three in another order is the same rule; editing to two saves the pair', async () => {
    await onGame(withRules(['Ana', 'Ben', 'Cal']));
    await openPlan();
    await addGroup('Cal', 'Ana', 'Ben');
    assert.deepEqual(await keepOn(), [[ID.Ana, ID.Ben, ID.Cal]], 'no second entry');
    await coach.tap('Ana, Ben or Cal is always on the floor');
    await coach.tap('Cal');
    assert.deepEqual(await keepOn(), [[ID.Ana, ID.Ben]]);
    assert.equal(await coach.text('.plan-rule-sentence'), 'Ana or Ben is always on the floor');
  });
});

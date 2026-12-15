/* #645: in the Squads editor, picking a player, adding a group or removing one
   leaves the Plan sheet where it was, and focus on the control just used.
   Driven through test/coach.js. Skipped where there is no Chrome. */

import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Coach, hasChrome } from './coach.js';

const skip = !(await hasChrome()) && 'no Chrome on this machine';

const NAMES = ['Avery', 'Blake', 'Casey', 'Drew', 'Emery', 'Finley', 'Gray', 'Harper', 'Indy', 'Reid'];
const UNITS = [['p0', 'p1', 'p2', 'p3'], ['p4', 'p5', 'p6', 'p7'], ['p8']];

describe('Squads editor keeps the sheet in place', { skip }, () => {
  let coach;
  before(async () => { coach = await Coach.open(); });
  after(async () => { await coach?.close(); });
  afterEach(() => { assert.deepEqual(coach.errors, [], 'the page logged an error'); });

  async function openSquads(view) {
    await coach.onGameDayWith({ strategy: 'platoon', constraints: { units: UNITS } }, undefined, { names: NAMES, alone: true, view });
    await coach.tap('Hawks, 9:00 AM, needs a fix');
    await coach.tap('Plan, fixed fives');
  }
  async function scrolledAway() {
    const at = await coach.sheetScroll();
    assert.ok(at > 0, 'the sheet has to be scrolled for this to prove anything');
    return at;
  }
  const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, `scroll moved from ${b} to ${a}`);

  for (const [label, view] of [['390 wide', undefined], ['320 wide at 32px text', { width: 320, height: 640, textPx: 32 }]]) {
    test(`tapping a free player in Group 3 keeps the place and the focus, ${label}`, async () => {
      await openSquads(view);
      await coach.showPicked(2, 'Reid');
      const before = await scrolledAway();
      await coach.tapPicked(2, 'Reid');
      assert.deepEqual((await coach.picked())[2], ['Indy', 'Reid']);
      near(await coach.sheetScroll(), before);
      assert.equal(await coach.focused(), 'Reid');
      await coach.tapPicked(2, 'Reid');
      assert.deepEqual((await coach.picked())[2], ['Indy']);
      near(await coach.sheetScroll(), before);
      assert.equal(await coach.focused(), 'Reid');
    });

    test(`Add group keeps the place and the focus, ${label}`, async () => {
      await openSquads(view);
      await coach.show('Add group');
      const before = await scrolledAway();
      await coach.tap('Add group');
      // the new group is drawn above the button: the sheet never jumps back up,
      // and the button stays where the coach can see it
      assert.ok(await coach.sheetScroll() >= before - 1, 'the sheet jumped up');
      assert.equal(await coach.focused(), 'Add group');
      assert.ok(await coach.inSheetView('Add group'), 'Add group is off screen');
    });

    test(`Remove group keeps the place, ${label}`, async () => {
      await openSquads(view);
      await coach.show('Remove group 2');
      const before = await scrolledAway();
      await coach.tap('Remove group 2');
      // a shorter sheet cannot scroll as far as it did: the place is kept up to that limit
      near(await coach.sheetScroll(), Math.min(before, await coach.sheetScrollMax()));
      const afterRemove = await coach.sheetScroll();
      await coach.tap('Undo');
      near(await coach.sheetScroll(), afterRemove);
    });
  }

  test('two kids with the same name: focus lands on the one tapped', async () => {
    const twins = [...NAMES.slice(0, 8), 'Sam Lee', 'Sam Lee'];
    await coach.onGameDayWith({ strategy: 'platoon', constraints: { units: UNITS } }, undefined, { names: twins, alone: true });
    await coach.tap('Hawks, 9:00 AM, needs a fix');
    await coach.tap('Plan, fixed fives');
    // Group 3 holds one Sam Lee; the other is free. Tap the second tile of that name.
    await coach.tapPicked(2, 'Sam Lee', 1);
    assert.equal(await coach.focusedTile(2), 9);
  });
});

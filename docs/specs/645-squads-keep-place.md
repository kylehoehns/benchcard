# #645: the Squads editor keeps the Plan sheet in place

Started in the small-fix lane; the review fixes took it past 20 lines of `app/`,
so it switched to the full lane and this spec was written then.

## Issue

#645: tapping a player tile in the Squads (fixed fives) editor jumps the Plan
sheet back to the top; the sheet should stay where it is.

## Goal

A coach picking players for Group 3, adding a group or removing one keeps their
place in the sheet, and focus stays on the control they used.

## What would settle it

Squads strategy, roster of 10, three groups (`[p0-p3]`, `[p4-p7]`, `[p8]`), in
the Plan sheet, at 390x844 and at 320 wide with 32px text:

1. With Group 3 in view, tap a free tile in Group 3: `#sheetPlanBody.scrollTop`
   unchanged within 1px, the tile is selected, focus is on that tile.
2. Tap it again: same, deselected.
3. Tap Add group: the sheet does not jump up (scroll never less than before,
   within 1px), focus is on Add group, and Add group is inside the sheet's
   visible box (the new group is drawn above it, so the sheet may scroll down
   just enough to show it).
4. Remove group 2: scroll kept, up to how far the shorter sheet can scroll.
   Undo: scroll stays where it was just before the Undo tap.
5. Two kids with the same name: focus lands on the tile that was tapped.

## Survey: a claim the tree did not support

In headless Chrome the sheet did **not** jump on a tile tap (scrollTop 1346
before and after, also with `overflow-anchor: none` and with a touch tap).
Focus was lost every time (it fell to `<body>`). The coach's jump most likely
comes from an engine we cannot run here (iOS Safari; Playwright WebKit is not
installed on this machine). Decision, closest to the issue's intent: pin the
scroll position explicitly and refocus, so the fix does not depend on the
engine. The focus, same-name and Add-group-visible asserts were red before
the code. The tile and Undo scroll asserts were never red in Chrome, because
Chrome never moved the scroll there, so they hold the place on engines that
do but prove nothing here. The forward Remove group assert was shown red by
mutation: without the outer `keepPlace` around `undoable`, the in-sheet Undo
toast clamps the scroll (914 to 842).

## Surfaces

Changes: `app/strategy.js` (`keepPlace`, the three Squads call sites),
`app/pills.js` (`data-id` on each tile), `app/edit.js` (`unitCount` paints at
once), `test/coach.js` (driver verbs), `test/squads-keep-place-scenarios.test.js`,
the What's new entry. Must not change: the pure modules, `state.js`, `live.js`.

## Constraints

- Reuse the refocus pattern already in `mixChoice` (strategy.js) and the Make up
  group (rules.js): `focus({ preventScroll: true })` after the rebuild.
- `removeUnitFlow` must not call `edit()` after `undoable` returns.
- `unitCount` gets `now: true` (like `orderBuild`): its 140ms debounced repaint
  of `#stratbody` dropped the focus Add group had just put back.

## Design

`keepPlace(rebuild, target, reveal)` saves `#sheetPlanBody.scrollTop`, runs the
rebuild, restores the scroll, focuses `target()` with `preventScroll`, and with
`reveal` scrolls it into view the minimal amount. Tiles are found again by
`data-id` inside the same group's picker; Add group by its id. Remove group
wraps the whole `undoable` call (the in-sheet Undo toast makes the sheet taller,
so the restore runs after it is up) and its refresh, which Undo also runs.

## Proof

Coach seam: `test/squads-keep-place-scenarios.test.js`, through `test/coach.js`,
covers items 1-5 at both sizes.

## Out of scope

Focus after Remove group (the Undo toast flow owns it). The Closers and By hand
editors rebuild the same way: filed as #646.

# 644: One of these on takes a group

**Issue** — #644. Widen the One of two on rule so a coach can pick 2 to 5 players and at least one of them is on the floor for every stint.

## Goal

A coach with three ball handlers picks all three in one rule, and the plan never has all three on the bench at once. A coach's saved two-player rules keep working exactly as before.

## What would settle it

Roster of 10, 4 periods of 8 minutes, subs every 4 minutes (8 stints). Rule: One of these on with Ana, Ben and Cal.

1. The plan has at least one of Ana, Ben, Cal on the floor in all 8 stints, and no `KEEPON_PARTIAL` issue.
2. The rule list reads `Ana, Ben or Cal is always on the floor`. A two-player rule still reads `Ana or Ben is always on the floor`.
3. Ana, Ben and Cal each capped at 8 minutes → `KEEPON_UNSATISFIABLE` (they cover 24 of 32 minutes). Capped at 11 each (33) → no such error.
4. A starting five without Ana, Ben or Cal → `FORCED_GROUP_KEEPON`.
5. A saved `keepOnFloor: [["a","b"]]` loads unchanged and plans the same lineups as on `main` (an existing fingerprint/golden test stays green unedited).
6. Removing Cal from the team leaves `Ana or Ben is always on the floor`. Removing Ben too removes the rule.
7. Cal not available for the game: the rule plans as Ana-or-Ben, with no dropped warning. Ben and Cal both unavailable: `KEEPON_DROPPED`.
8. Add a rule → One of these on: the picker says `Pick 2 to 5`, Add rule is disabled with 0 or 1 picked, enabled at 2 to 5; the sixth tile is blocked. Saving Ana, Ben, Cal stores `keepOnFloor: [["<ana>","<ben>","<cal>"]]`.
9. Adding the same three in another order is not a duplicate entry. Editing the rule to Ana, Ben (drop Cal) saves `[ana, ben]`.

## Surfaces

Changes: `app/engine.js`, `app/state.js`, `app/rules.js`, `app/storage.js`, `app/team-ops.js`, `app/gamemode.js` (issue labels), `app/index.html` / `app/about.html` / `app/advanced.html` help copy, `scripts/feature-keys.mjs`, `scripts/smoke/plan-sheet.mjs` and `scripts/smoke/together-states.mjs` (label), `scripts/whats-new.json` + generated `app/whats-new.html` + `app/sitemap.xml` lastmod, tests.

Must not change: the stored key name `keepOnFloor`, the kind id `keepon`, `pairs`/`avoids` (Together and Apart stay exactly two players), the pocket card layout.

## Constraints

- Storage: `keepOnFloor` stays a list of id arrays; a group is 2 to 5 distinct valid ids. No migration — a length-2 array is a valid group.
- Engine is a pure module (`AGENTS.md` § Rules). Same rule strength as today: hard, 1000 per off-minute in plan cost; same codes (`KEEPON_UNSATISFIABLE`, `FORCED_GROUP_KEEPON`, `UNIT_KEEPON`, `KEEPON_PARTIAL`, `KEEPON_DROPPED`). Do not add new issue codes.
- **Reuse, do not re-derive:** one helper "is any of this group on in this lineup" used by every engine reader; `joinNames`/`andList` style for names, with **or** as the last joiner (`Ana, Ben or Cal`, no Oxford comma, matching `Ana or Ben`); `pickFive` with `max: 5` for the picker; `ruleComplete` stays the one completeness check.
- Group identity (duplicate check, `removeRule`, `replaceRule`) is the **set** of ids, order ignored. Together/Apart keep `samePairAs`.
- Draft shape for `keepon` moves from `{a, b}` to `{ids}` (as `starts`/`lastq` already use). Editing an existing two-player rule prefills `ids` from its pair.
- `app/engine.js` search cost (~1535) uses a pair-indexed `bothOff` matrix; for groups, count off-minutes per stint by checking the group against the lineup. Keep the pair fast path only if a measured slowdown demands it.
- Coach copy: plain words (see `/ship-feature` § Would a coach notice this?).

## Design

- **Label** `One of these on`. Kind line: `At least one of these players is always on the floor, like your ball handlers.` `KIND_GROUPS`: move `keepon` out of `Two players` into a new heading `A group` placed right after it.
- **Picker** title `Pick 2 to 5`, `max: 5`.
- **Engine normalize:** filter each group to available ids; keep it if 2+ remain, else it goes to `droppedKeepOn` with the original ids. `KEEPON_DROPPED` text: `The One of these on rule for <names> is ignored: fewer than two of them are available.`
- **Every message** that names the pair uses the group's names with `or` (`Ana, Ben or Cal`) or `and` where it says "both"/"all" (`Ana, Ben and Cal are all off the floor for 2 stints`). For a two-player group the existing sentences stay word-for-word where the wording allows ("both" for two, "all" for three or more).
- `KEEPON_UNSATISFIABLE`: cover = sum of the group's sides.
- The "split the game" note (~2484) applies when the group's minutes sum to the game and everyone else plays less than each of them.
- `state.js` pin note (~2412): group filtered to available, 2+ required, all off in the pin → note.
- `team-ops.js`: remove the id from each group; drop groups with fewer than 2 left.
- Help/About/Advanced: rename to One of these on, say "two or more players".

## Proof

- **`node --test` on the engine** (`test/engine.test.js` or a new `test/keepon-group.test.js` calling the exported plan entry point): items 1, 3, 4, 7, and every message for a 3-group. Item 5 by the existing fingerprint tests staying green **unedited**.
- **Storage** (`test/storage.test.js`): a 3-group survives a load; a 6-group, a 1-group, a group with a duplicate id or an unknown id is dropped.
- **Coach seam** (`test/coach.js` driver, new scenario file `test/keepon-group-scenarios.test.js`): items 2, 6, 8, 9 — add the rule through Add a rule, read the rule list, remove a player, edit the rule, reopen.
- **Smoke:** `plan-sheet.mjs` label list updated; its existing two-player row stays.

## Out of scope

Together and Apart for groups. A soft strength for this rule. More than 5 players in a group. Changing the pocket card.

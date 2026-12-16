# Planning strategies

- **Even** (default) -- as close to equal as the clock allows. One click.
- **By hand** -- per-player targets on sliders, with locks. Exact when they
  add up to the whole game; short of that the spare minutes get shared out and
  each row says what it will really play. Once a game is underway, a kid who
  arrives or leaves re-plans the rest around their hand number less the minutes
  they have played (#489; see [design decisions](../design-decisions.md)).
- **Closers** -- even minutes early, a group you pick finishes the game. Picking
  Closers fills in five closers for the last period, and the coach can change
  anyone ([design decisions](../design-decisions-filled-in.md), #569).
- **Platoon** -- fixed fives alternating wholesale, no optimization. Picking
  Platoon fills in groups of five from the kids here, and the coach can change
  anyone ([design decisions](../design-decisions-filled-in.md), #569).
- **Order** -- the five on the floor is taken from a list of the players
  in turn, so the next players are always known. Until the game starts the app
  builds the list from the Extra minutes go to setting and the rules, or, when the coach
  picks Mix the fives, spreads the stronger players so every five has some; once
  the coach moves anyone, the list is theirs. A later game that day starts where an earlier
  coach-set game's turn stopped. The plan itself is read off the list with no
  search, and only building the app's list searches. The rules warn rather than
  block, and the starting five rule is not used. See
  [design decisions](../design-decisions-rotation-order.md).

Plus rules that compose with any of them: min/cap minutes, Together and
Apart pairs, pinned starting five and Starts the last period rule, and two
limits on stints in a row: Plays at most N in a row (most stints on the floor
in a row) and Sits at most N in a row (most stints on the bench in a row;
overtime does not count, [design decisions](../design-decisions-sits-at-most.md#overtime)).
Under Breaks only a stint is a whole period, so both limits count quarters,
halves or periods instead.

The league minimum, Everyone plays in and the team's two in-a-row values are
Settings, not rules on one player; a game can change its own in-a-row number
([league rules](../design-decisions-league-rules.md)). A league minimum counted
in whole periods (the unit `full`, shown as whole quarters in a 4-period game)
is pinned once, before the search, so each kid plays those whole periods; Platoon
and Order apply no pins, so they ignore that unit. Everyone plays in adds a cost
for each kid who misses a half or a period, and Platoon and Order do not price it.
The choices behind both are in [full periods and plays in](../design-decisions-plays-in.md).

There is a third relation, `keepOnFloor` -- "One of these on", over a group of
two to five players. It is worth spelling out why it is not one of the other two
wearing a minus sign: `pairs` and `avoids` both constrain the **floor** (both on /
never both on), and this one constrains the **bench** (never all of the group
off). A coach who wants a ball handler out there at all times is saying nothing
about whether the other one is also playing, so "apart" is not its inverse. A
stint meets the rule when any one player in the group is on the floor; a group
of two is the old pair rule. It is scored over the sitting set at the weight
reserved for a broken minimum or cap -- effectively
hard, with no soft/hard switch, because "mostly a ball handler on the floor" is
not something a coach can act on. The cases it cannot reach are refused before
the search (`KEEPON_UNSATISFIABLE`, `FORCED_GROUP_KEEPON`) rather than priced.
Paired with `avoids` on the same two players it is satisfiable, not a conflict:
never both on plus never both off is exactly one of them, always.

**Overtime is planned after regulation (#368).** A game that is tied and goes
to overtime keeps its regulation stints as they were played, and only the
overtime stints are planned.

Each overtime has its own **Who plays** choice, picked in the Overtime sheet
(opened with **Change** next to Add overtime) and stored with that overtime
(#369). Each overtime period keeps its own choice, so a first overtime and a
second can differ:

- **Next rotation** -- the game's own strategy, as set out below. This is the
  default each time the sheet opens, and the choice the one-tap Add overtime
  makes (#564).
- **Even out** -- planned as Even whatever the game's strategy. The closing
  group and the groups do not apply in that overtime.
- **Keep this five** -- the five on the floor on the last regulation stint,
  hand swaps included.
- **Strongest five** -- the five highest-Level players still playing (at the
  game and not sat for the rest), ties going to whoever has played fewer minutes. Level is never shown; this choice is
  the one place it picks minutes. See
  [ADR 0001](../adr/0001-level-picks-the-overtime-five.md).

Keep and Strongest work out their five once, when the overtime is added, and
store it. A re-plan does not move that five: not a hand swap that re-plans
later stints, not Reset (`#gmReset` puts a pinned overtime stint back on its
stored five, not on the plan, and plans an Even out overtime again as Even
out), not the #134 "rotation changed" fallback, which writes the pinned fives
back after it drops the swaps, and not a Plays at most or Apart rule. Only the
stints that are not pinned are solved; the pinned fives count as minutes
already played.

Apart, One of these on and Plays at most do not reshape a pinned five, and
neither do the two in-a-row limits, which are not checked inside one. When a
pinned five breaks one of them, the plan gets a `PIN_BREAKS_RULE` warning
(#440) naming the kids and the rule, and the five stays. That covers Keep this
five too. The warning follows the five on the floor, so a hand swap that takes
the kid off clears it. A hand swap on a pinned stint still works.

When a pinned player is marked absent (Out or Running late), or is sat for the rest, their place is filled
from the players still playing: for Strongest five by highest Level, then
fewest minutes; for Keep this five by fewest minutes. The other four stay. A
kid sat for the rest stays off through every later re-plan, overtime included
(#412).

The game's own strategy, for Next rotation:

- **Even** -- the player with the fewest minutes after regulation is on the
  floor first.
- **Closers** -- the closing group is on the floor for the last overtime stint.
- **Platoon** -- the group order carries on. The first overtime stint sends out
  the next group, counted by the stint's place in the whole game.
- **Order** -- the cycle carries on into the overtime stints, from
  where regulation stopped.
- **By hand** -- overtime is planned as Even around the minutes played. The
  per-player targets the coach saved are for regulation, so they are left as
  they were, and so are the regulation stints. Locks do not carry into
  overtime.
- **Plays at most** -- a player at their cap after regulation is not on the
  floor in overtime.

No choice drops a hand swap that was already made. The Overtime sheet and
its Undo are in [bench-mode.md](bench-mode.md).

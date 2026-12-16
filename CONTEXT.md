# Benchcard

A planner a youth basketball coach uses to share minutes fairly across a team,
before and during a game, and to print the plan on a pocket card. These are the
words for its concepts, so a spec, a ticket, a test name and the copy a coach
reads all say the same thing.

Where the code still uses an older name, it is given as _In code_. Terms marked
**(decided 2026-09-14)** are settled but not yet in the app's copy; renaming the
copy is work to do, not a reason to keep the old word.

## Team and players

**Team**:
A coach's group of players, with its own roster, day, season and team settings.
A coach can have more than one.
_Avoid_: squad, side

**Roster**:
The team's players, in the order everything else lists them.
_Avoid_: squad, list

**Player**:
One person on the roster, identified by a generated id so a rename or reorder
never moves their rules or minutes.

**Player number**:
The jersey number, up to two digits.
_Avoid_: shirt number

**Card name**:
The up-to-five capital letters a player is printed as on the card.
_Avoid_: short name, nickname, short names
_In code_: `shortName`

**Level**:
A coach's rating of a player from 1 to 5 — Developing, Learning, Regular,
Reliable, Go-to — used to shape who plays together, not how many minutes
anyone gets, except in an overtime the coach plays as Strongest five
(`docs/adr/0001`); never shown on the card, in bench mode or in an export.
_Avoid_: tier, rating, skill
_In code_: `tier`

## Games and the day

**Game**:
One matchup on the day, with an opponent, a tip-off, a format and its own plan.

**Opponent**:
Who a game is against.
_In code_: `label` on a game today, `opponent` on a filed game

**Tip-off** (decided 2026-09-22, #64):
The time a game starts, on its day's date; optional. Games in a day are played,
shown and evened out in tip-off order.
_Avoid_: tip time, start time

**Day** (decided 2026-09-22, #64):
The games a team plays on one calendar date, usually one game and sometimes a
tournament's worth. Every day has a date; a name ("Spring Classic") is
optional.
_Avoid_: session, tournament (a tournament is one kind of day)

**Filing** (decided 2026-09-22, #64):
What happens to a day once its date has passed: its started games go into the
season on that date. A game that was never started is not filed; it becomes a
**Waiting game** and is asked about (#632). It happens on its own; there is no
button.
_Avoid_: New day (the old manual action this replaced), archiving, left out
_In code_: `archiveDay`, `fileIfPast`

**Waiting game** (decided 2026-11-06, #632):
A game planned for a day that passed without being started. It waits at the top of
Today, under "Did you play these?", until the coach says it was played (it joins the
season on its day's date), moves it to today, or says it did not happen (it is
removed). Until it is played it is not in the season and does not count toward
minutes.
_Avoid_: unplayed game, skipped game, left out, pending game
_In code_: `team.unplayed`, `playedUnplayed`, `moveUnplayedToday`, `dropUnplayed`

**Format**:
How long a game is: a number of periods of a number of minutes each ("4 × 8").
_Avoid_: game length

**Period**:
One of the equal parts of a game — a half, quarter or other period — named H, Q
or P on screen.

**Stint**:
A stretch of the clock during which the same five players are on the floor.
_Avoid_: shift, block, stretch, rotation (for one stint)

**Break**:
The moment between two stints when players change.
_Avoid_: whistle, substitution (for the moment itself)

**Change**:
One player coming on at a break, and the count of them a plan shows ("16–20
min each · 12 changes"). Bench mode shows "Next change at" when someone comes
on or off, and "Next break at" when no one does.
_Avoid_: substitution
The one exception is the product's own search phrases, "substitution planner"
and "substitution chart" (#423): they name the app or the printed chart, never
a break or a change.

**Sub interval**:
How often breaks come: every N minutes, N times a period, or only at the end of
each period. The verb "sub" belongs only here ("How often do you sub?",
"subbing every 4 min").
_Avoid_: granularity, sub frequency
_In code_: `granMode` / `granValue`, `granularity`

## Who plays

**Available**:
A player who is at this game and can be planned.

**Absent**:
A player who is on the roster but not at this game, so the plan leaves them out
entirely. An absent player is either **Out** or **Running late**.
_Avoid_: sitting out, no-show, not here
_In code_: `g.out`

**Out**:
The default kind of absent: the player is not coming to this game. Bench mode
does not list them up top; a "Someone showed up?" row at the bottom can still
mark one here.
_Avoid_: absent (in the app's words), not here
_In code_: in `g.out` and not in `g.late`

**Running late**:
The other kind of absent: the player is expected but not here yet. Bench mode
lists them above the floor with a Here now button. The plan treats them
exactly like Out.
_Avoid_: late arrival (as a label), not here
_In code_: `g.late`, always a subset of `g.out`

**On the floor**:
The five players playing during a stint.
_Avoid_: on the court, out there

**On the bench**:
Available players not on the floor during a stint.
_Avoid_: sitting, out
_In code_: `sitting`

**Comes on / comes off**:
A player joining or leaving the floor at a break. On the card, who comes on is a
black box with a white name, and who comes off follows an outlined OUT tag.
_Avoid_: in / out, just came in, just on, subbed

## The plan

**Plan**:
Everything the solver produces for one game from its inputs and a seed: the
rotation, each player's minutes, and any issues. It is recomputed, never stored.
_Avoid_: solve, result

**Rotation**:
The plan's lineups over the game, stint by stint. The timeline and the card are
two views of it.
_Avoid_: schedule, lineup (for the whole game)

**Timeline**:
The on-screen view of the rotation: a row per player, the game clock across,
blocks where they are on the floor.

**Minutes**:
How long a player is on the floor in a game, from the plan.
_Avoid_: playing time, PT, shifts

**Spread**:
The gap between the most and fewest minutes among the available players.

**Seed / Shuffle**:
The number that picks among equally good rotations; Shuffle picks a new one.
_Avoid_: randomize, regenerate

**Blocked plan**:
A plan the solver cannot produce because the rules, the roster or the format
contradict each other, shown with what to fix. Its title is "This plan can't
be built".
_Avoid_: infeasible, error state, needs a fix (except as a game's status),
Plan blocked, Resolve the errors
_In code_: `plan.ok === false`, `issues` with severity `error`

## Strategies

**Strategy**:
How minutes are shared out in a game: Even, By hand, Closers, Platoon or
Order.
_Avoid_: mode, plan type

**Even**:
The strategy that makes minutes as equal as the clock allows.
_Avoid_: Balanced, equal time
_In code_: `balanced`

**By hand**:
The strategy where the coach sets each player's minutes, which hold exactly when
they add up to the whole game.
_Avoid_: Minutes (as a strategy name), manual, budget
_In code_: `minutes`, `targetSlots`, `targetMinutes`

**Lock**:
A mark on a By hand player's minutes that holds the number when the rest are
evened out.
_Avoid_: pin, unpinned

**Closers**:
The strategy that shares minutes evenly and then puts a chosen group on the floor
for the end of the game.
_Avoid_: finishers
_In code_: `closing { stints, players }`

**Closing group**:
The players Closers puts on the floor at the end.
_Avoid_: closing five, closers (for the players)

**Platoon**:
The strategy where fixed groups of five take turns, whole group for whole group.
_Avoid_: lines, shifts

**Group**:
One fixed group of five in Platoon. Not a Team. The code still says units
(`constraints.units`, and the `UNIT_*` codes), and those keep their names.
_Avoid_: line, unit, five

**Order**:
The strategy where the game's players are listed in an order and the plan takes
them in turn: the first five start, and each break the next players in the list
come on for the ones who have played longest. Each game has its own list. Until
the game starts, the app builds the list from the extra minutes setting and the
rules; once the coach moves anyone, the list is the coach's. A later game that day
starts from where an earlier game's turn stopped when that game's list is the
coach's. Otherwise the later game's list is built too. For the app's list the
coach can choose **Mix the fives** on the Order sheet ("How to build the list"):
the stronger players are spread out so every five has some, instead of the best
players getting the most minutes.
_Avoid_: Rotation order (as the strategy's name), rotation list, queue, cycle (in coach text)
_In code_: `order`, `g.order`; `g.orderBuilt` is set for the app's list;
`g.orderMix` is set for Mix the fives (absent is the default), and only
alongside `g.orderBuilt`

**Lineup balance**:
An optional setting that uses levels to shape how strong each stint's five is.
_Avoid_: skill balancing, strength

**Balance shape**:
Where lineup balance puts strength across the game: Steady, Start strong, Finish
strong or Both ends. **Steady** is the one that keeps every
stint about as strong as every other.
_Avoid_: Even (for the shape)
_In code_: `balance`, with `even` for Steady

## Rules

**Rule**:
A coach's instruction about one game that the plan must respect, shown as a
sentence ("Maya plays at least 16 min").
_Avoid_: constraint (in copy), setting
_In code_: `constraints`

**Minimum**:
A rule that a player plays at least a number of minutes.
_Avoid_: floor

**Cap**:
A rule that a player plays at most a number of minutes.
_Avoid_: maximum, ceiling, limit

**Together**:
A rule that two players share the floor. Each Together rule has its own
strength: **As much as possible** (the default; the plan keeps them on together
when it can) or **Always** (they are never split; its sentence reads "always
together").
_Avoid_: pair, play together
_In code_: `pairs` entries, `[a, b]` or `[a, b, true]` for Always

**Apart**:
A rule that two players are never on the floor at the same time.
_Avoid_: avoid, keep apart, never together

**One of these on**:
A rule that at least one of a group of two to five players is always on the floor.
_Avoid_: keep on floor, never both off, always one on, one of two always on, one of two on
_In code_: `keepOnFloor`

**Starting five**:
A rule that fixes the five on the floor at tip-off.
_Avoid_: opening five, starters
_In code_: `openingFive`

**Starts the last period**:
A rule that fixes the five on the floor at the start of the last period (its first stint only; overtime is not the last period). To keep a group on at the end, use Closers.
_Avoid_: last-period five, finishing five, closing five
_In code_: `lastPeriodFive`

**Plays at most N in a row**:
A rule that no one plays more than a number of stints in a row. Its team value is
set once in Settings, under League rules, and each new game starts from it; a game
can change its own number.
_Avoid_: rest limit, fatigue limit, max consecutive
_In code_: `maxConsecutive`

**Sits at most N in a row**:
A rule that no one sits on the bench more than a number of stints in a row. Set the
same way as Plays at most N in a row (a team value in Settings, then per game).
_In code_: `maxBench`

## Team settings

**League minimum**:
A team setting for the least every available player gets, when a league
requires one. It is an amount counted in minutes, a percent of the game, periods
(shown as quarters of time, or halves of time in a 2-period game), or whole
periods (shown as whole quarters, or whole halves), so what it comes to is a
number of minutes for a given game. Whole periods also means start to finish: the
plan pins each player on for that many entire periods. A player who arrives late
is owed the same share of the time left.
_Avoid_: league floor

**Extra minutes go to**:
The minutes left over when a game's clock can't divide evenly (the spare sub),
and the team setting for who gets them: kids behind on minutes, or best
players. It sits under Fine-tuning in Settings. Kids behind on minutes counts
the season plus the earlier games today.
_Avoid_: Odd minutes (the old name), tie-break, odd stint
_In code_: `tieBreak`, `priority`

**Players changing at once**:
A team setting for how many players the plan aims to change at each break.
_Avoid_: max subs, change limit, churn
_In code_: `maxSubs`

**Team color** (decided 2026-09-14):
A team setting for the one color that marks the primary action, the sentence's
tappable phrases and selected states, so two teams look different at a glance.
Hardwood is the default; Graphite is the neutral choice and the ink itself.
_Avoid_: theme, accent, brand color
_In code_: `color`, `--tint`

## Across the day and season

**Make up minutes from**:
The one per-game choice of what a game evens out against: this game only,
earlier today (**Evening out the day**) or the season so far (**Evening out
the season**, and the day as well when the season moves nobody). Only Even and
Closers use it. A new game takes the season so far when that was the team's
last choice, else earlier today from a day's second game on.
_Avoid_: even-out switches, carryover setting
_In code_: `makeUpOf`, `setMakeUp`, `settings.makeUp`

**Evening out the day**:
Planning a later game against the minutes in the day's earlier games, so a
player who played less earlier plays more now. Once a game has started, its
played minutes count (swaps included); a game not started yet counts its planned
minutes.
_Avoid_: day carryover, tournament carryover
_In code_: `useCarryover`, `carryover`

**Filed game**:
A game kept in the season once its day is filed, with the minutes it actually
produced.
_Avoid_: archived, saved, finished (that is a **Finished game**), history,
saved to the season
_In code_: `season.games`, `seasonGame`

**Season**:
A team's filed games, and the minutes each player has played across them.
_Avoid_: ledger, history

**Behind / ahead**:
How far a player's season minutes are from their fair share, where fair share
counts only the games they were available for.
_Avoid_: deficit, owed
_In code_: `seasonShare`

**Evening out the season**:
Planning a game so players who are behind on the season play more.
_Avoid_: season carryover, season targets
_In code_: `useSeasonTargets`

## The card

**Card**:
The printed plan for a game, sized for a pocket notebook or a half sheet, and
the product the rest of the app exists to make.
_Avoid_: printout, sheet, chart

**Half sheet**:
The larger card size, 8 × 5.1 in, two to a page.
_Avoid_: half-sheet

**Change line**:
The line above each stint on the card giving the clock and who comes off.
_Avoid_: sub line

## During the game

**Bench mode**:
The full-screen, stint-by-stint view a coach uses on the phone while a game is
being played.
_Avoid_: game mode, live mode, on screen
_In code_: `gamemode.js`, `openGameMode`, `benchOpen`

**Swap**:
A coach's change to who is on the floor in bench mode, for now (the current
stint) or for the rest of the game ("Takes their minutes"), made without
re-planning.
_Avoid_: override (in copy), hand sub
_In code_: `live.overrides`

**Sits the rest of the game**:
Removing a player from the rest of a game in bench mode and re-planning the
remaining stints around the minutes already played. The sit stands through
every later re-plan until the coach undoes it (Undo, or Back to the printed
plan).
_Avoid_: Sit for the rest (the old button name), sit and rebalance, re-solve, bench (as a verb)
_In code_: `resolveRest`, `live.sat`

**Part-played game**:
A game that bench mode has moved past its first stint and that the coach has
not finished.
_Avoid_: in progress, live game
_In code_: `live.js` (`stage`, `resumeAt`)

**Finished game**:
A game the coach marked finished with Finish game on its last stint.
_In code_: `live.finished`, `live.js` (`stage`)

**Played / projected**:
In bench mode, a player's minutes from stints already completed, and where they
finish if the rest of the plan holds.

## The app

**Today** (decided 2026-09-14):
The home screen: the team's upcoming days and their games, and the way to its
team, season and settings. Its title is the team's name (#64); "Today" is only
the screen's name in these docs, and the heading over today's own games. A
team can have no games at all (#126) -- Today then shows a short note next to
Add a game, instead of any passes.
_Avoid_: home, dashboard, Games (as a screen)

**Game pass** (decided 2026-09-14):
One game's card-like summary on Today, with its tip-off, opponent, status and a
small picture of its rotation.
_Avoid_: tile, row (for a game)

**Sentence** (decided 2026-09-14):
The one-line summary at the top of a game ("9 players, 4 × 8, subbing every 4
min for even minutes, with 2 rules"), whose phrases open the controls they
describe.
_Avoid_: summary bar, header

**Sheet**:
A panel that rises over a screen for a short edit and closes back to it. A live
sheet changes the plan as you tap; a commit sheet collects something first and
has a confirm.
_Avoid_: modal, drawer, popup

**Settings**:
The one screen for team settings and app preferences, opened only from Today.
_Avoid_: preferences, options

**Appearance**:
Whether the app is light, dark, or follows the phone (Automatic).
_Avoid_: theme

**Sample team**:
A fictional roster a new coach can load instead of typing their own.
_Avoid_: demo team

**Tour**:
The short spotlight walkthrough shown once after first setup.
_Avoid_: onboarding (for the tour itself), walkthrough

**How it works**:
The in-app reference that explains strategies, rules and reading the card.
_Avoid_: help sheet, How this works, FAQ

**Backup**:
A file holding everything the app stores on a device, which a coach can save and
restore from.
_Avoid_: export (the season spreadsheet is an export, not a backup)

**Remove**:
The one verb for taking a player, rule, game or team away; every remove offers
Undo for nine seconds.
_Avoid_: delete

## Flagged ambiguities

- **Rotation** was also level 3's name; level 3 is now **Regular**, and rotation
  means only the plan's lineups.
- **Even** was also a balance shape; that shape is now **Steady**.
- **Out** meant absent, comes off, sit for the rest, and once on the floor. It
  now names one thing: an absent player who is not coming (#504). Use the
  specific term for the others.
- **Floor** means the court. The minimum-minutes idea is a **minimum** or the
  **league minimum**, never a floor.
- **Bench** is where players wait during a stint, and the start of **bench
  mode**. It is not a verb, and not a word for roster depth.
- **Squad** meant both a team and today's available players; it is neither now.

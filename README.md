<div align="center">

<img src="app/og.png" alt="Benchcard — even minutes, worked out before the game" width="720">

<img src="app/icon-192.png" alt="" width="64" height="64">

# Benchcard

**Substitution rotations for a youth basketball team, printed on a card that fits in a pocket notebook.**

[**benchcard.app**](https://benchcard.app) · [What it does](#what-it-does) · [How it works](#how-it-works) · [Docs](#documentation)

[![tests](https://github.com/kylehoehns/benchcard/actions/workflows/test.yml/badge.svg)](https://github.com/kylehoehns/benchcard/actions/workflows/test.yml)
[![coverage](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fkylehoehns%2Fbenchcard%2Fmain%2Fscripts%2Fcoverage.json&query=%24.lines&suffix=%25&label=coverage&color=black)](scripts/coverage.json)
[![performance](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fkylehoehns%2Fbenchcard%2Fbadges%2Flighthouse.json&query=%24.performance&label=performance&color=black)](https://github.com/kylehoehns/benchcard/actions/workflows/lighthouse.yml)
[![accessibility](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fkylehoehns%2Fbenchcard%2Fbadges%2Flighthouse.json&query=%24.accessibility&label=accessibility&color=black)](https://github.com/kylehoehns/benchcard/actions/workflows/lighthouse.yml)
[![best practices](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fkylehoehns%2Fbenchcard%2Fbadges%2Flighthouse.json&query=%24.bestPractices&label=best%20practices&color=black)](https://github.com/kylehoehns/benchcard/actions/workflows/lighthouse.yml)
[![seo](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fkylehoehns%2Fbenchcard%2Fbadges%2Flighthouse.json&query=%24.seo&label=seo&color=black)](https://github.com/kylehoehns/benchcard/actions/workflows/lighthouse.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)
[![dependencies: 0](https://img.shields.io/badge/dependencies-0-black)](package.json)
[![website](https://img.shields.io/website?url=https%3A%2F%2Fbenchcard.app&label=benchcard.app&up_message=up&down_message=down&up_color=black)](https://benchcard.app)
[![last commit](https://img.shields.io/github/last-commit/kylehoehns/benchcard?color=black)](https://github.com/kylehoehns/benchcard/commits/main)

</div>

---

## The problem

Every youth league promises equal minutes. Almost nobody delivers it,
because working it out is genuinely hard: eight to twelve kids, four quarters,
a minimum each, a cap on the stars, two who can't be on the floor together, a
ball handler who should always be out there — and one child who missed three
games and is now twenty minutes behind everyone else for the season.

Coaches do this on a spreadsheet the night before, or in their head at the
scorer's table, or not at all.

Benchcard solves it before the game and hands you a card. No signal needed, no
phone in your hand while play is live.

## What it does

**Five planning strategies:**

| | |
| --- | --- |
| **Even** | as close to equal as the clock allows — one click |
| **By hand** | per-player targets on sliders, with locks |
| **Closers** | even minutes early, a group you pick finishes the game |
| **Platoon** | fixed fives alternating wholesale |
| **Order** | the app builds the list of players for you, or you set it, and they take turns on the floor in that order |

**Hand off a game to an assistant with a link or QR code.** Share the game and
its roster through a link — the plan travels in the part of the URL after
`#`, which browsers never send to a server. The assistant opens it on their
phone and can run substitutions from bench mode. The two phones are not linked
afterward.

**Rules that compose with any of them** — Plays at least and Plays at
most, Together and Apart, One of these on, a Starting five and Starts the last
period, and two limits on stints in a row: Plays at most N in a row and
Sits at most N in a row. Order does not use a Starting five, because the order picks who starts.

**Across the season, not just the afternoon.** Attendance is irregular, and
that is what actually creates unfairness: one kid on 27 stints and another on
20 by February. The season tracks how far each player is behind or ahead of
fair share, and evening out the season carries that into the next game's
targets.

**When the game breaks the plan** — foul trouble, an injury, a kid who has to
leave or one who walks in late — bench mode re-plans the remaining stints around minutes actually
played. The plan is not a static artefact.

**On paper, on purpose.** The output is a 3.45 × 5in card, legible at arm's
length. A coach's hands are full and anything needing more than one tap while
play is live is dead on arrival.

## Try it

[**benchcard.app**](https://benchcard.app) — no account, no install, nothing to
accept. Add it to your Home Screen and it works with the network gone.

**Your roster never leaves your device.** Everything is stored locally in the
browser. The site counts anonymous page views and feature usage — those are
counters only, never a name, a team or an opponent — and the full version of
that claim is on the [About page](https://benchcard.app/about).

## Running it

No dependencies, no install, and nothing to compile (the one build step is in [AGENTS.md § Deploy](AGENTS.md#deploy)).

```sh
git clone https://github.com/kylehoehns/benchcard
cd benchcard && npm run serve
```

The server stops itself after 60 minutes, or when the process that started
it exits. See
[docs/operations.md](docs/operations.md#running-it).

From the repo root:

```sh
npm test                        # the suite — node --test, zero deps
npm run smoke                   # browser checks, unit suite, and coverage (count in AGENTS.md)
npm run evals                   # the agent-harness eval suite
npm run flakes                  # failing test names across recent CI runs (needs gh)
```

## How it works

Static, client-side, no backend and no accounts. The solver, the budget, the
storage layer and the roster model are pure modules with heavy test coverage;
everything else is the interface around them.

```
app/       everything served — HTML, JS modules, sw.js, vendor/
test/      *.test.js               scripts/   CI guards, smoke, evals, bands
docs/      reference; specs/ one per issue; adr/ decisions
evals/     agent-harness tasks     bands.yaml  control band over CI health
notes/     ROADMAP.md, DECISIONS.md
.claude/   hooks, skills, subagents
```

`app/` is the only directory that ships. It is an **allowlist** — a file is
public by being put there, which replaced a denylist that would have published
internal notes at `benchcard.app/TICKETS.md`.

## How it is built

This repo runs an [AI-native development loop](https://claude.com/blog/the-ai-native-sdlc-playbook),
and most of it is machinery rather than prose:

- **`AGENTS.md`** — the harness. The traps that have actually cost time here,
  written with the evidence that settled them.
- **GitHub issues** — the open work. `/ship-feature` has two lanes: the full lane
  grills an issue into a spec in `docs/specs/`, while small fixes skip the spec
  (see `/ship-feature` § The small-fix lane). A team of subagents in
  `.claude/agents/` builds, tests, reviews and opens the pull request.
- **`.claude/hooks/`** — rules that are deterministic are *enforced*, not
  documented. Blanket budget re-records, `git add -A`, and hand edits to
  generated files are denied outright.
- **`.claude/skills/`** — procedures loaded on demand, so the always-on file
  stays short.
- **`evals/`** — tasks with acceptance checks, run by `npm run evals`.
- **`REVIEW.md`** — the review policy, so severity means the same thing twice.

**The parts that are not wired up say so, in the file, and a test fails if they
stop saying it.** `bands.yaml` names which half of itself runs. The eval runner
prints `NOT RUN` for checks needing a model and counts them as neither pass nor
fail. A guard that cannot fail, a config that reads as live, and a runner that
scores unrun checks as passes are the same defect — and it is the one that has
cost this project more than any other.

## Documentation

| | |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | how the app is put together — the interface, bench mode, the card, the solver |
| [`docs/design-decisions.md`](docs/design-decisions.md) | the calls that were made, and what they were made against |
| [`docs/operations.md`](docs/operations.md) | testing, deployment, analytics, install and sharing |
| [`docs/interface-guidelines.md`](docs/interface-guidelines.md) | the target design: how Benchcard should look and behave on iPhone and Android, rule by rule |
| [`AGENTS.md`](AGENTS.md) | the harness — read this before changing anything |
| [`REVIEW.md`](REVIEW.md) | the review policy |
| [`notes/ROADMAP.md`](notes/ROADMAP.md) | the research behind what this should become |

## Contributing

Read `AGENTS.md` first — it is short, and it is the accumulated list of things
that will otherwise bite you. Then the GitHub issues for what is open.

Three rules worth knowing before you start:

1. **Never regress the card.** 3.45 × 5in, legible at arm's length. It is the
   product.
2. **Mobile first.** Verify at 390×844 before anything else. A coach uses this
   standing up, one-handed, in a gym.
3. **Verify in a real browser**, not by reading code. A grep proves a phrase is
   in a file, never that a reader sees it.

## License

[MIT](LICENSE). Third-party licenses are listed in `app/vendor/README.md` —
Motion (MIT), Inter (SIL OFL 1.1) and Lucide (ISC).

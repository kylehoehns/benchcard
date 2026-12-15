/* The Rules group, and the switch groups beside it, inside the Plan sheet
 * (#28). `renderConstraints` paints level 1: the Rules rows (from the pure
 * `ruleItems(g)` in state.js), the "Add a rule" row, and the three switch
 * groups that are not really rules (`#planDay`, the Make up minutes from group).
 * It never repaints an open level-2 page.
 *
 * The two level-2 pages this file owns -- a rule's detail, and Add a rule --
 * are built into `#planSub` and pushed with `pushPlanPane` (game-setup.js),
 * which sets the header chrome and wires `resetPlanChrome` as the pop
 * callback so the chrome resets whichever way the coach goes back.
 *
 * Like every other view seam, the one thing it cannot own is the repaint
 * path: every edit here goes through `edit(kind)` (#122, `app/edit.js`),
 * handed in through `initRules` at boot rather than this module importing
 * back into app.js and making the graph circular.
 */
import { icon } from './icons.js';
import { el, $, clone } from './dom.js';
import { fmtMinutes, periodNoun, isAlways } from './engine.js';
import { playsInDetail, state, game, byId, plans, seasonAdjust, availIds, team, copySources, copySetup,
         ruleItems, runHint, benchPlatoonHint, removeRule, ruleComplete, replaceRule, pairInList, keepOnList, sameGroupAs, minutesBucket,
         changedRuleToast, removedRuleToast, suppressRotationOffer,
         dayIsToday, makeUpOffers, makeUpShown, makeUpOf, setMakeUp } from './state.js';
import { pickFive } from './pills.js';
import { pushPlanPane, stepperRow, runStepperRow, runTop, RUN_START, paintChoiceRows, onPlanOpen } from './game-setup.js';
import { gameStarted } from './live.js';
import { MAKE_UPS } from './storage.js';
import { popPane } from './trap.js';
import { undoable, showUndo } from './toast.js';

let edit = () => {};

export function initRules(editFn) {
  edit = editFn;
}

/* ---------------- level 1: the rules list and the switch groups -------- */

// `itemsIn`, when given, is a `ruleItems(g)` list the caller already
// computed -- #148's `apply()`/`refresh()` (below) call this on every
// stepper tap while a rule's own detail page (level 2) sits on top of it,
// so recomputing `ruleItems(g)` a second time here just to repaint a level-1
// list the coach cannot see yet would cost a full rules scan per tap for
// nothing. Every other caller still passes nothing and gets its own list.
export function renderConstraints(itemsIn) {
  const g = game();
  const avail = availIds(g);

  // The header and footer sit on the sheet background, outside the white
  // card (decision 3) -- `wrap` (`#constraints`) holds all three as
  // siblings; only `box` gets the `.pgrp` card look.
  const wrap = $('#constraints');
  wrap.className = '';
  wrap.textContent = '';
  wrap.append(el('div', 'pgrp-h', 'Rules'));

  const box = el('div', 'pgrp');
  const items = itemsIn || ruleItems(g);
  items.forEach((item, idx) => box.append(ruleRow(item, idx)));

  const addRow = el('button', 'prow add-rule');
  addRow.type = 'button';
  addRow.append(icon('plus', { size: '1rem', cls: 'prow-icon' }), el('span', 'prow-t', 'Add a rule'));
  addRow.disabled = !avail.length;
  addRow.onclick = () => renderAddRule(addRow);
  box.append(addRow);
  wrap.append(box);

  if (!avail.length) wrap.append(el('p', 'pgrp-f', 'Nobody available.'));
  else if (!items.length) wrap.append(el('p', 'pgrp-f', 'No rules yet. The plan just evens out the minutes.'));

  renderMakeUpGroup(g);
  renderCopyGroup(g);
  renderSeasonAdjust();
}

function ruleRow(item, idx) {
  const b = el('button', 'prow');
  b.type = 'button';
  b.append(el('span', 'prow-t', item.text));
  b.append(icon('chevron_right', { size: '.8rem', cls: 'prow-chev' }));
  b.onclick = () => openRuleDetail(item, idx, b);
  return b;
}

function switchRow(label, checked, disabled, onChange) {
  // #221: prow-toggle (app.css) wraps this row's label onto its own line at
  // 320px/32px text instead of letting it squeeze and paint under the switch.
  const row = el('label', 'prow prow-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.checked = checked;
  input.disabled = disabled;
  input.onchange = () => onChange(input.checked);
  // The label sits on the left, the switch at the row's right end (the
  // prototype's layout) -- the row itself is still the whole target either
  // way, since `<label>` links both children to the input.
  row.append(el('span', 'prow-t', label), input);
  return row;
}

/* #563: the one "Make up minutes from" group, in place of the two even-out
   switches. Only Even and Closers use it, and it offers only the choices that
   would change this game's plan (`makeUpOffers`); fewer than two and the group
   is hidden. Showing never writes: a saved choice that is not offered is
   drawn as what it does (`makeUpShown`), and only a tap saves anything. */
const MAKE_UP_LABELS = { game: 'This game only', day: null, season: 'The season so far' };

function renderMakeUpGroup(g) {
  const wrap = $('#planDay');
  if (!wrap) return;
  wrap.textContent = '';
  const i = state.activeGame;
  const offers = makeUpOffers(g, i);
  wrap.hidden = !offers.length;
  if (wrap.hidden) return;
  // #420: "today" only when the open day is the phone's today, as `moveGame` and filing read it
  const dayLabel = dayIsToday(state.day) ? 'Earlier today' : 'Earlier that day';
  const shown = makeUpShown(g, i, offers);
  const keys = MAKE_UPS.filter(key => offers.includes(key)).map(key => [key, MAKE_UP_LABELS[key]]);
  let tapped = 0;
  const box = el('div', 'pgrp');
  /* The edit repaints this whole group, so the row that was tapped is gone by
     the time `paintChoiceRows` would put focus back; it goes to the same row
     of the new group instead. */
  paintChoiceRows(box, keys.map(([key, label], idx) => [label || dayLabel, key === shown, () => {
    tapped = idx;
    // the row already saved is a no-op; a row checked only as a fallback still saves
    if (key === makeUpOf(g)) return;
    setMakeUp(g, key, state.settings);
    edit('makeUp');
  }]), () => $('#planDay .pgrp')?.children[tapped]?.focus({ preventScroll: true }));
  wrap.append(el('div', 'pgrp-h', 'Make up minutes from'), box,
    el('p', 'pgrp-f', 'Kids who played less get a little more here, and kids who played more get a little less. '
      + 'Never more than a sub or two either way.'));
  if (shown === 'season') {
    const host = el('div', 'seasonadj');
    host.id = 'seasonadj';
    wrap.append(host);
  }
}

/* #548: the last group, one row that opens Copy from another game. Only
   before the game starts, and only when the team has another game to copy. */
function renderCopyGroup(g) {
  const wrap = $('#planCopy');
  if (!wrap) return;
  wrap.textContent = '';
  const others = team().days.reduce((n, d) => n + d.games.length, 0) > 1;
  wrap.hidden = gameStarted(g.live) || !others;
  if (wrap.hidden) return;
  const box = el('div', 'pgrp');
  const row = el('button', 'prow');
  row.type = 'button';
  row.append(el('span', 'prow-t', 'Copy from another game'));
  row.append(icon('chevron_right', { size: '.8rem', cls: 'prow-chev' }));
  row.onclick = () => openCopyPage(row);
  box.append(row);
  wrap.append(box);
}

onPlanOpen(() => { const g = game(); if (g) renderCopyGroup(g); });

/* ---------------- level 2: Copy from another game ----------------------- */

const COPY_SWITCHES = [
  ['rules', 'Rules'],
  ['plan', 'Strategy (Even, Closers…)'],
  ['format', 'Format and subs'],
  ['here', "Who's here"],
];

function openCopyPage(trigger) {
  const sources = copySources();
  if (!sources.length) return;
  const pick = { row: 0 };
  const parts = { rules: true, plan: true, format: true, here: false };
  const sub = $('#planSub');
  sub.textContent = '';
  const list = el('div', 'pgrp');
  const paintList = () => paintChoiceRows(list, sources.map((s, i) =>
    [s.title, pick.row === i, () => { pick.row = i; }, s.line]), paintList);
  paintList();
  sub.append(el('div', 'pgrp-h', 'Copy from'), list);

  const switches = el('div', 'pgrp');
  for (const [key, label] of COPY_SWITCHES) {
    switches.append(switchRow(label, parts[key], false, v => { parts[key] = v; syncCopyBtn(); }));
  }
  sub.append(el('div', 'pgrp-h', 'Copy'), switches);
  sub.append(el('p', 'pgrp-f', 'Only this game changes. Its opponent, tip-off and date stay.'));

  const btn = $('#planCopyBtn');
  const syncCopyBtn = () => { btn.disabled = !Object.values(parts).some(Boolean); };
  btn.onclick = () => commitCopy(sources[pick.row], parts);
  pushPlanPane(trigger, { title: 'Copy from another game', showCopy: true });
  syncCopyBtn();
}

function commitCopy(source, parts) {
  const g = game();
  undoable(`Copied from ${source.title}.`, () => copySetup(g, source.game, parts), isUndo => {
    renderConstraints();
    edit('copySetup');
    // Only on the way OUT, as Remove rule does: an Undo repaints level 1 in place
    if (!isUndo) popPane($('#sheetPlan'));
  });
}

/* What the adjustment did, and why, in the numbers the solver was handed.
 *
 * A target that moved with no sentence beside it is the thing that makes a
 * tool untrustworthy, so this is not decoration -- it is the other half of the
 * feature. `seasonAdjust` is filled by `computeAll`, so everything below is
 * read and never recomputed: the number on screen is the number the plan was
 * built from.
 *
 * Its own repaint section rather than part of `renderConstraints`, for the
 * same reason `refreshBudgetActuals` is: it is the only thing in this file
 * that depends on a SOLVE, so it has to refresh when a player is marked
 * absent or the format changes, and `constraints` cannot be in `AFTER_EDIT`
 * because the rule editor holds a select and two number inputs the coach may
 * be part-way through. It contains no focusable control, so rebuilding it in
 * place is safe. Only its host's DOM location moved (#28): it now sits inside
 * `#planDay` rather than the old `.rule-switches` block. */
export function renderSeasonAdjust() {
  const host = document.querySelector('#seasonadj');
  if (!host) return;
  host.textContent = '';
  const g = game();
  const a = seasonAdjust[g.id];
  if (!a || !a.on) return;
  const nm = id => byId(id)?.name || id;   // sentences about a child, so full names
  const say = t => host.append(el('p', 'pgrp-f', t));

  if (a.reason === 'nobody') return say('Nobody is available for this game yet.');
  if (a.reason === 'locked') return say('Every player is locked to a number, so there is nothing to even out.');
  if (a.reason === 'impossible') {
    return say('The minute limits on this game leave no room to even the season out, so nothing moved.');
  }

  /* Listed by their own DEBT, not by how far their target moved. Centring the
     adjustments so they still add up shifts everyone who is level by the same
     fraction of a minute, and listing those rows filled the panel with
     "Eli Tran opens at 17.1 min — 0 up on the season", which is noise wearing
     the shape of a finding. They are named collectively below instead. */
  const moved = Object.entries(a.targets || {})
    .filter(([id]) => Math.abs(a.deficit[id] || 0) >= 0.5)
    .sort((x, y) => (a.deficit[y[0]] || 0) - (a.deficit[x[0]] || 0));
  if (a.reason === 'level' || !moved.length) {
    return say(`Everyone is within half a minute of their share, so all ${fmtMinutes(a.even)} min the same.`);
  }

  say(`Even share today is ${fmtMinutes(a.even)} min.`);
  const p = plans[state.activeGame];
  const ul = el('ul', 'adjlist');
  for (const [id, t] of moved) {
    const d = a.deficit[id] || 0;
    const li = el('li');
    li.append(el('b', null, `${nm(id)} opens at ${fmtMinutes(t)} min`));
    li.append(el('span', null, ` · ${fmtMinutes(Math.abs(d))} min ${d > 0 ? 'behind' : 'ahead'} on the season`));
    /* A target is an ask, and minutes come in whole stints: 10 minutes of
       4-minute stints is 8 or 12, never 10. Saying so on the row is the same
       promise the budget editor makes -- the coach's number and the plan's
       number must never sit on one screen without something joining them. */
    const got = p && p.ok ? p.minutes[id] : null;
    if (got != null && Math.abs(got - t) >= 0.5) li.append(el('i', 'act', ` · plays ${fmtMinutes(got)}`));
    ul.append(li);
  }
  host.append(ul);
  const rest = Object.keys(a.targets).length - moved.length;
  if (rest > 0) say(`The other ${rest} share the difference.`);
  if (a.locked?.length) {
    say(`${a.locked.map(nm).join(', ')} ${a.locked.length === 1 ? 'is locked and stays' : 'are locked and stay'} on the even share.`);
  }
}

/* ---------------- level 2: a rule's detail ------------------------------ */

/* #148: `ruleItems(g)` names a rule by kind plus whatever tells it apart (an
 * id, a pair, or nothing for the three single-instance kinds) -- the same
 * shape `replaceRule` returns as its new item's identity. Finding the fresh
 * entry this way, rather than building a sentence here, is what keeps the
 * sentence coming from `ruleItems` alone (Constraints: do not build a second
 * one). Takes the `items` list itself, not `g`: both callers below already
 * have one on hand (about to hand the same list to `renderConstraints`), and
 * a second `ruleItems(g)` scan per stepper tap would be pure waste. */
function itemFor(items, ident) {
  if (ident.id != null) return items.find(i => i.kind === ident.kind && i.id === ident.id);
  if (ident.ids) return items.find(i => i.kind === ident.kind && i.ids && sameGroupAs(ident.ids)(i.ids));
  if (ident.pair) {
    return items.find(i => i.kind === ident.kind && i.pair
      && i.pair[0] === ident.pair[0] && i.pair[1] === ident.pair[1]);
  }
  return items.find(i => i.kind === ident.kind);
}

// The draft Add a rule's own shape needs, seeded from the rule as it is
// stored right now -- the edit page's starting point.
function draftFrom(item) {
  const c = game().constraints;
  switch (item.kind) {
    case 'minimum': case 'cap':
      return { kind: item.kind, id: item.id, minutes: minutesBucket(c, item.kind)[item.id] };
    case 'together': case 'apart':
      return { kind: item.kind, a: item.pair[0], b: item.pair[1], always: item.kind === 'together' && isAlways(item.pair) };
    case 'keepon': return { kind: 'keepon', ids: [...item.ids] };
    case 'starts': return { kind: 'starts', ids: [...c.openingFive] };
    case 'lastq': return { kind: 'lastq', ids: [...c.lastPeriodFive] };
    case 'rest': return { kind: 'rest', n: c.maxConsecutive };
    case 'bench': return { kind: 'bench', n: c.maxBench };
    default: return { kind: item.kind };
  }
}

// Decision 4: for a minimum or cap, every player who already has that kind
// of rule is disabled in the picker -- except the one the page is already
// editing, who keeps their own tile selected.
function takenFor(item) {
  if (item.kind !== 'minimum' && item.kind !== 'cap') return new Set();
  const bucket = minutesBucket(game().constraints, item.kind);
  return new Set(Object.keys(bucket).filter(id => id !== item.id));
}

// #446: the one coach-facing line about a minimum and a locked By hand number
const MINIMUM_WINS = 'If a locked By hand number is lower, the minimum wins and the plan notes say so.';

function openRuleDetail(item, idx, trigger) {
  const sub = $('#planSub');
  sub.textContent = '';
  const sentence = el('p', 'plan-rule-sentence', item.text);
  sub.append(sentence);

  if (!item.removable) {
    sub.append(el('p', 'pgrp-f', item.kind === 'playsIn' ? playsInDetail(game()) : 'Your league minimum. Change it in Settings.'));
    if (game().strategy === 'minutes') sub.append(el('p', 'pgrp-f', MINIMUM_WINS));
    pushPlanPane(trigger, { title: 'Rule' });
    return;
  }

  // decisions 2, 3, 5: live edits, a fresh draft each visit, one Undo
  // snapshot per visit (taken on the first applied change, cleared just by
  // this page's own closures going away when the coach leaves).
  let current = item;
  let eDraft = draftFrom(item);
  let snap = null;

  const controlsHost = el('div');
  sub.append(controlsHost);
  if (item.kind === 'minimum' && game().strategy === 'minutes') sub.append(el('p', 'pgrp-f', MINIMUM_WINS));
  if (item.kind === 'rest' || item.kind === 'bench') sub.append(el('p', 'pgrp-f', "Changes this game only. Your team's rule is in Settings."));
  // decision 4: shown only when a pair the coach just picked already
  // matches another rule of the same kind.
  const dupMsg = el('p', 'pgrp-f', 'You already have this rule.');
  dupMsg.hidden = true;
  sub.append(dupMsg);

  const grp = el('div', 'pgrp');
  const rm = el('button', 'prow prow-center prow-danger', 'Remove rule');
  rm.type = 'button';
  rm.onclick = () => removeRuleFlow(current, idx);
  grp.append(rm);
  sub.append(grp);

  function paintControls() {
    controlsHost.textContent = '';
    controlsHost.append(kindControls(current.kind, eDraft, {
      onPick: () => { apply(); paintControls(); },
      afterStep: apply,
      taken: takenFor(current),
    }));
  }

  // Decision 2/3: every applied change writes straight to the game.
  // `ruleComplete` (reused, not re-checked a second way) gates it, and a
  // duplicate pair (Decision 4) is the only other reason `replaceRule`
  // declines.
  function apply() {
    const g = game(), c = g.constraints;
    dupMsg.hidden = true;
    if (!ruleComplete(current.kind, eDraft)) return;
    if (snap === null) snap = clone(state);
    let result;
    // This only covers the synchronous `replaceRule` call: `edit('rule')`
    // below debounces its repaint 140ms out, well after `suppressed` (#134)
    // has reset to false, so it does nothing to keep a rotation offer from
    // competing with the toast this change is about to show. `undoable`'s
    // own wrap (toast.js) has the exact same gap around its debounced
    // `refresh()` call, so this matches that path rather than fixing
    // something it does not either -- item 14 (the smoke guard) confirms
    // the toast survives a part-played game's debounced repaint regardless.
    suppressRotationOffer(() => { result = replaceRule(c, current, eDraft); });
    if (!result) { dupMsg.hidden = false; return; }
    const items = ruleItems(g);
    const fresh = itemFor(items, result) || result;
    current = fresh;
    sentence.textContent = fresh.text;
    renderConstraints(items);
    // `edit('rule')` first: it retires any live toast, so calling it after
    // `showUndo` would kill the very toast this change just raised.
    edit('rule');
    showUndo(changedRuleToast(fresh), snap, refresh);
  }

  // Undo's own refresh: repaints the rule rows and edit('rule')s, and
  // repaints the page from the restored rule. `item` -- the page's opening
  // identity, not `current` -- is right here: Undo always restores exactly
  // the state the page opened with, so that rule always exists.
  function refresh() {
    const items = ruleItems(game());
    renderConstraints(items);
    edit('rule');
    const fresh = itemFor(items, item);
    current = fresh;
    eDraft = draftFrom(fresh);
    sentence.textContent = fresh.text;
    dupMsg.hidden = true;
    paintControls();
  }

  paintControls();
  pushPlanPane(trigger, { title: 'Rule' });
}

function removeRuleFlow(item, idx) {
  const g = game(), c = g.constraints;
  undoable(removedRuleToast(item), () => removeRule(c, item), isUndo => {
    renderConstraints();
    edit('rule');
    // Only on the way OUT: an undo repaints level 1 in place and the sheet
    // was already there (item 4's "the sheet is still open").
    if (!isUndo) {
      popPane($('#sheetPlan'));
      focusRuleRowAfterRemove(idx);
    }
  });
}

function focusRuleRowAfterRemove(idx) {
  const rows = [...$('#constraints').querySelectorAll('.prow')].filter(b => !b.classList.contains('add-rule'));
  (rows[idx] || $('#constraints .add-rule'))?.focus({ preventScroll: true });
}

/* ---------------- level 2: Add a rule ----------------------------------- */

// Decision 9's order and the prototype's plainer labels, in the order of the
// three headings below. `scripts/feature-keys.mjs`'s `shipped().rule` reads this
// exact array by name and shape, so a new kind here is a new kind there rather
// than a silent gap (A19). #568 groups it under `KIND_GROUPS`, which is a
// separate list so this one stays flat.
const KINDS = [
  ['minimum', 'Plays at least'],
  ['cap', 'Plays at most'],
  ['together', 'Together'],
  ['apart', 'Apart'],
  ['keepon', 'One of these on'],
  ['starts', 'Starting five'],
  ['lastq', 'Starts the last period'],
];

// #568: the headings Add a rule sorts the kinds under, in order
// (heading, then its kinds, flat: a `['kind', 'Label']`-shaped pair here would
// be read as a KINDS entry by the two parsers named above)
const KIND_GROUPS = [
  ['One player', 'minimum', 'cap'],
  ['Two players', 'together', 'apart'],
  ['A group', 'keepon'],
  ['Who starts and finishes', 'starts', 'lastq'],
];

// #568: what the picked kind does, in one plain line above its picker
const KIND_LINES = {
  minimum: () => 'The fewest minutes one player gets.',
  cap: () => 'The most minutes one player gets.',
  together: () => 'Two players who play well as a pair are on the floor together.',
  apart: () => 'Two players are never on the floor at the same time.',
  keepon: () => 'At least one of these players is always on the floor, like your ball handlers.',
  starts: () => 'Who is on the floor at tip-off. Minutes stay even.',
  lastq: g => `Who is on the floor when the last ${periodNoun(g.periods)} starts.`,
};

// The draft is module state, reset on each push (Design > State).
let draft = { kind: 'minimum' };

function defaultMinutes(g) {
  const total = g.periods * g.periodMinutes;
  return Math.max(1, Math.min(12, total));
}

function renderAddRule(trigger) {
  const g = game();
  draft = { kind: 'minimum', minutes: defaultMinutes(g), always: false };
  const sub = $('#planSub');
  sub.textContent = '';
  const kindsBox = el('div');
  kindsBox.id = 'planKinds';
  sub.append(kindsBox);
  const body = el('div');
  body.id = 'planKindBody';
  sub.append(body);
  paintKindChips(kindsBox);
  renderKindBody();
  pushPlanPane(trigger, { title: 'Add a rule', showAddRule: true });
}

function paintKindChips(box) {
  box.textContent = '';
  for (const [heading, ...kinds] of KIND_GROUPS) {
    const row = el('div', 'chips plan-kinds');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', heading);
    for (const [k, label] of KINDS.filter(([key]) => kinds.includes(key))) {
      // #545: the order picks who starts, so there is no Starting five to add
      if (k === 'starts' && game().strategy === 'order' && draft.kind !== 'starts') continue;
      const b = el('button', 'chip press' + (draft.kind === k ? ' sel' : ''), label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(draft.kind === k));
      b.onclick = () => {
        // Changing the kind keeps the minutes and clears the players.
        draft = { kind: k, minutes: draft.minutes, always: false };
        paintKindChips(box);
        renderKindBody();
      };
      row.append(b);
    }
    if (row.children.length) box.append(el('div', 'pgrp-h', heading), row);
  }
}

/* #148 Constraints (reuse, do not re-derive): Add a rule's own
 * pickFive/stepperRow calls, for one kind -- same labels, ranges and nouns
 * -- pulled into the one place both Add a rule (`renderKindBody` below) and
 * the edit page (`openRuleDetail` above) build a kind's controls from,
 * rather than two copies of the ranges. `hooks.onPick` runs after a picker
 * tap; what that means (a full rebuild, as Add a rule's own recursive
 * `renderKindBody` call does, or something lighter) is the caller's choice.
 * `hooks.afterStep` is `stepperRow`'s own `afterChange`, called after
 * `sync()` already updated the digit in place -- rebuilding the picker on
 * every stepper tap is not needed and not what Add a rule did before this.
 * `hooks.taken` (decision 4, minimum and cap only) disables players who
 * already have that kind of rule; every other kind ignores it, the same as
 * `pickFive` does when `opts.taken` is left empty. */
function kindControls(kind, draft, hooks = {}) {
  const { onPick = () => {}, afterStep, taken = new Set() } = hooks;
  const body = el('div');
  if (kind === 'minimum' || kind === 'cap') {
    body.append(pickFive(draft.id ? [draft.id] : [], (id, on) => {
      draft.id = on ? id : null;
      onPick();
    }, { max: 1, replace: true, title: 'Pick a player', taken }));
    const grp = el('div', 'pgrp');
    const lo = kind === 'cap' ? 0 : 1;
    grp.append(stepperRow('Minutes', () => draft.minutes, v => { draft.minutes = v; }, lo, 40, 'minutes', afterStep));
    body.append(grp);
  } else if (kind === 'keepon') {
    body.append(pickFive(draft.ids || [], (id, on) => {
      draft.ids = on ? [...(draft.ids || []), id] : (draft.ids || []).filter(x => x !== id);
      onPick();
    }, { max: 5, title: 'Pick 2 to 5' }));
  } else if (kind === 'together' || kind === 'apart') {
    body.append(pickFive([draft.a, draft.b].filter(Boolean), (id, on) => {
      if (on) { if (!draft.a) draft.a = id; else if (!draft.b) draft.b = id; }
      else if (draft.a === id) { draft.a = draft.b; draft.b = null; }
      else if (draft.b === id) draft.b = null;
      onPick();
    }, { max: 2, title: 'Pick two players' }));
    if (kind === 'together') body.append(strengthControls(draft, afterStep));
  } else if (kind === 'starts' || kind === 'lastq') {
    body.append(pickFive(draft.ids || [], (id, on) => {
      draft.ids = on ? [...(draft.ids || []), id] : (draft.ids || []).filter(x => x !== id);
      onPick();
    }, { max: 5, title: 'Pick up to five' }));
    // #571: a kid who starts the last period does not play more for it
    if (kind === 'lastq') body.append(el('p', 'pgrp-f', 'Only picks who starts it. To give kids more minutes at the end, use Closers.'));
  } else if (kind === 'rest' || kind === 'bench') {
    const grp = el('div', 'pgrp');
    const hint = el('p', 'pgrp-f');
    const paintHint = () => {
      const g = game();
      hint.textContent = [runHint(g, draft.n), kind === 'bench' ? benchPlatoonHint(g, draft.n) : ''].filter(Boolean).join(' ');
      hint.hidden = !hint.textContent;
    };
    const top = runTop(game(), kind);
    // a limit above the top (the stepper starts at 2; a saved rule may be higher) is no limit at all, so show and save the top
    draft.n = Math.max(1, Math.min(draft.n ?? RUN_START, top));
    paintHint();
    grp.append(runStepperRow(game(), kind, () => draft.n, v => { draft.n = v; }, () => { paintHint(); afterStep?.(); }));
    body.append(grp, hint);
  }
  return body;
}

/* #568: the strength of a Together rule, as two choice rows under the picker.
   One builder for Add a rule and a rule's own page (via `kindControls`), so
   they cannot word it two ways. `afterChange` runs only when the choice moved. */
function strengthControls(draft, afterChange) {
  const wrap = el('div');
  const box = el('div', 'pgrp');
  let changed = false;
  const choose = always => () => { changed = !!draft.always !== always; draft.always = always; };
  const paint = () => paintChoiceRows(box, [
    ['As much as possible', !draft.always, choose(false)],
    ['Always', !!draft.always, choose(true)],
  ], () => { paint(); if (changed) afterChange?.(); });
  wrap.append(el('div', 'pgrp-h', 'Keep them on together'), box, el('p', 'pgrp-f', 'Always can make minutes less even.'));
  paint();
  return wrap;
}

function renderKindBody() {
  const g = game(), c = g.constraints;
  const body = $('#planKindBody');
  if (!body) return;
  body.textContent = '';
  body.append(el('p', 'plan-kind-line', KIND_LINES[draft.kind](g)));
  body.append(kindControls(draft.kind, draft, { onPick: renderKindBody, afterStep: syncAddRuleBtn }));

  const replaces = (draft.kind === 'starts' && c.openingFive.length)
    || (draft.kind === 'lastq' && c.lastPeriodFive.length);
  if (replaces) body.append(el('p', 'pgrp-f', 'Replaces the one you have.'));

  syncAddRuleBtn();
}

function syncAddRuleBtn() {
  const add = $('#planAddRuleBtn');
  if (!add) return;
  add.disabled = !ruleComplete(draft.kind, draft);
  add.onclick = commitAddRule;
}

// Adds [a, b] to a pair list unless some pair already names both -- the same
// "no duplicate rule" check for `together`, `apart` and `keepon` below.
const addPairOnce = (list, a, b) => {
  if (!pairInList(list, a, b)) list.push([a, b]);
};

// Together carries a strength, so a pair already in the list takes the one
// picked, in the same place, rather than the pick being dropped.
const setTogether = (list, a, b, always) => {
  const i = list.findIndex(pr => pairInList([pr], a, b));
  const pr = always ? [a, b, true] : [a, b];
  if (i < 0) list.push(pr); else list[i] = pr;
};

function commitAddRule() {
  const g = game(), c = g.constraints;
  if (!ruleComplete(draft.kind, draft)) return;
  switch (draft.kind) {
    case 'minimum': c.minMinutes[draft.id] = draft.minutes; break;
    case 'cap': c.maxMinutes[draft.id] = draft.minutes; break;
    case 'together': setTogether(c.pairs, draft.a, draft.b, draft.always === true); break;
    case 'apart': addPairOnce(c.avoids, draft.a, draft.b); break;
    case 'keepon': {
      const list = keepOnList(c);
      if (!list.some(sameGroupAs(draft.ids))) list.push([...draft.ids]);
      break;
    }
    case 'starts': c.openingFive = [...draft.ids]; break;
    case 'lastq': c.lastPeriodFive = [...draft.ids]; break;
    default: return;
  }
  renderConstraints();
  edit('rule');
  popPane($('#sheetPlan'));
  $('#constraints .add-rule')?.focus({ preventScroll: true });
}

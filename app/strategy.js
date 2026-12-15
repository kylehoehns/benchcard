/* The strategy body (`#stratbody`).
 *
 * `renderStrategy` paints the segmented control, its one-line note and
 * whichever editor the current strategy needs: the per-player minutes budget
 * (`minutesEditor` + the in-place `updateBudgetUI`), the closing window and
 * closers picker (`closersEditor`), or the platoon units (`platoonEditor`).
 * Even has no body at all, which is the point of it.
 *
 * Like every other view seam, the one thing it cannot own is the repaint
 * path: every edit here goes through `edit(kind)` (#122, `app/edit.js`),
 * handed in through `initStrategy` at boot rather than this module importing
 * back into app.js and making the graph circular. The `#stratseg` button
 * wiring stays in app.js too -- picking a strategy is `edit('strategy')`,
 * not a repaint of this section.
 */
import { fmtMinutes, periodNoun, deriveShortNames, isOvertimeStint, tiersDiffer, fivesAreSet } from './engine.js';
import { gameStarted } from './live.js';
import { icon } from './icons.js';
import { $, el, moveButton } from './dom.js';
import { pickFive } from './pills.js';
import { undoable } from './toast.js';
import { paintChoiceRows } from './game-setup.js';
import { state, game, byId, colorOf, minutesText, availIds, stintShape, regulationShape,
         normalizeTargets, rebalanceSlots, plans, STRATEGIES, minutesFrom, effectiveStints, effectiveOrder, effectiveMinutes, moveInOrder as moveInOrderOf, buildOrderAgain, tieBreakIsLevels, bestPlayersOffered, tierOfPlayer, leagueMinFor, leagueUnit } from './state.js';

let edit = () => {};

export function initStrategy(editFn) {
  edit = editFn;
}

export function renderStrategy() {
  const g = game();
  /* `aria-pressed` alongside the class, the way `balance.js` does it for the
     identical `.seg.wide` control three sections down: `.on` is a color, and
     a screen reader cannot see a color. Without it all four strategies read
     as plain buttons and the one the plan is actually using is announced no
     differently from the three it is not. */
  for (const b of document.querySelectorAll('#stratseg button')) {
    const on = b.dataset.strat === g.strategy;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  /* `#stratnote` (the fold-era summary hint) is gone with the fold (#28) --
     the sentence's `#phraseStrategy` already says what the plan does in a
     few words (STRATEGY_WORDS, state.js), so the sheet only needs the full
     sentence, as a group footer under the segment that chose it. */
  $('#stratwhy').textContent = STRATEGIES[g.strategy] || '';
  paintSkipLine(g);
  const box = $('#stratbody'); box.textContent = '';
  if (g.strategy !== 'closers') windowFor = null;
  if (g.strategy === 'minutes') box.append(minutesEditor(g));
  else if (g.strategy === 'closers') box.append(closersEditor(g));
  else if (g.strategy === 'platoon') box.append(platoonEditor(g));
  else if (g.strategy === 'order') box.append(orderEditor(g));
}

/* #562: which team settings the strategy skips, one line under the segment.
   Empty and hidden under Even and Closers. The league minimum still holds
   under Platoon and Order, so the line says how, only when one is set. */
const SKIPS = {
  platoon: g => `Platoon plays whole groups, so Players changing at once, Everyone plays in, whole ${periodNoun(g.periods, 2)} and making up minutes from other games don't apply.`,
  order: g => `The order decides who plays, so Everyone plays in, whole ${periodNoun(g.periods, 2)} and making up minutes from other games don't apply.`,
  minutes: () => "By hand plays the minutes you set, so making up minutes from other games doesn't apply.",
};

function leagueClause(g) {
  if (!fivesAreSet(g.strategy) || !(leagueMinFor(g) > 0)) return '';
  const inFull = leagueUnit() === 'full';
  const warns = g.strategy === 'order';
  if (inFull) return ` Your league minimum still counts in minutes, not as whole ${periodNoun(g.periods, 2)}${warns ? ', and the plan only warns when someone falls short' : ''}.`;
  return ` Your league minimum still counts${warns ? ', but the plan only warns when someone falls short' : ''}.`;
}

function paintSkipLine(g) {
  const line = $('#stratskip');
  line.textContent = SKIPS[g.strategy] ? SKIPS[g.strategy](g) + leagueClause(g) : '';
  line.hidden = !line.textContent;
}

function minutesEditor(g) {
  normalizeTargets(g);
  const wrap = el('div');
  const ids = availIds(g);
  const shape = regulationShape(g);
  const shorts = deriveShortNames(state.players);
  const c = g.constraints;
  const locked = new Set(c.lockedTargets);

  const budget = el('div', 'budget');
  budget.append(el('span', 'b-k', 'Set so far'));
  const bv = el('span', 'b-v');
  bv.id = 'budgetVal';
  budget.append(bv);
  wrap.append(budget);

  const meter = el('div', 'meter');
  meter.id = 'budgetMeter';
  meter.append(el('i'), el('b'));
  wrap.append(meter);

  const msg = el('p', 'budget-msg');
  msg.id = 'budgetMsg';
  wrap.append(msg);

  const grp = el('div', 'pgrp');
  for (const id of ids) {
    const row = el('div', 'srow' + (locked.has(id) ? ' locked' : ''));
    row.dataset.id = id;
    row.style.setProperty('--c', colorOf(id));
    const nm = el('div', 'nm');
    nm.append(el('span', 'dot'), el('span', null, shorts[id]));
    row.append(nm);

    const r = el('input');
    r.type = 'range'; r.min = '0'; r.max = String(shape.count); r.step = '1';
    r.value = String(c.targetSlots[id] || 0);
    r.disabled = locked.has(id);
    r.setAttribute('aria-label', `Target minutes for ${byId(id)?.name || id}`);
    // The slider counts stints; the coach thinks in minutes. Without this a
    // screen reader reads "4 of 8" — a number that appears nowhere on screen.
    r.setAttribute('aria-valuetext', minutesText(Number(r.value) * shape.avg));
    r.dataset.fk = `s:${id}`;
    // Mutate the other rows in place rather than re-rendering: rebuilding the
    // slider under the coach's finger loses pointer capture and kills the drag.
    // Only this player moves. Auto-redistribution meant fixing one slider
    // shoved another, and the coach ended up chasing values around the list.
    r.oninput = () => {
      c.targetSlots[id] = Number(r.value);
      updateBudgetUI(g);
      edit('budget');
    };
    row.append(r);

    const v = el('div', 'v');
    // `.act` stays empty until the plan disagrees with the number on this row.
    // Filled by refreshBudgetActuals, not here: during a drag the plan is a
    // repaint behind the thumb, so this is the one number that must wait.
    const act = el('span', 'act');
    act.hidden = true;
    v.append(el('span', 'mv', ''), el('small', null, 'm'), act);
    row.append(v);

    const lk = el('button', 'lockbtn');
    lk.setAttribute('aria-pressed', String(locked.has(id)));
    // The lock holds this number against "Even out the rest". It is not a
    // promise to the solver, and calling it a lock on the minutes made it
    // read like one.
    lk.title = locked.has(id) ? 'Stop holding this number' : 'Hold this number exactly';
    lk.append(icon(locked.has(id) ? 'lock' : 'lock-open', { size: '1.05em' }));
    lk.onclick = () => {
      c.lockedTargets = locked.has(id) ? c.lockedTargets.filter(x => x !== id) : [...c.lockedTargets, id];
      renderStrategy(); edit('lockTarget');
    };
    row.append(lk);
    grp.append(row);
  }
  wrap.append(grp);

  const acts = el('div', 'pgrp');
  const spread = el('button', 'prow', 'Even out the rest');
  spread.type = 'button';
  spread.id = 'budgetSpread';
  spread.title = 'Share the unassigned minutes among the unlocked players';
  spread.onclick = () => {
    rebalanceSlots(g, null);
    renderStrategy(); edit('budget');
  };
  const reset = el('button', 'prow', 'Reset to even');
  reset.type = 'button';
  reset.onclick = () => { c.targetSlots = {}; c.lockedTargets = []; renderStrategy(); edit('budget'); };
  acts.append(spread, reset);
  wrap.append(acts);

  queueMicrotask(() => { updateBudgetUI(g); refreshBudgetActuals(); });
  return wrap;
}

const AS_THEY_ARE = 'Adds up exactly, so the plan uses these numbers as they are.';
const RULES_CHANGED_ROWS = 'Adds up exactly, but the rules changed some rows. Each one says what it plays.';

// In-place refresh of the budget rows. Never rebuilds a node, so a drag keeps
// its pointer capture and the numbers track the thumb without a reflow.
function updateBudgetUI(g) {
  const c = g.constraints;
  const ids = availIds(g);
  const shape = regulationShape(g);
  const capacity = shape.count * 5;
  const used = ids.reduce((a, id) => a + (c.targetSlots[id] || 0), 0);
  const deltaMin = (used - capacity) * shape.avg;
  const state2 = used > capacity ? 'over' : used < capacity ? 'under' : 'exact';

  const bv = $('#budgetVal');
  if (bv) {
    bv.textContent = `${fmtMinutes(used * shape.avg)} of ${fmtMinutes(shape.total * 5)} min`;
    bv.className = 'b-v ' + state2;
  }
  const meter = $('#budgetMeter');
  if (meter) {
    meter.className = 'meter ' + state2;
    meter.querySelector('i').style.width = `${Math.min(100, (used / capacity) * 100)}%`;
    // the overflow sits past the 100% mark so going over reads differently
    // from merely being full
    meter.querySelector('b').style.width = `${Math.max(0, Math.min(40, ((used - capacity) / capacity) * 100))}%`;
  }
  const msg = $('#budgetMsg');
  if (msg) {
    msg.className = 'budget-msg ' + state2;
    /* Say the rule, not just the arithmetic.
     *
     * The rule changed: spare minutes used to land on whichever row the solver
     * happened to pick, which in practice was the smallest ask -- dial someone
     * to 4 and they played 8. They are now shared out in proportion, so a small
     * ask stays small, and a locked row is left out of the sharing entirely.
     * `.act` below still shows what a row will really play when the two
     * disagree, which is the case a thin bench can still produce. */
    const said = msg.textContent;
    /* #420: already saying one of the two exact lines (a drag mid-solve):
       leave it, the repaint after the solve decides, so a visible
       "plays N" is not contradicted meanwhile. */
    if (state2 !== 'exact' || (said !== AS_THEY_ARE && said !== RULES_CHANGED_ROWS)) msg.textContent = state2 === 'exact'
      ? AS_THEY_ARE
      : state2 === 'under'
        ? `${fmtMinutes(-deltaMin)} min still to give out, shared out in proportion, so every number drifts up a little. Lock a row to hold it exactly.`
        : `${fmtMinutes(deltaMin)} min more than the game has. Somebody falls short of their number.`;
  }
  const sp = $('#budgetSpread');
  if (sp) sp.disabled = state2 === 'exact';

  for (const id of ids) {
    const row = document.querySelector(`.srow[data-id="${CSS.escape(id)}"]`);
    if (!row) continue;
    const slots = c.targetSlots[id] || 0;
    const r = row.querySelector('input[type=range]');
    if (r && document.activeElement !== r) r.value = String(slots);
    if (r) {
      r.style.setProperty('--fill', `${shape.count ? (slots / shape.count) * 100 : 0}%`);
      // Updated even while focused — that is exactly when it gets spoken.
      r.setAttribute('aria-valuetext', minutesText(slots * shape.avg));
    }
    const mv = row.querySelector('.mv');
    if (mv) mv.textContent = fmtMinutes(slots * shape.avg);
  }
}

/* What the plan actually gives each player, said on the row that asked for
   something else.
 *
 * A minute target is honoured exactly only when the targets add up to the
 * whole floor budget; under or over that, the solver has to place the
 * difference somewhere and a hand-set number can come back four times bigger.
 * That was true before this function existed -- it just happened silently,
 * with the coach's 4 and the plan's 16 two hundred pixels apart on the same
 * screen and nothing joining them.
 *
 * Its own repaint section ('budget') rather than part of `updateBudgetUI`,
 * because that one runs under the coach's finger mid-drag when `plans` is
 * still the previous plan. This one only ever runs after a solve. */
export function refreshBudgetActuals() {
  const g = game();
  if (!g || g.strategy !== 'minutes') return;
  const p = plans[state.activeGame];
  const shape = regulationShape(g);
  let anyOff = false;
  for (const id of availIds(g)) {
    const row = document.querySelector(`.srow[data-id="${CSS.escape(id)}"]`);
    const act = row?.querySelector('.act');
    if (!act) continue;
    const want = (g.constraints.targetSlots[id] || 0) * shape.avg;
    // regulation only, as played: the targets are regulation numbers (#368),
    // and overtime is planned as Even around them, so its minutes are not a miss
    const got = p?.ok ? (g.overtime?.length
      ? minutesFrom(effectiveStints(g, p).filter(s => !isOvertimeStint(s)), [id])[id]
      : (p.minutes[id] || 0)) : null;
    // half a minute of slack: uneven stint lengths make an exactly-met target
    // land a rounding hair away from the slider's own arithmetic
    const off = got != null && Math.abs(got - want) >= 0.5;
    /* A `.missed` class was toggled on the row here and no stylesheet ever
       carried a rule for it. The correction is already said out loud by `.act`
       below, in `--warn`, on the row it belongs to; a second tint would be the
       same sentence twice. Removed 2026-08-24 by the dead-class sweep. */
    anyOff ||= off;
    act.hidden = !off;
    act.textContent = off ? `plays ${fmtMinutes(got)}` : '';
    const r = row.querySelector('input[type=range]');
    // spoken as one phrase: the target on its own is the number that is wrong
    if (r) r.setAttribute('aria-valuetext',
      minutesText(want) + (off ? `, plan gives ${minutesText(got)}` : ''));
  }
  /* #420: the targets add up exactly (`updateBudgetUI` says so), and only now,
     after a solve, is it known whether the plan used them as they are. */
  const msg = $('#budgetMsg');
  if (msg?.classList.contains('exact')) msg.textContent = anyOff ? RULES_CHANGED_ROWS : AS_THEY_ARE;
}

/* Whether the kids here are not all at one level: more than one distinct level. Order's line and the two below read it. */
const levelsDiffer = ids => tiersDiffer(ids, id => tierOfPlayer(byId(id)));

/* #569: the coach's first change to a list the app filled in makes it theirs. */
const mine = flag => { delete game()[flag]; };

/* #569 decision 8: the closers' window is one line, and its chips stay behind
   "Change when" for the rest of the visit, until the strategy changes. */
let windowOpen = false;
let windowFor = null;

/* One wording for a window of `n` stints: the chip's label and the summary line read it. */
const windowLabel = (n, shape) => `last ${fmtMinutes(n * shape.avg)} min`;

function closersEditor(g) {
  const c = g.constraints;
  const shape = stintShape(g);
  const ids = availIds(g);
  const wrap = el('div', 'closers');

  if (windowFor !== g.id) { windowFor = g.id; windowOpen = false; }
  const shown = Math.min(c.closing.stints, shape.count);
  if (!windowOpen) {
    // The line sits under the card, not in it: `.pgrp-f`'s inset is built for under a card, where it
    // lines up with the row's own text.
    const when = el('button', 'prow', 'Change when');
    when.type = 'button';
    when.onclick = () => { windowOpen = true; renderStrategy(); ($('#stratbody .chip.sel') || $('#stratbody .chip'))?.focus({ preventScroll: true }); };
    const grp = el('div', 'pgrp');
    grp.append(when);
    wrap.append(grp, el('p', 'pgrp-f', `The closing group plays the ${windowLabel(shown, shape)}.`));
  }

  const hd = el('div', 'pickhd');
  hd.append(el('span', 't', 'Closing window'));
  if (windowOpen) wrap.append(hd);

  const chips = el('div', 'chips');
  for (let n = 1; n <= Math.min(6, shape.count); n++) {
    const on = shown === n;
    const b = el('button', 'chip press' + (on ? ' sel' : ''), windowLabel(n, shape));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(on));
    b.onclick = () => { c.closing.stints = n; renderStrategy(); edit('closers'); };
    chips.append(b);
  }
  if (windowOpen) wrap.append(chips);

  wrap.append(pickFive(c.closing.players, (id, on) => {
    c.closing.players = on ? [...c.closing.players, id] : c.closing.players.filter(x => x !== id);
    mine('closersBuilt');
    renderStrategy(); edit('closers');
  }, { title: 'Who closes' }));
  // Said at the picker as well as in the issues list: this is the control that
  // is doing nothing, and the issues list is a scroll away on a phone. Not with
  // an empty roster though -- there is no plan of any kind to compare to, and
  // the timeline is already asking for players.
  if (!c.closing.players.length && availIds(g).length) {
    wrap.append(el('p', 'budget-msg', 'Until you pick someone, this plans exactly like Even.'));
  }
  if (g.closersBuilt) {
    wrap.append(el('p', 'pgrp-f', levelsDiffer(ids)
      ? 'Built for you: your best players close. Change anyone and the group is yours.'
      : 'Built for you. Change anyone and the group is yours.'));
  }
  return wrap;
}

/* The rebuild empties the sheet, so put its scroll back and refocus `target()`
   (found again after the rebuild), without scrolling (#645). */
function keepPlace(rebuild, target, reveal) {
  const body = document.getElementById('sheetPlanBody');
  const top = body.scrollTop;
  rebuild();
  body.scrollTop = top;
  const t = target?.();
  t?.focus({ preventScroll: true });
  if (reveal) t?.scrollIntoView({ block: 'nearest' });
}

function platoonEditor(g) {
  const c = g.constraints;
  const wrap = el('div');
  if (!c.units.length) c.units = [[]];

  c.units.forEach((unit, i) => {
    // The header sits on the sheet background above the card (decision 3),
    // so it is `grp`'s sibling, not its child.
    const hdr = el('div', 'pgrp-h', `Group ${i + 1}`);
    const grp = el('div', 'pgrp');
    const taken = new Set(c.units.filter((_, j) => j !== i).flat());
    grp.append(pickFive(unit, (id, on) => {
      c.units[i] = on ? [...c.units[i], id] : c.units[i].filter(x => x !== id);
      mine('unitsBuilt');
      keepPlace(() => { renderStrategy(); edit('units'); }, () =>
        document.querySelectorAll('#stratbody .pick')[i].querySelector(`[data-id="${id}"]`));
    }, { title: 'On the floor', taken }));
    if (c.units.length > 1) {
      // A `.prow` whose whole visible text says which unit it removes --
      // decision 5. `×`-only names read as "times, button" with nothing to
      // say which one it deletes (test/button-names.test.js's original case).
      const rm = el('button', 'prow prow-center prow-danger', `Remove group ${i + 1}`);
      rm.type = 'button';
      // #159: acts at once and offers Undo, the same shape as "Remove rule"
      // (rules.js's `removeRuleFlow`).
      rm.onclick = () => removeUnitFlow(i);
      grp.append(rm);
    }
    wrap.append(hdr, grp);
  });

  const add = el('button', 'prow');
  add.type = 'button';
  add.append(icon('plus', { size: '1rem', cls: 'prow-icon' }), el('span', 'prow-t', 'Add group'));
  add.id = 'addUnit';
  add.onclick = () => {
    c.units.push([]); mine('unitsBuilt');
    // the new group is drawn above this button: keep the place, but keep the button in view
    keepPlace(() => edit('unitCount'), () => document.getElementById('addUnit'), true);
  };
  wrap.append(add);
  if (g.unitsBuilt) {
    wrap.append(el('p', 'pgrp-f', c.units.length > 1 && levelsDiffer(c.units.flat())
      ? 'Built for you: your stronger players are split so each group has some. Change anyone and the groups are yours.'
      : 'Built for you in roster order. Change anyone and the groups are yours.'));
  }
  return wrap;
}

/* #545: the rotation order, one row per player in the game's order. Each row
   is the name and two 48px buttons (I3: a visible way to move, no drag), so
   it is the one list in the app with two controls in a row (C6). A move acts at
   once, and focus stays on the button that was pressed -- or on its partner
   when the row has reached an end and that button is off.

   #547: under the name, each kid's minutes this game from the open plan (a
   kid who is out shows their mark instead), the list says whose it is, and a
   list the coach set can be built again until the game starts. */
const minutesOfOrder = g => {
  const p = plans[state.activeGame];
  return p?.ok ? effectiveMinutes(g, p) : null;
};
const minutesLine = (g, id, mins) => (mins && !g.out.includes(id) && id in mins ? `${fmtMinutes(mins[id])} min` : '');
function orderEditor(g) {
  const list = effectiveOrder(g);
  const wrap = el('div');
  if (g.orderBuilt && !gameStarted(g.live)) wrap.append(...mixChoice(g));
  const grp = el('div', 'pgrp');
  const mins = minutesOfOrder(g);
  list.forEach((id, i) => {
    const name = byId(id).name;
    const row = el('div', 'prow orow');
    row.dataset.id = id;
    const who = el('div', 'ord-who');
    who.append(el('span', 'prow-t', name));
    if (g.out.includes(id)) who.append(el('span', 'ord-mark', (g.late || []).includes(id) ? 'Running late' : 'Out'));
    else {
      const min = minutesLine(g, id, mins);
      if (min) who.append(el('span', 'ord-min', min));
    }
    const body = el('div', 'ord-body');
    body.append(el('span', 'ord-n', String(i + 1)), who);
    const btns = el('div', 'ord-btns');
    for (const dir of [-1, 1]) {
      btns.append(moveButton(dir, name, i + dir < 0 || i + dir >= list.length, () => moveInOrder(id, dir)));
    }
    row.append(body, btns);
    grp.append(row);
  });
  wrap.append(grp);
  if (!g.orderBuilt && !gameStarted(g.live)) {
    const again = el('button', 'prow', 'Build it for me again');
    again.type = 'button';
    again.onclick = buildAgain;
    const acts = el('div', 'pgrp');
    acts.append(again);
    wrap.append(acts);
  }
  const who = tieBreakIsLevels() ? 'your best players' : 'the kids behind on minutes';
  const differ = levelsDiffer(list.filter(id => !g.out.includes(id)));
  const built = g.orderMix
    ? (differ
      ? 'Built for you: your stronger players are spread out so every five has some. Move anyone and the list is yours.'
      : 'Built for you: everyone is at the same level, so there is nothing to mix. Move anyone and the list is yours.')
    : `Built for you: ${who} get the spots that play the most. Move anyone and the list is yours.`;
  wrap.append(el('p', 'pgrp-f', `${g.orderBuilt ? built : 'You set this list.'} The first five start. Players who are out are skipped.`));
  return wrap;
}

/* #557: how the app builds its list. Two rows, one chosen; a tap sets or clears
   `g.orderMix`, `edit('orderBuild')` has the plan build the list again and
   draws this section at once, and focus is put back on the row that was
   tapped. No Undo: the other row is the way back. */
const MIX_GROUP = 'How to build the list';
function mixChoice(g) {
  const box = el('div', 'pgrp');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', MIX_GROUP);
  let tapped = 0;
  const choose = (mix, at) => () => {
    tapped = at;
    const now = game();
    if (mix) now.orderMix = true; else delete now.orderMix;
    edit('orderBuild');
  };
  // the section is already redrawn by the edit; only focus is left to put back, inside this group
  const paint = () => {
    document.querySelector(`#stratbody [aria-label="${MIX_GROUP}"]`)?.children[tapped]?.focus({ preventScroll: true });
  };
  paintChoiceRows(box, [
    [tieBreakIsLevels() ? 'Best players get the extra sub' : 'Kids behind on minutes get the extra sub', !g.orderMix, choose(false, 0)],
    ['Mix the fives', !!g.orderMix, choose(true, 1)],
  ], paint);
  return [el('div', 'pgrp-h', MIX_GROUP), box, el('p', 'pgrp-f', bestPlayersOffered() ? 'Set in Settings > Fine-tuning > Extra minutes go to.' : 'To give the extra sub to your best players, set levels on the Team page.')];
}

/* The refresh `undoable` runs on the tap and on Undo: the plan rebuilds the
   list, so the edit kind repaints this section after it, then focus goes to
   the first row's Move down. */
function focusFirstDown() {
  const first = document.querySelector('#stratbody .orow .obtn:last-child');
  if (first) first.focus();
}
function buildAgain() {
  undoable('Built the list for you.', () => buildOrderAgain(game()), () => { edit('orderBuild'); focusFirstDown(); });
}

/* After every plan (the `budget` painter): the app may have rebuilt the list
   under an open sheet. If the rows on screen no longer follow the list, the
   editor is drawn again, with focus kept on the same button when it is still
   there; otherwise the minutes are rewritten in place. */
export function refreshOrderList() {
  const g = game();
  const rows = [...document.querySelectorAll('#stratbody .orow')];
  if (!g || g.strategy !== 'order' || !rows.length) return;
  const list = effectiveOrder(g);
  if (rows.length !== list.length || list.some((id, i) => rows[i].dataset.id !== id)) {
    const had = document.activeElement?.closest('#stratbody') ? document.activeElement.getAttribute('aria-label') : null;
    renderStrategy();
    if (had) [...document.querySelectorAll('#stratbody .obtn')].find(b => b.getAttribute('aria-label') === had)?.focus();
    return;
  }
  const mins = minutesOfOrder(g);
  list.forEach((id, i) => {
    const who = rows[i].querySelector('.ord-who');
    let min = who.querySelector('.ord-min');
    const text = minutesLine(g, id, mins);
    if (text && !min) who.append(min = el('span', 'ord-min'));
    if (min && text) min.textContent = text;
    else if (min) min.remove();
  });
}

// `game()` is read at tap time, so a stale list is never the one swapped.
function moveInOrder(id, dir) {
  const g = game();
  const before = effectiveOrder(g).indexOf(id);
  if (!moveInOrderOf(g, id, dir)) return;
  const j = before + dir;
  renderStrategy();
  const row = document.querySelectorAll('#stratbody .orow')[j];
  const [up, down] = row.querySelectorAll('.obtn');
  const same = dir < 0 ? up : down;
  (same.disabled ? (dir < 0 ? down : up) : same).focus();
  edit('order');
}

// `game()` is read at tap time, not the `c` `platoonEditor` closed over, so a
// stale unit list is never spliced -- matches `removeRuleFlow`'s own `game()`
// read. The refresh repaints and calls `edit('unitCount')` on both the
// forward tap and the Undo; do not call `edit()` again after `undoable`
// returns, or it retires the toast this call just raised (same warning above
// `showUndo` in rules.js).
function removeUnitFlow(i) {
  // the Undo toast sits in the sheet and makes it taller, so keep the place after it is up
  keepPlace(() => undoable(`Removed group ${i + 1}.`,
    () => { const g = game(); g.constraints.units.splice(i, 1); delete g.unitsBuilt; },
    () => keepPlace(() => edit('unitCount'))));
}

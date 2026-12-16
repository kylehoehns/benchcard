/* Game mode.

   The card, full screen and live. Reality diverges from the plan -- foul
   trouble, a late arrival -- so a swap here overrides the plan for this
   stint (or the rest of the game) without re-solving underneath the coach.
   Overrides are stored per game, so leaving and coming back keeps them.

   Split out of app.js as its own seam. It owns `gmPick` / `gmScope` and the
   live-minutes maths, and it is the only thing that writes `game().live`.
   The one thing it cannot own is `render()`: the dispatcher still names the
   twelve view functions and stays in app.js until they are all modules, so
   app.js hands it in through `initGameMode` rather than gamemode.js importing
   back into app.js and making the graph circular. */
import { fmtClock, fmtMinutes, SIT_REFUSALS } from './engine.js';
import { callNames, distinctNames } from './roster.js';
import { swapIn, sheetUp, tick, enabled as fxOn } from './fx.js';
import { $, on, set, el, ctx2d } from './dom.js';
import { openTrap, closeTrap, openSheet, closeSheet, closeSheetNow } from './trap.js';
import { track } from './analytics.js';
import { validOvertime, DEFAULT_SETTINGS, OVERTIME_MAX } from './storage.js';
import { state, save, plans, colorOf, initials, game, gameLabel, byId, availIds, effectiveLineup, effectiveStints,
         resolveRestRelaxing, pinsNotice, pinsDroppedNotice, setAvailable, computeAll, benchOpen, setBenchOpen, addOvertime, resetRest } from './state.js';
import { EDITS } from './edit.js';
import { stage, stintIndex, playedStints, handStints, writeOverrides, resetFrom, openGame, step, finish, satIds, sitOut, finishedGame } from './live.js';

/* Set by initGameMode; see the note above on why this is injected. */
let render = () => {};
/* Called on the way out with whether the coach actually got to the end of the
   game. app.js uses it to decide whether to show the tip prompt; this module
   deliberately knows nothing about that. */
let onClose = () => {};
/* Injected like `render`, and for a reason of its own: toast.js imports
   `clearPick` from this module, so importing `undoable` back the other way
   would close the graph into a cycle.

   This used to arrive beside an injected `retireUndo`, because every mid-game
   edit that offered no undo of its own had to take the pending one down --
   a snapshot that predates the edit throws it away silently. Every mid-game
   edit now offers one, and `undoable` retires the previous offer by replacing
   it: there is one toast box and `actionToast` empties it before appending.
   So `retireUndo` had no caller left and came out with the last one. */
let undoable = (msg, mutate, refresh) => { mutate(); (refresh || render)(); };
let flash = () => {};

/* Screen wake lock, held only while bench mode is actually on screen -- a
   coach sets the phone on the bench for a whole timeout and it must not lock
   itself mid-horn. `navigator.wakeLock` is feature-detected, never sniffed by
   platform (D5): where it does not exist, or `request` rejects, these are
   both silent no-ops and bench mode is exactly what it was before this. */
let wakeLock = null;
const lockHeld = () => wakeLock && !wakeLock.released;
const releaseQuietly = (lock) => lock?.release().catch(() => {});

function keepAwake() {
  if (!navigator.wakeLock || lockHeld()) return;
  navigator.wakeLock.request('screen').then((s) => {
    /* The request is a round trip to the browser, and the coach can close
       bench mode -- or close and reopen it -- before it comes back. A grant
       for a screen nobody is looking at, or a second grant arriving while an
       earlier one from the same reopen race is already held, is released on
       arrival rather than stored, so a close-then-reopen that overlaps an
       in-flight request never ends up holding two. */
    if (!benchOpen() || lockHeld()) releaseQuietly(s);
    else wakeLock = s;
  }).catch(() => {});
}

function letSleep() {
  releaseQuietly(wakeLock);
  wakeLock = null;
}

/* Called once at startup from app.js's wiring block. */
export function initGameMode(renderFn, onCloseFn, toastFns) {
  render = renderFn;
  if (onCloseFn) onClose = onCloseFn;
  if (toastFns?.undoable) undoable = toastFns.undoable;
  if (toastFns?.flash) flash = toastFns.flash;
  $('.gm-body')?.addEventListener('pointerdown', gmSwipeDown);
  // wrapped, not passed bare: `on` assigns the handler straight to `onclick`,
  // so a bare `closeGameMode` reference would receive the click Event as its
  // new `isFinish` argument -- always truthy, so ✕ and Done would report a
  // finish every time.
  on('#gmClose', 'onclick', () => closeGameMode(false));
  on('#gmShowedBtn', 'onclick', () => { gmShowedOpen = !gmShowedOpen; renderGameMode(); });
  on('#gmDone', 'onclick', () => closeGameMode(false));   // phone-height twin of the top-left X
  on('#gmPrev', 'onclick', () => gmStep(-1));
  on('#gmNext2', 'onclick', () => gmStep(1));
  on('#gmFinish', 'onclick', gmFinish);
  on('#sheetOvertimeClose', 'onclick', () => closeSheet($('#sheetOvertime')));
  $('#overtimeMinutes').oninput = paintOvertimeConfirm;
  for (const b of document.querySelectorAll('#overtimeWho button')) b.onclick = () => paintOvertimeWho(b.dataset.who);
  on('#overtimeGo', 'onclick', () => {
    const minutes = overtimeAsked();
    if (!validOvertime(minutes)) return;
    const who = overtimeWho();
    closeSheetNow($('#sheetOvertime'));
    commitOvertime(minutes, who);
  });
  /* The browser drops the lock as soon as the tab is hidden -- there is no
     "keep this held in the background" option -- so returning to a visible
     tab with bench mode still on screen has to ask again. One listener for
     the module's whole life, not one per open, so it never stacks. */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && benchOpen()) keepAwake();
  });
}

let gmPick = null;      // player selected for a swap
let gmShowedOpen = false;  // #504: "Someone showed up?" is open (one bench-mode visit)
let gmScope = 'stint';  // 'stint' | 'rest'

/* #139 item 6: the one focus rule for bench mode -- a target that is not
 * there, hidden or disabled falls back to `#gmClose`, which is always
 * present and focusable while `#gamemode` is open. `target` may be an
 * element, a selector string, or null/undefined (nothing found upstream). */
function gmFocus(target) {
  const t = typeof target === 'string' ? $(target) : target;
  if (t && !t.hidden && !t.disabled && typeof t.focus === 'function') { t.focus(); return; }
  $('#gmClose')?.focus();
}

// #139 item 6: the selector for one player's own floor row, by id -- shared
// by every `gmFocus` call below that lands on a specific player rather than
// a fixed control.
const floorRowSel = id => `#gmFloor [data-pid="${CSS.escape(id)}"]`;

/* #139 item 6: "the first floor row" -- shared by `#gmReset`'s own action
 * (app.js) and by Undo on any bench-mode toast (below), both of which land
 * here per the spec. `gmFocus`'s own fallback covers "or `#gmClose` if the
 * floor has no buttons" -- there is nothing to find when nobody can swap. */
export function gmFocusFirstFloor() {
  gmFocus(document.querySelector('#gmFloor button.gm-p'));
}

/* #139 item 7: the last stint index `#gmLive` was written for -- so a
 * repaint that lands on the same stint (a pick, a swap, an ordinary
 * repaint) never rewrites it, only `gmStep` actually moving the stint does.
 * Primed to the opening stint by `openGameMode` (see there) so the open
 * itself does not count as a change; cleared on close per the spec so a
 * later reopen does not read stale text. */
let lastLiveStint = null;

/* #139 items 11/12: `#toasts` moves inside `#gamemode` while bench mode is
 * open (item 11) and back to where it lived on the page when it closes, so
 * a toast's live region is always a descendant of the open dialog. Kept as
 * the one node with the one id -- `liftToasts` (toast.js) still finds it by
 * `box.id === 'toasts'` and the trap's own Tab reach still includes it --
 * rather than a second host. Remembered as (parent, next sibling) rather
 * than assumed, so restoring it does not care what else moved on the page
 * meanwhile. */
let toastsHome = null;

function liftToastsIntoBench(gm) {
  const box = $('#toasts');
  if (!box) return;
  toastsHome = { parent: box.parentNode, next: box.nextSibling };
  gm.appendChild(box);
}

function restoreToastsHome() {
  if (!toastsHome) return;
  const box = $('#toasts');
  if (box) {
    if (toastsHome.next && toastsHome.next.parentNode === toastsHome.parent) {
      toastsHome.parent.insertBefore(box, toastsHome.next);
    } else {
      toastsHome.parent.appendChild(box);
    }
  }
  toastsHome = null;
}

const liveOf = g => (g.live ||= { at: 0, overrides: {} });
const effLineup = (p, g, i) => effectiveLineup(g, p, i);

/* upTo === null totals the whole game; a number totals the stints completed
   before it. On the bench the live question is "how much has this kid actually
   played", not what they will finish on. */
function liveMinutes(p, g, upTo = null) {
  const m = {};
  for (const id of availIds(g)) m[id] = 0;
  p.stints.forEach((s2, i) => {
    if (upTo != null && i >= upTo) return;
    for (const id of effLineup(p, g, i)) m[id] = (m[id] || 0) + s2.minutes;
  });
  return m;
}

/* The page behind bench mode is `inert` while it is open, so Chrome's
   accessibility tree (which ignores aria-modal) holds only bench mode and what
   opens over it: toasts, the shortcuts sheet, a confirm. (#storagewarn is inert
   too, on purpose: the tree holds only bench mode and the toast area.) */
function inertBehind(on) {
  for (const c of document.querySelectorAll('.app > :not(#gamemode, #toasts, dialog, [aria-modal="true"])')) c.inert = on;
}

export function openGameMode() {
  track('game_mode_opened');
  const p = plans[state.activeGame];
  if (!p || !p.ok) return;
  // grabbed before the action bar hides itself below -- hiding the focused
  // button blurs it, and by then there is nothing left to hand focus back to
  const trigger = document.activeElement;
  const g = game();
  const live = liveOf(g);
  /* A finished game starts over; an unfinished one picks up where it was.
   *
   * Holding the position is the point during a game -- close it to check
   * something at Q3 4:00 and you must not come back at Q1. #135: "finished"
   * is the coach tapping Finish game, not reaching the last stint -- a game
   * closed there without that tap is still part-played and reopens where it
   * was. `openGame` (live.js) decides both that and the clamp a shorter plan
   * can need (`at` left past its end), in the one place every `live.at` rule
   * lives. */
  openGame(p, live);
  // the write above reaches persisted state too, so it saves rather than
  // waiting for closeGameMode
  save();
  gmPick = null;
  gmShowedOpen = false;
  // #139 item 7: primed to the opening stint -- the first `renderGameMode`
  // call below sees no change and writes nothing, matching "not on open".
  lastLiveStint = stintIndex(p, live);
  const gm = $('#gamemode');
  gm.hidden = false;
  setBenchOpen(true);
  inertBehind(true);
  liftToastsIntoBench(gm);   // #139 item 11
  keepAwake();
  const ab0 = $('#actionbar'); if (ab0) ab0.hidden = true;
  // #34 decision 10: bench mode can also open straight off Today now, via
  // the resume bar -- hidden the same way #actionbar is, above.
  const rb0 = $('#resumeBar'); if (rb0) rb0.hidden = true;
  document.body.style.overflow = 'hidden';
  renderGameMode();
  enterGameMode(gm);
  openTrap(gm, closeGameMode, trigger);
}

/* Everything the coach is stepping away from. Deliberately not `.app`: game
   mode, the toasts and the confirm dialog all live inside it, so transforming
   it would take the overlay along and would also make every `position: fixed`
   child position against it instead of the viewport. */
function pageBehind() {
  // #34 decision 9: the resume bar can now open bench mode straight off
  // Today, so Today's own view joins the two screens `#abBench`/`#gmOpen`
  // already open it from.
  return ['.bar', '#view-games', '#view-team', '#view-today']
    .map(sel => document.querySelector(sel))
    .filter(n => n && !n.hidden && getComputedStyle(n).display !== 'none');
}

/* Belt and braces for the interrupted case. The recede reverts on its own when
   it ends -- it runs exactly as long as the rise, under an opaque panel by then
   -- but a coach who closes mid-animation would otherwise be handed a page
   still scaled to 93%, and a stray transform on `.bar` also breaks its
   stickiness. Cancelling is what undoes a WAAPI animation; clearing inline
   styles would not, because Motion never set any. */
function restorePage() {
  for (const n of pageBehind()) {
    for (const a of n.getAnimations()) a.cancel();
    n.style.transform = '';
    n.style.opacity = '';
  }
}

/* Every node the entry or an interrupted render may leave parked at opacity 0
   -- `:scope > *` plus the sections inside `.gm-body`. The sheet itself parks
   nothing, but `swapIn` and a half-finished close both can, and an invisible
   panel on the next open is the failure this sweeps up on the way out. */
const ENTRY_PARTS = ':scope > *, .gm-sec, #gmNext, #gmFloor .gm-p';

/* The entry transition: the sheet, and only the sheet.
 *
 * The whole view is driven up from the bottom edge while the page behind it
 * steps back -- the native modal idiom a coach already has muscle memory for,
 * and the one picked over a hard cut and a staged reveal after
 * running all three back to back on a phone.
 *
 * It measures nothing, which is the other half of why it won. The
 * shared-element grow it replaces asked the page where to start from and got
 * the wrong answer twice in production -- 0x0 against a folded card preview,
 * and `top: 855` against an 844px viewport when the coach beat the action
 * bar's own slide-in -- each time degrading to a plain CSS fade that is
 * indistinguishable from the animation not running at all. There is no origin
 * rect here to be wrong.
 *
 * The CSS `gmIn` keyframe is the fallback: it is what plays when `sheetUp`
 * declines under reduced motion, where the global reduced-motion rule
 * collapses it to an instant state change rather than a fast animation. It is
 * suppressed for the frames the JS owns, or the two fight over `transform`
 * and the overlay lands crooked. */
function enterGameMode(gm) {
  gm.style.animation = 'none';
  const ok = sheetUp(gm, { recede: pageBehind() });
  /* Armed even when the sheet declined and the CSS keyframe is playing --
     that fade is 260ms of unreadable panel and a tap should end it too. Under
     reduced motion there is nothing to finish and the sweep is a no-op. */
  if (!ok) gm.style.animation = '';
  armInterrupt(gm);
}

/* A tap during the entry ends it on the spot.
 *
 * The rule is that nothing may stand between the coach and the first
 * substitution, and the honest way to keep it is to let the animation be
 * dismissed rather than to keep shortening it. Finishing is not the same as
 * cancelling: none of these fill, so a finished animation lands on exactly
 * the state the page would have had a moment later -- including the receding
 * page reverting -- which means the interrupt has no separate end state to
 * get wrong. Capture, so it fires before the button under the thumb. */
function armInterrupt(gm) {
  const finish = e => {
    off();
    /* A sheet on its way up has not covered the top of the screen yet, so a
       tap that lands there is on the page the coach is leaving -- and acting
       on whatever happened to be under it is never what they meant. Swallow
       it, and the click that would follow, rather than letting the receding
       page take it. A tap inside the panel goes through untouched: that is
       the coach reaching the first substitution, which is the whole point. */
    if (e && !gm.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      const kill = ev => { ev.preventDefault(); ev.stopPropagation(); };
      addEventListener('click', kill, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', kill, true), 0);
    }
    /* Swept over three frames, not once. Motion creates its WAAPI animations
       on the frame *after* the call, so a tap fast enough to beat that -- and
       the first tap after a press is exactly that fast -- would find nothing
       to finish and then watch the transition start anyway. */
    sweep();
    requestAnimationFrame(() => { sweep(); requestAnimationFrame(sweep); });
  };
  const sweep = () => {
    const anims = [...gm.getAnimations({ subtree: true })];
    for (const n of pageBehind()) anims.push(...n.getAnimations());
    for (const a of anims) { try { a.finish(); } catch { a.cancel(); } }
  };
  const off = () => {
    document.removeEventListener('pointerdown', finish, true);
    clearTimeout(timer);
  };
  const timer = setTimeout(off, 900);
  document.addEventListener('pointerdown', finish, true);
}
/* `isFinish` is whether this close is the one Finish game makes, not whether
   the coach reached the last stint (#135: reaching it no longer means
   finished). The default (`false`) is what ✕ and Done pass; `gmFinish`
   passes `true`. */
function closeGameMode(isFinish = false) {
  const gmEl = $('#gamemode');
  // #139 item 11: back to where it lived on the page before `gmEl.hidden`
  // below takes effect -- a toast still up when Done is tapped stays visible
  // above the page, which a move made a moment later, after `hidden` hides
  // its then-parent too, would not.
  restoreToastsHome();
  inertBehind(false);
  // #139 item 7: cleared so a later reopen does not read stale text, and the
  // next open's own priming (see `openGameMode`) starts clean.
  set('#gmLive', 'textContent', '');
  lastLiveStint = null;
  /* The open transition parks the sections at opacity 0 and clears it when the
     animation finishes. Close before it finishes -- which is one impatient tap
     -- and that promise never resolves, so the inline zero survives and the
     next open is an empty panel. Clear it unconditionally on the way out. */
  for (const a of gmEl.getAnimations()) a.cancel();
  gmEl.style.transform = '';
  gmEl.style.opacity = '';
  for (const n of gmEl.querySelectorAll(ENTRY_PARTS)) {
    for (const a of n.getAnimations()) a.cancel();
    n.style.opacity = '';
    n.style.transform = '';
  }
  gmEl.hidden = true;
  setBenchOpen(false);
  letSleep();
  restorePage();
  const ab1 = $('#actionbar');
  if (ab1) ab1.hidden = state.view !== 'games' || !state.onboarded;
  document.body.style.overflow = '';
  gmPick = null;
  save();
  // #34 decision 10: `resume` repaints on close too -- its own hidden state
  // may have changed (this game may no longer be part-played, or another one
  // now is), and there is no manual `#resumeBar.hidden` line here the way
  // `#actionbar`'s is above, because `renderResumeBar` re-derives it fresh.
  // #123's Goal: 'tabs' repaints too -- it is what paints the game screen's
  // own #gameSub (renderTabs, teams-view.js), and closing a game whose stage
  // just changed (for example reaching the end) left it reading the old
  // passStatus word until the coach left Games and came back.
  //
  // Skipped on a finish (`isFinish`): `gmFinish` still has one write left to
  // make (`finish(live)`), and its `undoable` repaints this exact
  // set right after. Painting it here first would only paint the pre-finish
  // state a moment before that repaint replaces it -- a real computeAll, a
  // real save and six real section renders that nothing on screen ever
  // shows. One tap, one of each.
  if (!isFinish) render('cards', 'timeline', 'summary', 'gameview', 'resume', 'tabs', 'plan', 'issues');
  closeTrap($('#gamemode'));
  onClose(isFinish);
}

/* "Finish game", `#gmFinish`'s handler -- the last stint's replacement for
   Next, on a game the coach has not already finished. Closes the way ✕ and
   Done do (`closeGameMode`, passing `true` so `onClose` hears this was a
   finish, and so it holds back its own repaint -- see the comment there),
   then makes the one write as an `undoable`: `finish(live)` and
   nothing else -- `live.at` stays put on the last stint. The redo repaints
   the same set `closeGameMode` would have (#34 decision 10, #123's Goal):
   this write can change where the game stands too. `render` alone -- it
   saves on its own, same as every other `undoable` refresh in this file. */
function gmFinish() {
  const label = gameLabel(game(), state.activeGame);
  const live = liveOf(game());
  closeGameMode(true);
  undoable(`Marked ${label} finished.`, () => {
    finish(live);
  }, () => render('cards', 'timeline', 'summary', 'gameview', 'resume', 'tabs', 'plan', 'issues', 'sentence'));
}

/* #368: the overtime sheet. Prefilled with the length this team added last
   time; "Add overtime" stays off for anything but a whole 1-10. */
const overtimeAsked = () => {
  const text = $('#overtimeMinutes').value.trim();
  return /^\d+$/.test(text) ? Number(text) : NaN;
};

function paintOvertimeConfirm() {
  $('#overtimeGo').disabled = !validOvertime(overtimeAsked());
}

/* #369: who plays it. One option at a time, `.on` and `aria-pressed` as
   #stratseg does; the sheet opens on Next rotation every time. */
const overtimeWho = () => document.querySelector('#overtimeWho button.on')?.dataset.who || 'next';
/* #564: what the picked choice does, in words about the kids on the floor. */
const OVERTIME_WHO_NOTE = {
  next: 'Your plan carries on. Whoever is due on next goes on.',
  even: 'The kids with the fewest minutes so far play.',
  keep: 'The five on the floor now stay on.',
  strongest: 'Your strongest five play.',
};
function paintOvertimeWho(who) {
  for (const b of document.querySelectorAll('#overtimeWho button')) {
    const on = b.dataset.who === who;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  $('#overtimeWhoNote').textContent = OVERTIME_WHO_NOTE[who];
}

const overtimeRemembered = () => state.settings?.overtimeMinutes ?? DEFAULT_SETTINGS.overtimeMinutes;
function openOvertimeSheet(trigger) {
  $('#overtimeMinutes').value = String(overtimeRemembered());
  paintOvertimeWho('next');
  paintOvertimeConfirm();
  openSheet($('#sheetOvertime'), trigger);
}

/* "Add overtime": one `undoable`, so one Undo takes all of it back -- the
   overtime, the remembered length and the step onto its first stint. The sheet
   goes first and instantly (its caller's job): a toast raised while a sheet is
   open mounts inside it. */
function commitOvertime(minutes, who) {
  const g = game();
  const live = liveOf(g);
  let added = false;
  /* The message is read after the change, so it can say what happened: a plan
     that would not solve adds nothing, and a freeze that could not hold moved
     stints already played -- #134's notice is suppressed inside an `undoable`,
     so it is said here. */
  undoable(() => (added === 'rewritten' ? `Overtime added, ${minutes} min. Rotation changed.`
    : added ? `Overtime added, ${minutes} min.` : 'Overtime could not be added.'), () => {
    added = addOvertime(g, minutes, who);
    if (added) step(plans[state.activeGame], live, 1);
  }, () => {
    render('cards', 'timeline', 'summary', 'gameview', 'resume', 'tabs', 'plan', 'issues');
    renderGameMode();
    /* the button that opened the sheet is gone with the stint it was on */
    gmFocusFirstFloor();
  });
}

/* #138 item 1: the header's title (the stint's own stretch of clock) and
   subtitle (its place among the game's stints), pulled out as a pure
   function so the exact wording is a `node --test` case, not something only
   a browser smoke check can pin. */
export function benchHeaderText(row, i, total) {
  return {
    title: `${row.periodName || 'Q' + row.period} · ${fmtClock(row.startSec)} to ${fmtClock(row.endSec)}`,
    subtitle: `${i + 1} of ${total}`,
  };
}

/* #139 item 7: the stint-change live line -- `benchHeaderText`'s own
 * title/subtitle, joined the same way the header itself displays them
 * ("<title>, <subtitle>"), so `#gmLive` never rebuilds the "Q1 · …" wording
 * a second time. */
export function benchLiveText(row, i, total) {
  const { title, subtitle } = benchHeaderText(row, i, total);
  return `${title}, ${subtitle}`;
}

/* #139 item 9: a floor/bench row's accessible name. `player` carries
 * `.number` (falsy when the player has no jersey number -- `initials`'s two
 * letters are not read) and `.name` (already resolved through the existing
 * `pl.name || shorts[id]` fallback at the call site, not re-derived here).
 * `played`/`projected` go through the same `fmtMinutes` the visible digits
 * use, and `justOn` appends the same "just on" wording the `.tag` shows. */
export function rowLabel(player, played, projected, justOn) {
  const parts = [];
  if (player.number) parts.push(String(player.number));
  parts.push(player.name);
  parts.push(`${fmtMinutes(played)} of ${fmtMinutes(projected)} minutes`);
  let label = parts.join(', ');
  if (justOn) label += ', just on';
  return label;
}

/* #138 item 7: the bench label's idle sentence, shared by bench mode itself
   and onboarding.js's landing demo (item 12), which is built to look
   identical to it. One string, not two typed copies. */
export const BENCH_IDLE_LABEL = 'Bench · tap a player on the floor to swap';

/* #147 item 2: the swap toast's own wording, pulled out next to
   `benchHeaderText` for the same reason -- a `node --test` case, not only a
   browser smoke check, pins it. `inMin`/`outMin` are each player's projected
   minutes AFTER the swap (`liveMinutes(p, g)`, `applySwap`'s own closure);
   `inBefore`/`outBefore` are the same players' projected minutes before it,
   read only to decide whether the clause is worth printing -- if neither
   player's number actually moved, naming them again would be noise, not
   news. */
export function swapToastText(inName, outName, scope, inMin, outMin, inBefore, outBefore, replanned) {
  if (replanned) return `${inName} on for ${outName} for now. The rest of the game was re-planned to keep minutes even.`;
  const base = `${inName} on for ${outName} ${scope === 'rest' ? 'for the rest of the game' : 'for now'}.`;
  if (inMin === inBefore && outMin === outBefore) return base;
  return `${base} ${inName} now ends at ${fmtMinutes(inMin)} min, ${outName} at ${fmtMinutes(outMin)}.`;
}

/* #138 item 6: the Next change box's "at" string -- the period name is
   dropped when the next stint is still in the current one, and kept
   (including a period named like "OT" or "H1") when it is not. */
export function nextAt(row, nextRow) {
  const clock = fmtClock(nextRow.startSec);
  return nextRow.period === row.period ? clock : `${nextRow.periodName || 'Q' + nextRow.period} ${clock}`;
}

/* #138 items 6 and 12: the Next change box's two columns, Off and On --
   shared by bench mode itself and onboarding.js's landing demo (`benchFigure`),
   which is built to look identical (see its own comment). `nameOf(x)` returns
   `{ full, short }`; bench mode's own call passes the real/short-name pair
   `fitCallRows` needs to shrink a row that does not fit, and the demo passes
   the same string for both since it never shrinks. Each `nm` span starts on
   `full` -- exactly what an unconditional caller like the demo wants, and no
   different from what `fitCallRows` settles on before this ever paints, since
   it runs synchronously against the `rows` this also returns. */
export function buildNextCols(going, coming, nameOf) {
  const cols = el('div', 'gm-next-cols');
  const rows = [];
  for (const [cls, label, list] of [['off', 'Off', going], ['on', 'On', coming]]) {
    const c = el('div', 'gm-next-col ' + cls);
    c.append(el('span', 'gm-next-lb', label));
    for (const x of list) {
      const { full, short } = nameOf(x);
      const ns = el('span', 'nm', full);
      c.append(ns);
      rows.push([ns, full, short]);
    }
    cols.append(c);
  }
  return { cols, rows };
}

/* The next-sub block is the line the coach actually shouts, so it says real
   names -- the card's five-letter short names are a pocket-card constraint,
   not a screen one, and decoding "PRIY" mid-horn is work nobody needs. Three
   names in ~250px usually fit; when they do not, a wrapped call line is worse
   than a code, so the whole block drops back to the short names together
   rather than mixing the two. Measured on the shared canvas, like the pills
   and the card header. Each name is measured in its own span's font: the Off
   and On columns differ in weight, so one row's style would misjudge the other. */
function fitCallRows(rows) {
  if (!rows.length || !rows[0][0].isConnected) return;
  const w = (el, t) => {
    const cs = getComputedStyle(el);
    ctx2d.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return ctx2d.measureText(t).width + t.length * (parseFloat(cs.letterSpacing) || 0) + 1;
  };
  let fits = true;
  for (const [ns, call] of rows) {
    // last flex item on the row, so its left edge does not move with content
    const avail = ns.parentElement.getBoundingClientRect().right - ns.getBoundingClientRect().left;
    if (!(avail > 0)) return;                // not laid out yet: leave it alone
    if (w(ns, call) > avail) fits = false;
  }
  for (const [ns, call, short] of rows) ns.textContent = fits ? call : short;
  // A first paint before Inter arrives measures the fallback face; redo it once.
  if (document.fonts?.status !== 'loaded') {
    document.fonts?.ready.then(() => { if (rows[0][0].isConnected) fitCallRows(rows); });
  }
}

/* `keepFloor` is set by one caller: tapping a name on the floor to pick who
   comes off. That changes a SELECTION and nothing else -- the same five are
   out there before and after, with the same minutes beside them -- but the
   floor was rebuilt from scratch anyway, which replayed `swapIn`'s staggered
   slide across all five rows. Reported from a phone as the screen refreshing
   on every tap. So that one path toggles the classes on the rows already
   there and leaves the nodes alone. Everything else on the screen still
   repaints; none of it animates, so none of it shows. */
export function renderGameMode({ keepFloor = false } = {}) {
  const p = plans[state.activeGame];
  const g = game();
  if (!p || !p.ok) { closeGameMode(); return; }
  const live = liveOf(g);
  const i = stintIndex(p, live);
  const row = p.stints[i];
  const floor = effLineup(p, g, i);
  const played = liveMinutes(p, g, i);     // stints already completed
  const projected = liveMinutes(p, g);     // where they finish if the plan holds
  const shorts = p.shortNames;
  const calls = callNames(availIds(g).map(byId).filter(Boolean));
  // #138 finding 1: floor rows keep the bold, ink played number (.gm-p .mn's
  // own 700), but a bench row's played digit must not be -- `.gm-b .mn`
  // already sets 400, and a bare `<b>` wrapping the digit there would still
  // paint bold (the `b { font-weight: 700 }` rule targets it directly,
  // beating the class rule on its parent). So bench gets its own, plain-text
  // path, matching onboarding.js's mins().
  // #147 item 1: `justOn` appends the "just on" tag here, inline with the
  // minutes, rather than the caller appending it to `.nm` -- see the
  // `.gm-p .mn .tag` comment in app.css for why.
  const mtag = (id, bench = false, justOn = false, unit = false) => {
    const d = el('span', 'mn');
    d.setAttribute('aria-hidden', 'true');   // #139 item 9: read once, by `rowLabel`, below
    d.append(bench
      ? document.createTextNode(fmtMinutes(played[id] || 0))
      : el('b', null, fmtMinutes(played[id] || 0)));
    // #573: the first floor row says what the numbers are; the rest stay bare
    const proj = el('span', 'proj', ` / ${fmtMinutes(projected[id] || 0)}`);
    if (unit) proj.append(el('span', 'unit', ` ${'min'}`));
    d.append(proj);
    if (justOn) d.append(el('span', 'tag in', 'just on'));
    return d;
  };
  // #139 item 9: a row's avatar initials, hidden from the accessibility tree
  // -- shared by the floor and bench rows below, both of which pair it with
  // the one `.sr-only` label that is actually read.
  const avatarOf = pl => { const av = el('span', 'av', initials(pl)); av.setAttribute('aria-hidden', 'true'); return av; };
  // #139 item 9: the one `.sr-only` label a floor or bench row carries.
  const srLabel = (pl, id, justOn) => el('span', 'sr-only', rowLabel(pl, played[id] || 0, projected[id] || 0, justOn));

  const header = benchHeaderText(row, i, p.stints.length);
  set('#gmGame', 'textContent', header.title);
  set('#gmClock', 'textContent', header.subtitle);
  // #247: only a swap the coach made counts, and in a game underway only one
  // `clearRest` would actually clear -- what was played never goes back.
  const handed = handStints(live);
  /* #412: a sit stands as a fact, and a re-plan rewrites its stints as not by
     hand, so it keeps this the way back while the game is unfinished. */
  const sitStands = satIds(live).length > 0 && !finishedGame(live);
  set('#gmReset', 'hidden', !sitStands && !handed.some(k => k >= resetFrom(live)));
  // #139 item 7: written only when the stint actually changed since the last
  // write -- `benchLiveText` reuses `benchHeaderText`, never rebuilding the
  // "Q1 · …" wording a second time.
  if (i !== lastLiveStint) {
    lastLiveStint = i;
    set('#gmLive', 'textContent', benchLiveText(row, i, p.stints.length));
  }
  /* Counted against the plan, not off the key list: an override can be written
     with the same five the card already had (a re-solve often leaves a stint
     alone), and "1 stint no longer matches" would then be a lie. #415: a
     stint the re-plan rewrote after a hand swap counts too (it no longer
     matches the card because of that swap); a played stint the attendance
     freeze pinned BEFORE any swap does not, as #247 decision 10 had it. `#gmReset`
     stays on the key list on purpose -- it is the escape hatch, and offering it
     for a no-op edit costs nothing. */
  const firstHand = handed.length ? Math.min(...handed) : Infinity;
  const moved = Object.entries(live.overrides).filter(([k, five]) => {
    const s = p.stints[k];
    return Number(k) >= firstHand && s && [...five].sort().join() !== [...s.onFloor].sort().join();
  }).length;
  set('#gmMoved', 'hidden', !moved);
  set('#gmMoved', 'textContent', !moved ? ''
    : moved === 1 ? '1 stint no longer matches your printed card.'
      : `${moved} stints no longer match your printed card.`);

  // lightest first: the bench order answers "who should go in next"
  const bench = availIds(g).filter(id => !floor.includes(id))
    .sort((a, b) => (played[a] || 0) - (played[b] || 0) || (shorts[a] < shorts[b] ? -1 : 1));
  // With a five-player roster everyone available is already on the floor, so
  // there is no swap to make. Picking would open "Swap in for Ivy" over an
  // empty list -- a dead end. Same reason the bench is inert before a pick.
  const canSwap = bench.length > 0;
  if (!canSwap) gmPick = null;
  $('#gamemode').classList.toggle('swapping', !!gmPick);

  // on the floor
  const fl = $('#gmFloor');
  const prevFloor = i > 0 ? effLineup(p, g, i - 1) : null;
  /* A pick cannot change who is on the floor or what element each row is
     (`canSwap` follows the bench, which a pick does not touch), so the rows
     are still the right rows and only `.picked` moves. */
  if (keepFloor) {
    for (const b of fl.children) {
      const picked = b.dataset.pid === gmPick;
      b.classList.toggle('picked', picked);
      // #139 item 8: only on buttons -- `canSwap` is what made these buttons
      // rather than plain divs in the first place, and still is: a pick
      // cannot change the bench, which `canSwap` follows.
      if (canSwap) b.setAttribute('aria-pressed', String(picked));
    }
  } else {
    fl.textContent = '';
    for (const id of floor) {
      const pl = byId(id) || { name: shorts[id] };
      const justOn = !!(prevFloor && !prevFloor.includes(id));
      const b = el(canSwap ? 'button' : 'div', 'gm-p' + (canSwap ? ' press' : '') +
        (gmPick === id ? ' picked' : '') +
        (justOn ? ' fresh' : ''));
      b.style.setProperty('--c', colorOf(id));
      b.dataset.pid = id;      // how the `keepFloor` path finds this row again
      if (canSwap) b.setAttribute('aria-pressed', String(gmPick === id));   // #139 item 8
      const nameWrap = el('span', 'nm', pl.name || shorts[id]);
      nameWrap.setAttribute('aria-hidden', 'true');
      b.append(avatarOf(pl), nameWrap, mtag(id, false, justOn, id === floor[0]), srLabel(pl, id, justOn));
      if (canSwap) {
        b.type = 'button';
        b.onclick = () => {
          gmPick = gmPick === id ? null : id;
          renderGameMode({ keepFloor: true });
        };
      }
      fl.append(b);
    }
    swapIn(fl.querySelectorAll('.gm-p'));
  }

  // bench
  const lab = $('#gmBenchLab');
  lab.textContent = '';
  lab.className = 'gm-lab rowed';
  lab.append(document.createTextNode(gmPick
    ? `Bench · tap who goes on for ${calls[gmPick] || shorts[gmPick]}`
    : BENCH_IDLE_LABEL));
  if (gmPick) {
    // #147 item 3: the shared `.seg` (#141/PR #162), not a bespoke
    // `.gm-scope` look -- "For now" and "Takes their minutes" are a real choice,
    // marked with `.on` the same way every other `.seg` here does.
    const sc = el('div', 'seg');
    for (const [k, t] of [['stint', 'For now'], ['rest', 'Takes their minutes']]) {
      const on = gmScope === k;
      const b = el('button', 'press' + (on ? ' on' : ''), t);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));   // #139 item 8
      b.dataset.scope = k;   // #139 item 6: how the focus call below finds it again after the rebuild
      b.onclick = () => {
        gmScope = k;
        renderGameMode();
        gmFocus(document.querySelector(`#gmBenchLab button[data-scope="${k}"]`));
      };
      sc.append(b);
    }
    lab.append(sc);
    /* The third scope, and the only one that is an ACTION rather than a mode:
       the other two ask "how long does this swap last" and then wait for a
       name off the bench. This one answers the name itself, so there is
       nothing left to wait for and it fires on the tap.

       #147 item 3: a sibling AFTER the segmented control, not a third
       segment inside it -- plain `.btn` (a surface fill with a border), not
       `.primary` and not filled with the tint or `--accent`. The one filled
       button on this screen is ›/Finish game (C2); this one must not look
       more "selected" than whichever segment actually is. */
    const rb = el('button', 'press btn', 'Sits the rest of the game');
    rb.type = 'button';
    rb.onclick = () => sitRest(p, g, i, gmPick, calls[gmPick] || shorts[gmPick]);
    lab.append(rb);
  }

  const bx = $('#gmBench'); bx.textContent = '';
  /* No bench: hide the section outright rather than heading an empty list, and
     let the line under the floor carry it. `canSwap` is already false here, so
     nothing in the section is reachable anyway. */
  set('#gmBenchSec', 'hidden', !bench.length);
  set('#gmAllOn', 'hidden', bench.length > 0);
  for (const id of bench) {
    const pl = byId(id) || { name: shorts[id] };
    // Before a pick these are not buttons at all: a disabled button that looks
    // like the live one is a trap -- it swallows the tap and says nothing. So
    // render a plain list until swapping in is actually possible.
    const b = el(gmPick ? 'button' : 'div', 'gm-b' + (gmPick ? ' press' : ' inert'));
    b.style.setProperty('--c', colorOf(id));
    const nm = el('span', 'nm', pl.name || shorts[id]);
    nm.setAttribute('aria-hidden', 'true');
    b.append(avatarOf(pl), nm, mtag(id, true), srLabel(pl, id, false));
    if (gmPick) {
      b.type = 'button';
      b.onclick = () => { applySwap(p, g, i, gmPick, id,
        calls[gmPick] || shorts[gmPick], calls[id] || shorts[id]); };
    }
    bx.append(b);
  }

  // #504: Running late, at the top: only kids who were marked late, each with a
  // Here now. A name no longer on the roster is not shown, and nobody late
  // hides the section even when kids are Out.
  const lateIds = g.late;
  const late = lateIds.filter(byId);
  // Out and not late: not coming, so only a quiet row at the bottom offers them.
  const showed = g.out.filter(id => byId(id) && !lateIds.includes(id));
  const full = late.length || showed.length ? distinctNames(state.players) : {};
  const hereRow = (id, from = 'out') => hereNowRow(g, id, full[id] || shorts[id] || 'Unnamed', avatarOf, from);
  set('#gmOutSec', 'hidden', !late.length);
  const ox = $('#gmOut'); ox.textContent = '';
  for (const id of late) ox.append(hereRow(id));

  // #504: "Someone showed up?", below the bench -- the same Here now rows for a
  // kid who was Out and arrived anyway. Whether it is open outlives a repaint,
  // so Undo of a Here now from this list can focus the restored kid's button.
  set('#gmShowedSec', 'hidden', !showed.length);
  $('#gmShowedBtn').setAttribute('aria-expanded', String(gmShowedOpen));
  set('#gmShowed', 'hidden', !gmShowedOpen);
  const sx = $('#gmShowed'); sx.textContent = '';
  if (gmShowedOpen) for (const id of showed) sx.append(hereRow(id, 'showed'));

  // What changes, and exactly when. "Coming off / Going in" with no time on it
  // reads as ambiguous -- the next break is often mid-period, not the period
  // boundary the coach assumes.
  const nx = $('#gmNext'); nx.textContent = '';
  if (i + 1 < p.stints.length) {
    const nrow = p.stints[i + 1];
    const at = nextAt(row, nrow);
    const next = effLineup(p, g, i + 1);
    const going = floor.filter(x => !next.includes(x));
    const coming = next.filter(x => !floor.includes(x));

    nx.append(el('h3', 'gm-next-hd', going.length || coming.length ? `Next change at ${at}` : `Next break at ${at}`));
    if (!going.length && !coming.length) {
      nx.append(el('div', 'gm-next-none', 'Same five stay on.'));
    } else {
      const { cols, rows } = buildNextCols(going, coming, x => ({ full: calls[x] || shorts[x], short: shorts[x] }));
      nx.append(cols);
      fitCallRows(rows);
    }
  } else {
    nx.append(el('h3', 'gm-next-hd', 'Last stint'));
    nx.append(el('div', 'gm-next-none', 'Game ends at 0:00.'));
    // #368: a tied game goes on. Only a game still being played can; a finished
    // one has been marked, and getting it back is Undo's.
    if (stage(p, live) !== 'finished' && (game().overtime?.length || 0) < OVERTIME_MAX) {
      // #564: one tap adds the team's remembered length with Next rotation;
      // Change opens the sheet for the length and who plays. Undo is the way back.
      const row = el('div', 'gm-ot-row');
      const ot = el('button', 'btn press gm-ot', 'Tied? Add overtime');
      ot.type = 'button';
      ot.onclick = () => commitOvertime(overtimeRemembered(), 'next');
      const change = el('button', 'btn ghost press gm-ot-change');
      change.append(el('span', 'gm-ot-change-t', 'Change'));
      change.type = 'button';
      change.setAttribute('aria-label', 'Change overtime');
      change.onclick = () => openOvertimeSheet(change);
      row.append(ot, change);
      nx.append(row);
    }
  }

  // progress
  //
  // The strip is ~142px wide on a 390px phone and a dot cannot usefully go
  // below 12px, so it holds about 12 of them. An 8x20 game has 40 stints: drawn
  // one-per-stint they overflow both sides of a centered, overflow-hidden strip
  // and everything past ~stint 11 is clipped -- including the `.now` dot, which
  // is the one thing a coach is looking for down there. Past DOT_WINDOW stints
  // the strip windows around the current stint instead. The exact position is
  // never lost: the top bar already says "stint N of M", and the dots at a
  // truncated edge are dimmed so the window reads as a window.
  //
  // The dots are a PICTURE of where the game is, not a control. They were
  // buttons that jumped to a stint, and a dot is not a place a thumb can go:
  // measured in game mode on a 390px phone they are 17.8px wide with eight
  // stints and 11.9px with twelve, against the app's own touch floor (44px
  // when this was measured, 48px since #37), and the
  // strip is `flex: 1; min-width: 0` between two controls that are not -- so
  // at 150% text a dot is 2.4px and at 200% it is 4.7px. Twelve of them are
  // also twelve tab stops, each announcing "Stint 4 of 12" on the way past,
  // between Previous and Next -- which is the same journey in two presses.
  // Nothing is lost with the click: prev/next, the swipe and the keyboard all
  // still move the stint, `#gmGame` says "stint N of M" in words above, and
  // the strip is `aria-hidden` in index.html because that sentence is the
  // accessible version of this picture.
  const DOT_WINDOW = 12;
  const dots = $('#gmDots'); dots.textContent = '';
  const nStints = p.stints.length;
  const from = nStints <= DOT_WINDOW
    ? 0
    : Math.min(Math.max(i - (DOT_WINDOW >> 1), 0), nStints - DOT_WINDOW);
  const to = Math.min(from + DOT_WINDOW, nStints);
  for (let k = from; k < to; k++) {
    const edge = (k === from && from > 0) || (k === to - 1 && to < nStints);
    dots.append(el('div', 'gm-dot' + (k < i ? ' done' : k === i ? ' now' : '') + (edge ? ' edge' : '')));
  }
  set('#gmPrev', 'disabled', i === 0);
  const lastStint = i >= p.stints.length - 1;
  // #135: the last stint of a game the coach has not finished shows Finish
  // game where Next sits; `#gmNext2` stays `disabled` even while hidden, so
  // the swipe's edge check and the ArrowRight shortcut (both read
  // `#gmNext2`) still cannot advance past it or finish the game.
  set('#gmNext2', 'disabled', lastStint);
  const showFinish = lastStint && stage(p, live) !== 'finished';
  set('#gmNext2', 'hidden', showFinish);
  set('#gmFinish', 'hidden', !showFinish);
}

/* ---- swipe between stints -----------------------------------------------
 * `.gm-body` is `touch-action: pan-y`, so the browser keeps owning the
 * vertical scroll and every horizontal move lands here instead. Past 60px the
 * stint changes; at either end the drag rubber-bands, so the end of the game
 * is felt rather than guessed at. The prev/next buttons stay the primary
 * control -- the swipe drives them, so there is one code path for the move --
 * and a swipe that started on a player swallows the click it would fire. */
let swipe = null;

function gmSwipeDown(e) {
  if (e.button > 0 || swipe || !benchOpen()) return;
  swipe = { x0: e.clientX, y0: e.clientY, dx: 0, live: false, el: $('.gm-body') };
  addEventListener('pointermove', gmSwipeMove);
  addEventListener('pointerup', gmSwipeUp);
  addEventListener('pointercancel', gmSwipeUp);
}

function gmSwipeMove(e) {
  if (!swipe) return;
  const dx = e.clientX - swipe.x0, dy = e.clientY - swipe.y0;
  if (!swipe.live) {
    // axis lock: a mostly-vertical move is a scroll, and we get out of its way
    if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { gmSwipeOff(); return; }
    if (Math.abs(dx) < 10) return;
    swipe.live = true;
    swipe.el.style.transition = 'none';
    document.body.classList.add('gm-swiping');
  }
  const edge = (dx > 0 && $('#gmPrev').disabled) || (dx < 0 && $('#gmNext2').disabled);
  swipe.dx = edge ? dx * 0.28 : dx;
  swipe.el.style.transform = `translateX(${swipe.dx}px)`;
}

function gmSwipeUp() {
  const s = swipe;
  gmSwipeOff();
  if (!s || !s.live) return;
  const kill = ev => { ev.preventDefault(); ev.stopPropagation(); };
  addEventListener('click', kill, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', kill, true), 0);

  const btn = s.dx > 0 ? $('#gmPrev') : $('#gmNext2');
  if (Math.abs(s.dx) > 60 && btn && !btn.disabled) gmSlide(s.el, s.dx > 0 ? 1 : -1, btn);
  else gmSnapBack(s.el);
}

function gmSwipeOff() {
  removeEventListener('pointermove', gmSwipeMove);
  removeEventListener('pointerup', gmSwipeUp);
  removeEventListener('pointercancel', gmSwipeUp);
  document.body.classList.remove('gm-swiping');
  swipe = null;
}

function gmSnapBack(el) {
  el.style.transition = 'transform var(--t-fast) var(--ease)';
  el.style.transform = '';
  setTimeout(() => { el.style.transition = ''; }, 240);
}

/* Out the way it was pushed, then in from the other side. */
function gmSlide(el, dir, btn) {
  const done = () => { el.style.transition = ''; el.style.transform = ''; el.style.opacity = ''; el.scrollTop = 0; };
  if (!fxOn) { btn.click(); done(); return; }
  const d = Math.round(el.clientWidth * 0.3);
  el.style.transition = 'transform 120ms var(--ease), opacity 120ms var(--ease)';
  el.style.transform = `translateX(${dir * d}px)`;
  el.style.opacity = '0';
  setTimeout(() => {
    btn.click();                                  // re-renders at the new stint
    el.scrollTop = 0;
    el.style.transition = 'none';
    el.style.transform = `translateX(${-dir * d}px)`;
    void el.offsetWidth;                          // flush before reversing
    el.style.transition = 'transform var(--t) var(--ease), opacity var(--t) var(--ease)';
    el.style.transform = '';
    el.style.opacity = '';
    setTimeout(() => { el.style.transition = ''; }, 300);
  }, 125);
}

/* A swap is the mis-tap a gym actually produces -- the bench is a list of
   names a thumb wide, and the tap that lands is next to the one that was
   meant. It was the only mid-game edit with no way back: the fallback was
   `#gmReset` in the top-right corner, the worst one-handed reach on the
   screen, and it discards EVERY override rather than the one just made.

   Undo, not confirm, for the reason toast.js gives: a confirm asks before the
   coach can see the result, and here the result is the floor.

   The pending offer this used to `retireUndo()` -- "Back to the printed plan"
   is the one most likely to still be up -- is now retired by `undoable`
   itself. `showUndo` goes through `actionToast`, which empties the single
   toast box before appending, so installing this offer destroys the older one
   in the same synchronous turn; and the snapshot below is cloned BEFORE the
   swap and therefore AFTER whatever that offer did, so it takes back this
   swap and nothing else. That is the same invariant `retireUndo` protected,
   satisfied directly rather than by clearing the field first.

   Undo stays one level deep, as everywhere else in the app. */
function applySwap(p, g, i, outId, inId, outName, inName) {
  const last = gmScope === 'rest' ? p.stints.length - 1 : i;
  const scope = gmScope;
  // Read before `mutate` runs, so the toast can tell whether the swap moved
  // either player's projected minutes at all (`swapToastText`'s no-change
  // path) -- the "after" read happens inside the message function itself,
  // per `undoable`'s own contract: `message` runs after `mutate`, which is
  // how the post-swap minutes get into the toast without re-solving twice.
  const before = liveMinutes(p, g);
  let replanned = false;
  let letGo = '';
  tick();
  undoable(
    () => {
      const after = liveMinutes(p, g);
      return swapToastText(inName, outName, scope, after[inId], after[outId], before[inId], before[outId], replanned) + letGo;
    },
    () => {
      const live = liveOf(g);
      const swaps = {};
      for (let k = i; k <= last; k++) {
        const cur = effLineup(p, g, k);
        if (!cur.includes(outId) || cur.includes(inId)) continue;
        swaps[k] = cur.map(x => (x === outId ? inId : x));
      }
      writeOverrides(live, swaps, true);
      /* #247: a one-stint swap moves minutes from one kid to another for good
         unless the rest of the game is re-planned around it. `resolveRest`
         settles up against what the floor actually showed, swap included, and
         the write below is in this same `undoable`, so one Undo reverts both.
         A refusal (Platoon, an infeasible rest) keeps the swap
         alone, as before. */
      if (scope === 'stint') {
        const r = resolveRestRelaxing(g, p, i + 1);
        if (r.ok) {
          // #415: told apart from a re-plan that left every later stint alone.
          replanned = Object.entries(r.overrides).some(([k, five]) =>
            [...five].sort().join() !== [...effLineup(p, g, Number(k))].sort().join());
          writeOverrides(live, r.overrides, false);
          // #437: a kid the re-plan stopped holding to a stint is told, as in a re-plan.
          letGo = pinsDroppedNotice(r.pinsDropped);
        }
      }
      gmPick = null;
    },
    (undoing) => {
      save();
      renderGameMode();
      // #139 item 6: the redo lands on the incoming player's own floor row;
      // Undo on this toast lands on the first floor row, the same as `#gmReset`.
      if (undoing) gmFocusFirstFloor();
      else gmFocus(floorRowSel(inId));
    });
}

/* The rule a failed re-solve broke, in the coach's words rather than the
   solver's. The engine's own `message` is not reused here even though it is
   already user-facing copy: every one of those sentences is written about a
   WHOLE game ("the game is only 12 minutes long"), and inside a suffix solve
   its numbers are the remainder's, so pasting it into a mid-game toast would
   say something false with a true number. The clause below names the rule
   using the label its chip carries in `rules.js` KINDS, and the toast supplies
   the "for the rest" framing once.

   Codes with no clause fall back to the generic sentence, which is what
   shipped in slice 1 -- `test/sit-rules.test.js` reads every `err(` code out
   of `engine.js` and fails a new one that is neither mapped nor listed there
   as deliberately unmapped. */
const SIT_RULES = {
  MIN_EXCEEDS_GAME: 'a Plays at least minimum no longer fits in what is left',
  MIN_ABOVE_CAP: 'a Plays at least minimum is set above its own Plays at most maximum',
  MINS_UNSATISFIABLE: 'the Plays at least minimums add up to more than the rest of the game',
  CAPS_UNSATISFIABLE: 'the Plays at most maximums do not cover the rest of the game',
  FORCED_OVER_CAP: 'a Plays at most maximum will not cover the Starts the last period rule',
  PINS_OVER_CAP: 'a Plays at most maximum will not cover the stints a player is fixed to',
  PAIR_AVOID_CONFLICT: 'a pair is set to both Together and Apart',
  PAIR_CHAIN_APART: 'two players set Apart are tied together by Always together rules',
  AVOID_IMPOSSIBLE: 'the Apart rules cannot all be met with who is left',
  CLOSERS_AVOID: 'two players set to close are also set Apart',
  FORCED_GROUP_AVOID: 'two players fixed to the same stint are set Apart',
  KEEPON_UNSATISFIABLE: 'a One of these on group cannot be covered without them',
  FORCED_GROUP_KEEPON: 'a fixed stint leaves a One of these on group uncovered',
  CLOSERS_TOO_MANY: 'more players are set to close than fit on the floor',
  FORCED_GROUP_TOO_BIG: 'more players are fixed to one stint than fit on the floor',
  FULL_PERIODS_TOO_MANY: 'the whole periods everyone owes no longer fit in what is left',
  NOT_ENOUGH_PLAYERS: 'fewer than five players would be left available',
};

/* Sit this player for the rest of the game and let the solver decide who
   covers, honouring what everyone has already played.

   `Rest of game` beside it is DELIBERATELY LEFT ALONE and still hands every
   remaining stint to one named kid: there, the coach named them. That is an
   instruction, not an unfairness the app imposed, and it is the only way to
   say "Jordan takes Aiden's minutes". This button is the answer when the
   coach has no opinion about who -- which is the case the feature exists for.

   Undo, not confirm. `confirmAction` has exactly one caller in this app
   (removing a team) and toast.js says why: "A confirm asks at the wrong
   moment -- before you can see the result." A coach cannot tell whether
   sitting Aiden was right until the rest of the game has rebalanced.

   The write is `live.overrides[k..n-1]` and nothing else, so stints already
   played are untouched, `effectiveMinutes` cannot fork, and the rotation
   stamp drops the whole thing if the plan moves underneath it -- the same
   contract every hand swap already has. */
function sitRest(p, g, i, outId, name) {
  const r = resolveRestRelaxing(g, p, i, [outId]);
  if (!r.ok) {
    gmPick = null;
    renderGameMode();
    // #139 item 6: refused -- back on the row that was picked, `outId`'s own.
    gmFocus(floorRowSel(outId));
    const rule = SIT_RULES[(r.issues || []).find(x => x.severity === 'error')?.code];
    flash(SIT_REFUSALS[r.reason] || (rule
      ? `Sitting ${name} leaves no plan for the rest: ${rule}.`
      : `Sitting ${name} for the rest would break one of your rules.`));
    return;
  }
  // #139 item 6: read before the override below is written, so the floor a
  // moment from now can be compared against the floor as it stood the
  // instant the coach tapped -- the difference is the one seat that changed.
  const oldFloor = effLineup(p, g, i);
  tick();
  undoable(`${name} sits for the rest. The others share those minutes.${pinsDroppedNotice(r.pinsDropped)}`, () => {
    const live = liveOf(g);
    writeOverrides(live, r.overrides, true);
    sitOut(live, outId);
    gmPick = null;
  }, (undoing) => {
    save();
    renderGameMode();
    // #139 item 6: Undo on this toast lands on the first floor row, the same
    // as `#gmReset`; the redo lands on whoever now fills the seat `outId`
    // left -- the one id in the new floor that was not in the old one.
    if (undoing) { gmFocusFirstFloor(); return; }
    const newFloor = effLineup(p, g, i);
    const filled = newFloor.find(x => !oldFloor.includes(x));
    gmFocus(filled ? floorRowSel(filled) : null);
  });
}

/* #383: one Here now row, the same for Running late at the top and Someone
   showed up? at the bottom -- both call `hereNow`, there is no second arrival path. */
function hereNowRow(g, id, shown, avatarOf, from) {
  const b = el('div', 'gm-b');
  b.style.setProperty('--c', colorOf(id));
  const nm = el('span', 'nm', shown);
  // not `el(.., 'Here now')`: feature-keys.mjs reads that shape as a bench scope
  const go = el('button', 'press btn');
  go.textContent = 'Here now';
  go.type = 'button';
  go.dataset.pid = id;   // how focus finds this row's button again
  go.setAttribute('aria-label', `Here now, ${shown}`);
  // the arriving player is in the set the call names are made from
  go.onclick = () => hereNow(g, id, shown, from);
  b.append(avatarOf(byId(id)), nm, go);
  return b;
}

/* #383: a late arrival, from bench mode. `setAvailable` records the arrival
   and `render` re-plans from the next stint, the way Who's here does -- the
   stint on the floor does not change. One `undoable`, so one toast and one
   Undo. Focus goes to the next Here now, else the first floor row; Undo lands
   on the restored player's own button. */
function hereNow(g, id, shown, from) {
  tick();
  // the Here now buttons of the list this tap came from, in order, read before the repaint
  const listSel = from === 'showed' ? '#gmShowed' : '#gmOut';
  const siblings = [...document.querySelectorAll(`${listSel} button[data-pid]`)].map(b => b.dataset.pid);
  const pos = siblings.indexOf(id);
  let rewritten = false;
  let name = shown;
  let told = '';
  /* The message is read after the change: #134's "Rotation changed" notice is
     suppressed inside an `undoable`, so a freeze that could not hold (Platoon,
     an infeasible rule) says so here, as Add overtime does. */
  undoable(() => `${name} is here.${rewritten ? ' Rotation changed.' : ''}${told}`, () => {
    /* Stepping through stints in bench mode never re-plans, so the plan the
       coach is looking at has not been "seen" by `syncOverrides` yet, and the
       re-plan below would then adopt the new rotation outright instead of
       freezing the stints already played. Settling it first is what leaving
       bench mode (a full `render`) does before Who's here can be opened. */
    computeAll();
    const at = playedStints(g.live);
    const played = () => (plans[state.activeGame]?.ok ? effectiveStints(g, plans[state.activeGame]).slice(0, at + 1).map(x => x.onFloor.join()) : []);
    const was = played();
    setAvailable(g, id, true);
    computeAll();
    const now = played();
    /* #437: read here, before the repaint below would raise it as a toast of
       its own that this one then replaces. */
    told = pinsNotice(g.id);
    rewritten = was.some((five, k) => five !== now[k]);
    // the call name is made from the set that now includes the arrival
    name = callNames(availIds(g).map(byId).filter(Boolean))[id] || shown;
    gmPick = null;
  }, (undoing) => {
    render(...EDITS.availability.keys);
    // the coach may have closed the list since; its rows are not built while closed
    if (undoing && from === 'showed') gmShowedOpen = true;
    renderGameMode();
    if (undoing) gmFocus(`#gmOut button[data-pid="${CSS.escape(id)}"], #gmShowed button[data-pid="${CSS.escape(id)}"]`);
    else {
      const rest = siblings.filter(x => x !== id);
      const next = rest[Math.min(pos, rest.length - 1)];
      if (next) gmFocus(`${listSel} button[data-pid="${CSS.escape(next)}"]`);
      else gmFocusFirstFloor();
    }
  });
}

/* The stint nav, shared by the prev/next buttons, the swipe and the keyboard.
   `live.at` is persisted, so every move through the game saves. */
function gmStep(d) {
  const p = plans[state.activeGame];
  if (!p) return;
  const l = liveOf(game());
  // #139 item 6: the control that made this move -- read before the repaint
  // below can hide or disable it.
  const srcBtn = $(d > 0 ? '#gmNext2' : '#gmPrev');
  // only when the stint actually moved -- a tick at the last stint would say
  // "done" when nothing happened
  if (step(p, l, d)) tick();
  gmPick = null;
  save();
  renderGameMode();
  /* #139 item 6: `#gmPrev`/`#gmNext2`/`#gmFinish` are static nodes `set()`
     only ever toggles, so the browser keeps focus on `srcBtn` for free
     everywhere it stays visible and enabled -- only the two edges where it
     comes out of the repaint hidden or disabled need a hand-off to the one
     other control still usable there. */
  if (srcBtn && srcBtn.hidden) gmFocus('#gmFinish');
  else if (srcBtn && srcBtn.disabled) gmFocus(d > 0 ? '#gmPrev' : '#gmNext2');
}

/* Back to the printed plan. The caller wraps this in `undoable`, so it only
   mutates -- the repaint is the caller's second argument. */
export function clearOverrides() {
  // an overtime the coach chose the five for goes back to that choice, not the plan's
  resetRest(game());
  gmPick = null;
}

/* An undo can restore a state whose plan no longer has the picked player on
   the floor, so the toast drops the pick rather than leaving a stale one. */
export function clearPick() {
  gmPick = null;
}

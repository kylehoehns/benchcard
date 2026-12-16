/* The Coach driver for scenario tests (the BDD pilot): the app as a coach
 * uses it, in real Chrome, through what is on screen. A scenario says what a
 * coach does -- `tap('Paste a list')`, `type('12 Maya Webb')` -- and reads
 * back what a coach sees -- `rosterNames()`, `toast()`. Nothing here imports
 * app code or reads `state`; if a coach cannot see it, a scenario cannot
 * assert it.
 *
 * Taps are real CDP mouse events at the control's center, after a hit test:
 * a control that is covered, off screen or inside a closed sheet fails the
 * tap by name instead of being clicked through `.click()`, which would not
 * notice. Typing is `Input.insertText`, so the app's own `input` handlers
 * run as they do for a coach.
 *
 * Built on the smoke harness rather than beside it -- `launch`/`cdp`
 * (chrome.mjs), `land` (page-state.mjs), the pinned clock, `quiet` --
 * so a page here boots exactly the way a smoke row's does.
 *
 * A plain file straight in test/, not test/helpers/: see state-fixture.js on
 * why `node --test`'s glob makes a subdirectory unsafe for an export-only
 * module. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '../scripts/serve.mjs';
import { launch, cdp, closeChrome, hasChrome } from '../scripts/smoke/chrome.mjs';
import { evalIn, quiet, setVisibility, screenReadyExpr, FAST_PLAYBACK_RATE, TIMER_TRACKER } from '../scripts/smoke/dom.mjs';
import { land, RELOAD_FLAG } from '../scripts/smoke/page-state.mjs';
import { buildClockScript, SMOKE_CLOCK } from '../scripts/smoke/clock.mjs';
import { RICH, TODAY_GAME_READY, GAMES_VIEW_READY, WELCOME_LANDING } from '../scripts/smoke/fixtures.mjs';
import { SAMPLE_PLAYERS, SAMPLE_TEAM, withSecondTeam } from '../scripts/smoke/fixtures.mjs';
import { WAITING_WORKER, TAKEOVER } from '../scripts/smoke/waiting-worker.mjs';
import { PRINT_SPY, HOME_SCREEN_APP } from '../scripts/smoke/page-spies.mjs';

export { hasChrome };

/* RICH's team, settings and games, with the roster swapped for `players`
 * (names, or `{ name, number }`) and the Team screen showing. The season is
 * emptied so no filed minutes point at a player who is not there. */
export function teamWith(players = []) {
  const [team] = RICH.teams;
  return {
    ...RICH, view: 'team',
    teams: [{
      ...team,
      players: players.map((p, i) => {
        const { name, number = '' } = typeof p === 'string' ? { name: p } : p;
        return { id: `p${i}`, name, number, tier: 3 };
      }),
      days: team.days.map(d => ({ ...d, games: d.games.map(g => ({ ...g, out: [] })) })),
      season: { games: [] },
    }],
  };
}

/* The roles a coach can tap or type into. Controls are found through
 * Chrome's own accessibility tree (CDP `Accessibility.getFullAXTree`), so a
 * control's name is exactly what a screen reader announces -- aria-label,
 * <label>, text, with aria-hidden parts left out -- and anything a coach
 * cannot reach (a closed sheet, `hidden`, the page behind a modal) is left
 * out. */
const ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio',
  'switch', 'tab', 'menuitem', 'slider', 'spinbutton', 'option']);

/* RICH's team with its first game day set to the pinned clock's date, so
 * Today opens on the Hawks (9:00 AM) and Ravens (11:30 AM) games, and an
 * empty season so a filed game is the only one there. */
export function gameDay() {
  const [team] = RICH.teams;
  const { y, m, d } = SMOKE_CLOCK;
  const date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { ...RICH, view: 'today', teams: [{ ...team, days: [{ ...team.days[0], date }], season: { games: [] } }] };
}

/* RICH's team with its first game day set to the pinned clock's date, as
 * `gameDay()` has it, but keeping RICH's own three filed games: a season
 * already under way when the coach plans today's game. */
export function midSeason() {
  const [team] = RICH.teams;
  const [day] = gameDay().teams[0].days;
  return { ...RICH, view: 'today', teams: [{ ...team, days: [day] }] };
}

/* A phone's share sheet: keeps the link it is given and resolves. Headless
 * Chrome has no `navigator.share` on every OS, so without this Hand off's
 * button would read `Share link` on one machine and `Copy link` on another. */
const SHARE_SHEET = `Object.defineProperty(navigator, 'share', { configurable: true,
  value: data => { window.__sharedLink = data.url; return Promise.resolve(); } })`;

/* #326: which screens fade in from transparent. Decided at `animationstart`
 * from the entrance keyframe's starting opacity, resolved for this element
 * (`--fade-from` is 1 on the first screen), because Chrome does not count text
 * that fades in as a paint, which is how a fading first screen hid itself from
 * FCP and LCP. Not from the live opacity: on a slow runner the sped-up
 * animation can be finished by the time the handler runs (#375). Only the
 * entrance keyframes count: a loading pulse inside a screen is not the screen
 * fading in. */
const FADE_WATCH = `window.__fades = [];
  const fadeFrom = (name, el) => {
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (r.type !== CSSRule.KEYFRAMES_RULE || r.name !== name) continue;
        const v = r.findRule('0%')?.style.opacity;
        const m = v && v.match(/^var\\((--[\\w-]+)\\s*(?:,\\s*([^)]*))?\\)$/);
        return m ? (getComputedStyle(el).getPropertyValue(m[1]) || m[2]) : v;
      }
    }
  };
  document.addEventListener('animationstart', e => {
    if (!['viewIn', 'welMark', 'rise'].includes(e.animationName)) return;
    const from = fadeFrom(e.animationName, e.target);
    if (!(from != null && from !== '' && Number(from) < 1)) return;
    const view = e.target.closest('.view');
    if (view && !window.__fades.includes(view.id)) window.__fades.push(view.id);
  }, true);`;

/* A beacon that records and still sends: each `navigator.sendBeacon(url,
 * body)` notes the url and the parsed JSON body, as `sentEvents()` reads them
 * back, then calls the browser's own sendBeacon and returns its result, so no
 * scenario sees a different beacon than a coach's browser has. The product
 * events (`/e`) go through it; the local server would answer 204 either way. */
const BEACON_SPY = `window.__beacons = [];
  const realBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
  navigator.sendBeacon = (url, body) => {
    let data = null;
    try { data = JSON.parse(body); } catch {}
    window.__beacons.push({ url, data });
    return realBeacon ? realBeacon(url, body) : true;
  };`;

/* How a toast's message reads: its buttons and links removed, whitespace
 * collapsed. One expression, a function of the toast element, shared by
 * `toast()` and the log below so the two cannot read a toast differently. */
const TOAST_TEXT = `(t => {
  const c = t.cloneNode(true); c.querySelectorAll('button, a').forEach(b => b.remove());
  return c.innerText.replace(/\\s+/g, ' ').trim();
})`;

/* A log of every toast as it is added to the page, newest last, as
 * `lastToast()` reads it back. The app appends the message before it inserts
 * the toast, so the text is there when the observer runs. Toasts mount in
 * #toasts or inside an open dialog's .bsheet-toasts, so it watches the whole
 * document. Per document: a page load starts it empty. */
const TOAST_LOG = `window.__toasts = [];
  const toastText = ${TOAST_TEXT};
  new MutationObserver(records => {
    for (const r of records) for (const n of r.addedNodes) {
      if (n.nodeType !== 1) continue;
      const found = n.matches('.toast') ? [n] : [...n.querySelectorAll('.toast')];
      for (const t of found) window.__toasts.push(toastText(t));
    }
  }).observe(document, { childList: true, subtree: true });`;

const KEY_CODES = { Escape: 27, Tab: 9, Enter: 13 };

export class Coach {
  static async open() {
    const server = await serve();
    const origin = `http://127.0.0.1:${server.address().port}`;
    /* #316: port 0 lets Chrome pick a free port; `launch` reads it back from
       DevToolsActivePort. A failed launch used to leave the server open and
       the process hanging. */
    let launched, c, clock;
    const errors = [];
    try {
      launched = await launch(0, !!process.env.HEADFUL);
      c = cdp(launched.ws);
      await c.ready;
      c.on('Runtime.exceptionThrown', p => errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text));
      c.on('Runtime.consoleAPICalled', p => {
        if (p.type === 'error') errors.push(p.args.map(a => a.value ?? a.description).join(' '));
      });
      await c.send('Runtime.enable');
      await c.send('DOM.enable');
      await c.send('Accessibility.enable');
      await c.send('Page.enable');
      await c.send('Animation.setPlaybackRate', { playbackRate: FAST_PLAYBACK_RATE });
      ({ identifier: clock } = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: buildClockScript(SMOKE_CLOCK) }));
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source: TIMER_TRACKER });
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source: SHARE_SHEET });
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source: FADE_WATCH });
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PRINT_SPY });
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source: BEACON_SPY });
      await c.send('Page.addScriptToEvaluateOnNewDocument', { source: TOAST_LOG });
    } catch (err) {
      c?.close();
      if (launched) await closeChrome(launched.proc, launched.dir);
      server.close();
      throw err;
    }
    return new Coach({ c, origin, server, proc: launched.proc, dir: launched.dir, errors, clock });
  }

  constructor(s) {
    Object.assign(this, s);
    this.navigationCount = 0;
    s.c.on('Page.frameNavigated', p => { if (!p.frame.parentId) this.navigationCount++; });
  }

  async close() {
    await closeChrome(this.proc, this.dir);
    this.server.close();
  }

  /* ---- arriving ---- */

  /** Open the app on the Team screen with this roster already saved. */
  async onTeamScreen(players = []) {
    this.errors.length = 0;
    await land(this.c, this.origin, { record: teamWith(players), ready: screenReadyExpr('view-team') });
  }

  /** Open `url` ('/?try=7') on this same phone, its saved record kept, on the Team screen. */
  openAt(url) { return this.#navigate(url, { record: 'kept', ready: screenReadyExpr('view-team') }); }

  /** Open `url` on a device with nothing saved, and wait for the plan the sample team lands on. */
  openFreshAt(url) { return this.#navigate(url, { record: 'wiped' }); }

  async #navigate(url, opts) {
    const u = new URL(url, this.origin);
    this.errors.length = 0;
    await this.c.send('Page.navigate', { url: 'about:blank' });
    await land(this.c, this.origin, { ...opts, page: u.pathname, query: u.search });
  }

  /** The address bar's path, query and hash, as the coach would read it. */
  address() { return evalIn(this.c, 'location.pathname + location.search + location.hash'); }

  /** Close the tab and come back: whatever survives is what was saved. */
  async comeBackLater() {
    await land(this.c, this.origin, { record: 'kept', ready: screenReadyExpr('view-team') });
  }

  /** Open the app on Today, game day, with two games planned. */
  async onGameDay() {
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    await land(this.c, this.origin, { record: gameDay(), ready: TODAY_GAME_READY });
  }

  /** Open the app on Today, game day, with a season of three games already filed. */
  async onGameDayMidSeason() {
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    await land(this.c, this.origin, { record: midSeason(), ready: TODAY_GAME_READY });
  }

  /** Open the app on the sample team with these past days saved (and, with `otherTeamDays`, a
      second team holding those), at the phone's clock `pin` ({ y, m, d, h }). A day is `{ date, games: [{ label, started }] }`; a game that is
      `started` has its first stints played, any other was only planned. Lands on Today. */
  async onPastDays(pin, days, { otherTeamDays } = {}) {
    const record = JSON.parse(JSON.stringify(SAMPLE_TEAM));
    const day = (d, n) => ({
      name: '', date: d.date,
      games: d.games.map((g, i) => ({
        id: `g${n}${i}`, label: g.label, tipoff: '', periods: 4, periodMinutes: 8, granMode: 'everyN', granValue: 4,
        out: [], strategy: 'balanced', seed: 100 + n * 10 + i,
        ...(g.started ? { live: { at: 2, overrides: {} } } : {}),
      })),
    });
    record.teams[0].days = days.map(day);
    record.teams[0].activeDay = 0;
    if (otherTeamDays) {
      const other = withSecondTeam(record).teams[1];
      other.days = otherTeamDays.map(day);
      record.teams.push(other);
    }
    this.errors.length = 0;
    await this.#setClock(pin);
    await land(this.c, this.origin, { record, ready: TODAY_GAME_READY });
  }

  /** The question card at the top of Today, as `{ title, note, rows }` (a row reads
      "Sat, Sep 26 · Kingsway"), or null when it is not there. */
  unplayedCard() {
    return evalIn(this.c, `(() => {
      const c = document.querySelector('#todayUnplayed .unplayed');
      if (!c || !c.getClientRects().length) return null;
      return { title: c.querySelector('.unplayed-title').textContent,
        note: c.querySelector('.unplayed-note').textContent,
        rows: [...c.querySelectorAll('.unplayed-row')].map(r => r.querySelector('.unplayed-what').textContent) };
    })()`);
  }

  /** The buttons of the question card's row `row` ("Sat, Sep 26 · Kingsway"), top to bottom, by the name a
      screen reader gives each: its visible words, then the row ("Played, Sat, Sep 26 · Kingsway"). */
  async unplayedButtons(row) {
    return (await this.#controls(this.#unplayedRow(row))).map(x => x.name);
  }

  /** Answer the question card's row `row` by tapping its button `button` (its visible words, "Played"). */
  async answer(row, button) {
    const found = (await this.#controls(this.#unplayedRow(row))).filter(x => x.name === `${button}, ${row}`);
    if (found.length !== 1) throw new Error(`answer ${JSON.stringify(row)}: ${JSON.stringify(button)} matches ${found.length} controls`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: found[0].node });
    await this.#tapObject(object.objectId, JSON.stringify(button));
  }

  #unplayedRow(row) {
    return `[...document.querySelectorAll('#todayUnplayed .unplayed-row')]
      .filter(r => r.querySelector('.unplayed-what').textContent === ${JSON.stringify(row)})`;
  }

  /** Open the app for the first time on a device with nothing saved: the welcome screen. */
  onFreshDevice() { return this.onFreshDeviceAt(SMOKE_CLOCK); }

  /** Close the app and open it again `days` days later, keeping what was saved. */
  async comeBackDaysLater(days, ready = `document.querySelector('.card')`) {
    const { y, m, d, h } = SMOKE_CLOCK;
    const later = new Date(y, m - 1, d + days);
    await this.comeBackAt({ y: later.getFullYear(), m: later.getMonth() + 1, d: later.getDate(), h }, ready);
  }

  /** Open the app for the first time on a device with nothing saved, with the clock at `pin` ({ y, m, d, h }). */
  async onFreshDeviceAt(pin) {
    this.errors.length = 0;
    await this.#setClock(pin);
    await land(this.c, this.origin, WELCOME_LANDING);
  }

  /** Close the app and open it again with the clock at `pin`, keeping what was saved. */
  async comeBackAt(pin, ready = `document.querySelector('.today-game, #view-games:not([hidden])')`) {
    await this.#setClock(pin);
    await land(this.c, this.origin, { record: 'kept', ready });
  }

  /** Set the phone's clock to `pin` ({ y, m, d, h }) from the next page load on. */
  pinClock(pin) { return this.#setClock(pin); }

  /** Open the app from here on as the iOS Home Screen app: `navigator.standalone` is true and the share sheet takes images. */
  async asHomeScreenApp() {
    if (this.homeScreen) return;
    ({ identifier: this.homeScreen } = await this.c.send('Page.addScriptToEvaluateOnNewDocument', { source: HOME_SCREEN_APP }));
  }

  /** Open the app from here on as a page a new version is about to take over: a worker already
      controls it, and `newVersionTakesOver()` is the moment the new one arrives. */
  async withWaitingWorker() {
    if (this.waitingWorker) return;
    ({ identifier: this.waitingWorker } = await this.c.send('Page.addScriptToEvaluateOnNewDocument', { source: WAITING_WORKER }));
  }

  /** The new worker takes over this page, as it does once it has installed. */
  async newVersionTakesOver() {
    await evalIn(this.c, TAKEOVER);
    await quiet(this.c);
  }

  /** The coach switches away from the app and back to it. */
  async leaveAndComeBack() {
    await setVisibility(this.c, 'hidden');
    await setVisibility(this.c, 'visible');
    await quiet(this.c);
  }

  /** Mark this page, so `reloaded()` can tell whether it is still the same one. */
  markPage() { return evalIn(this.c, 'window.__pageMark = 1'); }

  /** Whether the page marked by `markPage()` has been reloaded since (waits for the new one to boot). */
  async reloaded() {
    try {
      await this.#until('the page never reloaded', async () => {
        try { return (await evalIn(this.c, `document.readyState === 'complete' && !!window.benchcard?.booted && window.__pageMark === undefined`)) === true; } catch { return false; }
      });
      return true;
    } catch { return false; }
  }

  /* Swap the pinned clock for one at `pin`, from the next page load on. */
  async #setClock(pin) {
    await this.c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.clock });
    ({ identifier: this.clock } = await this.c.send('Page.addScriptToEvaluateOnNewDocument', { source: buildClockScript(pin) }));
  }

  /* ---- doing ---- */

  /** Tap the one control a coach would call `name`. */
  async tap(name) {
    const found = (await this.#controls()).filter(x => x.name === name);
    if (found.length !== 1) {
      const names = (await this.#controls()).map(x => x.name).filter(Boolean);
      throw new Error(`tap ${JSON.stringify(name)}: it ${found.length ? `matches ${found.length} controls` : 'is not on screen'}.`
        + ` On screen: ${JSON.stringify(names)}`);
    }
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: found[0].node });
    await this.#tapObject(object.objectId, JSON.stringify(name));
  }

  /** Bench mode, on the last stint: tap "Change overtime" (#564; "Tied? Add
      overtime" itself now adds in one tap), set the sheet to `minutes`, pick
      who plays it (the option's name, e.g. 'Keep this five'; left alone, the
      sheet's own pick) and add it. */
  async addOvertime(minutes, who) {
    await this.tap('Change overtime');
    await this.fill('Minutes', String(minutes));
    if (who) await this.tap(who);
    await this.tap('Add overtime');
  }

  /** Tap a player's row on the roster, found by the name it shows. */
  async openPlayer(name) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: `[...document.querySelectorAll('#rosterlist .rrow')]
      .find(r => r.querySelector('.prow-t')?.textContent === ${JSON.stringify(name)}) ?? null` });
    if (!result.objectId) throw new Error(`openPlayer ${JSON.stringify(name)}: no such row. Roster: ${JSON.stringify(await this.rosterNames())}`);
    await this.#tapObject(result.objectId, `${name}'s row`);
  }

  /** Tap the Lock on a player's By hand row. Every row's Lock has the same
      name, so the row is found by the player's slider. */
  async lockMinutes(name) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: `[...document.querySelectorAll('.srow')]
      .find(r => r.querySelector('input')?.getAttribute('aria-label') === ${JSON.stringify(`Target minutes for ${name}`)})
      ?.querySelector('.lockbtn') ?? null` });
    if (!result.objectId) throw new Error(`lockMinutes ${JSON.stringify(name)}: no such row on screen`);
    await this.#tapObject(result.objectId, `${name}'s Lock`);
  }

  /* Every control a coach can reach, in document order. A native modal
     <dialog> already takes the page behind it out of Chrome's tree; bench
     mode is an `aria-modal` div, which a screen reader honors and the full
     tree does not, so while one is showing only it and the toasts are
     searched -- the same reach trap.js gives the keyboard. */
  async #controls(rootsExpr = `(() => {
      const top = [...document.querySelectorAll('[aria-modal="true"]')].filter(m => !m.hidden && m.getClientRects().length).pop();
      return top ? [top, document.getElementById('toasts')].filter(Boolean) : [document.documentElement];
    })()`) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: rootsExpr });
    const { result: roots } = await this.c.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
    const seen = new Set(), found = [];
    for (const r of roots.filter(p => /^\d+$/.test(p.name))) {
      for (const n of (await this.c.send('Accessibility.queryAXTree', { objectId: r.value.objectId })).nodes) {
        if (n.ignored || !ROLES.has(n.role?.value) || !n.backendDOMNodeId || seen.has(n.backendDOMNodeId)) continue;
        seen.add(n.backendDOMNodeId);
        found.push({ name: (n.name?.value || '').replace(/\s+/g, ' ').trim(), node: n.backendDOMNodeId });
      }
    }
    return found;
  }

  /* A real mouse tap at the element's center, after checking nothing covers
     it there: a control under a toast or a sheet fails by name. */
  async #tapObject(objectId, label) {
    const { result } = await this.c.send('Runtime.callFunctionOn', { objectId, returnByValue: true, functionDeclaration: `function () {
      this.scrollIntoView({ block: 'center' });
      const r = this.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      if (!top || !(this === top || this.contains(top))) {
        return { error: 'is covered by ' + (top ? top.tagName.toLowerCase() + (top.id ? '#' + top.id : '') + '.' + top.className : 'nothing') };
      }
      return { x, y };
    }` });
    const hit = result.value;
    if (hit.error) throw new Error(`tap ${label}: it ${hit.error}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.c.send('Input.dispatchMouseEvent', { type, x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
    }
    await quiet(this.c);
  }

  /** Tap a player's button in bench mode by name alone: its full name also
      carries the jersey and live minutes ("3, Ana Reyes, 0 of 16 minutes"). */
  async tapPlayer(name) {
    const hit = (await this.controls()).filter(n => n.split(', ').includes(name));
    if (hit.length !== 1) throw new Error(`tapPlayer ${JSON.stringify(name)}: ${hit.length} buttons. On screen: ${JSON.stringify(await this.controls())}`);
    await this.tap(hit[0]);
  }

  /** Tap a "More <noun>" / "Fewer <noun>" stepper until the number beside it reads `n`.
      The first press is a full tap (hit test and settle); the rest are the same
      mouse presses back to back, since the button does not move, and the
      number is read once at the end -- eight settles to get from 12 to 20
      is most of a scenario's budget. */
  async stepTo(noun, n) {
    const rowOf = `[...document.querySelectorAll('.pstep-btn')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(`More ${noun}`)} && x.getClientRects().length)`;
    const read = () => evalIn(this.c, `(() => { const b = ${rowOf}; return b ? Number(b.closest('.pstep-row').querySelector('.pstep-val').textContent) : null; })()`);
    const at = await read();
    if (at === null) throw new Error(`stepTo ${JSON.stringify(noun)}: no such stepper on screen. On screen: ${JSON.stringify(await this.controls())}`);
    if (at === n) return;
    const button = `${at < n ? 'More' : 'Fewer'} ${noun}`;
    await this.tap(button);
    const rest = Math.abs(n - at) - 1;
    if (rest > 0) {
      const { x, y } = await evalIn(this.c, `(() => {
        const b = [...document.querySelectorAll('.pstep-btn')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(button)} && x.getClientRects().length);
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      for (let i = 0; i < rest; i++) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await this.c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        }
      }
      await quiet(this.c);
    }
    const now = await read();
    if (now !== n) throw new Error(`stepTo ${JSON.stringify(noun)}: ended at ${now}, wanted ${n}`);
  }

  /** Type into whatever has focus, the way a keyboard (or a paste) would. */
  async type(text) {
    await this.c.send('Input.insertText', { text });
    await quiet(this.c);
  }

  /** Focus the field a coach would call `name` and type over what is in it. */
  async fill(name, text) {
    await this.tap(name);
    await evalIn(this.c, 'document.activeElement.select?.()');
    await this.type(text);
  }

  /** Set the time field a coach would call `name` ("Tip-off") to a readable
      time such as "10:15 AM", typed a key at a time from the hour on: a tap
      would land on the minutes. */
  async setTime(name, time) {
    const m = /^(\d{1,2}):(\d{2}) ([AP])M$/.exec(time);
    if (!m) throw new Error(`setTime ${JSON.stringify(time)}: write it like "10:15 AM"`);
    const keys = m[1].padStart(2, '0') + m[2] + m[3];
    const { result } = await this.c.send('Runtime.evaluate', { expression: 'document.documentElement' });
    const { nodes } = await this.c.send('Accessibility.queryAXTree',
      { objectId: result.objectId, accessibleName: name, role: 'InputTime' });
    if (nodes.length !== 1) throw new Error(`setTime ${JSON.stringify(name)}: ${nodes.length} time fields match`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: nodes[0].backendDOMNodeId });
    await this.c.send('Runtime.callFunctionOn', { objectId: object.objectId,
      functionDeclaration: 'function () { this.scrollIntoView({ block: "center" }); this.focus(); }' });
    for (const ch of keys) {
      await this.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await this.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await quiet(this.c);
  }

  /** The one date field a coach would call `name`, as a resolved node. */
  async #dateField(name, verb) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: 'document.documentElement' });
    const { nodes } = await this.c.send('Accessibility.queryAXTree',
      { objectId: result.objectId, accessibleName: name, role: 'Date' });
    if (nodes.length !== 1) throw new Error(`${verb} ${JSON.stringify(name)}: ${nodes.length} date fields match`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: nodes[0].backendDOMNodeId });
    return object;
  }

  /** What is in the date field a coach would call `name`, as "2026-09-15" ("" when empty). */
  async dateValue(name) {
    const object = await this.#dateField(name, 'dateValue');
    const { result } = await this.c.send('Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: 'function () { return this.value; }', returnByValue: true });
    return result.value;
  }

  /** Set the date field a coach would call `name` ("Date") to an ISO date
      such as "2026-09-15", typed a key at a time from the month on (the en-US
      field the harness runs in): a tap would land on one part of it. */
  async setDate(name, iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) throw new Error(`setDate ${JSON.stringify(iso)}: write it like "2026-09-15"`);
    const keys = m[2] + m[3] + m[1];
    const object = await this.#dateField(name, 'setDate');
    await this.c.send('Runtime.callFunctionOn', { objectId: object.objectId,
      functionDeclaration: 'function () { this.scrollIntoView({ block: "center" }); this.focus(); }' });
    for (const ch of keys) {
      await this.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await this.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await quiet(this.c);
  }

  /** The text in the card's top-right corner ("Sat 9:00 AM", or just "Sat"). */
  cardCorner() { return this.text('.card .when'); }

  /** Press one key on the keyboard, as a coach with a keyboard would. */
  async press(key) {
    // a named key (Escape) carries no text, and Chrome wants its key code to act on it
    const named = key.length > 1 ? { windowsVirtualKeyCode: KEY_CODES[key] } : { text: key };
    await this.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key, ...named });
    await this.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    await quiet(this.c);
  }

  /* ---- seeing ---- */

  /** The names down the roster, top to bottom, as the rows read. */
  rosterNames() {
    return evalIn(this.c, `[...document.querySelectorAll('#rosterlist .rrow .prow-t')].map(e => e.textContent)`);
  }

  /** The line under the team's name: "3 players". */
  rosterCount() { return this.text('#rosterCount'); }

  /** The roster's warning (a shared jersey number), or '' when there is none. */
  warning() { return this.text('#dupewarn'); }

  /** The paste sheet's preview of who it read: "3 players: ...". */
  pasteNote() { return this.text('#pasteNote'); }

  /** Where the one link a coach would call `name` goes: its `href` as written. */
  async linkTarget(name) {
    const found = (await this.#controls()).filter(x => x.name === name);
    if (found.length !== 1) {
      throw new Error(`linkTarget ${JSON.stringify(name)}: it ${found.length ? `matches ${found.length} controls` : 'is not on screen'}.`
        + ` On screen: ${JSON.stringify((await this.controls()))}`);
    }
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: found[0].node });
    const { result } = await this.c.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true,
      functionDeclaration: `function () { return this.tagName === 'A' ? this.getAttribute('href') : null; }` });
    if (result.value === null) throw new Error(`linkTarget ${JSON.stringify(name)}: it is not a link`);
    return result.value;
  }

  /** The newest toast's message, without its buttons and links. */
  toast() {
    return evalIn(this.c, `(() => {
      const t = [...document.querySelectorAll('.toast:not(.out)')].pop();
      if (!t) return '';
      return (${TOAST_TEXT})(t);
    })()`);
  }

  /** The newest toast this page has shown, still up or already timed out, or
      '' when it has shown none. A toast raised during boot can time out before
      `land` returns on a busy machine, so a scenario reading a toast right
      after a page load asks for this one (#601). `toast()` stays what is on
      screen now. */
  lastToast() {
    return evalIn(this.c, `(window.__toasts || []).at(-1) ?? ''`);
  }

  /** Who bench mode shows on the floor, top to bottom, by name. */
  onFloor() { return this.#players('#gmFloor'); }

  /** Who bench mode shows on the bench, top to bottom, by name. */
  onBench() { return this.#players('#gmBench'); }

  /* Bench mode's rows read "3, Ana Reyes, 0 of 16 minutes" to a screen
     reader; the name is the part that is not the jersey or the minutes. */
  async #players(sel) {
    return (await this.#controls(`[document.querySelector(${JSON.stringify(sel)})].filter(Boolean)`))
      .map(x => x.name.split(', ').find(p => !/^\d+$/.test(p) && !/ minutes$/.test(p)));
  }

  /** Bench mode's stint counter: "1 of 8". */
  stint() { return this.text('#gmClock'); }

  /** The Season screen's minutes so far, as `{ name: minutes }`. */
  seasonMinutes() {
    return evalIn(this.c, `Object.fromEntries([...document.querySelectorAll('#seasonbox .sn-row')]
      .map(r => [r.querySelector('.sn-nm').textContent, Number(r.querySelector('.sn-min').textContent)]))`);
  }

  /** The Season screen's filed-game day headings, as read ("Sep 12 · 1 game"), and each day's game titles. */
  seasonFiled() {
    return evalIn(this.c, `[...document.querySelectorAll('#seasonFiled .sn-day, #seasonFiled .sn-gt')]
      .map(e => e.textContent)`);
  }

  /** The Plan's minutes per player, as `{ 'Full Name': minutes }`: the
      timeline's rows as a screen reader hears them ("Ana Reyes, 13.5
      minutes, ..."). Throws when no row is heard, as on the Card view. */
  async planMinutes() {
    const rows = await this.#controls(`[document.querySelector('#timeline')].filter(Boolean)`);
    const heard = rows.map(x => /^(.+?), ([\d.]+) minutes/.exec(x.name)).filter(Boolean);
    if (!heard.length) throw new Error('planMinutes: no timeline row is heard on this screen');
    return Object.fromEntries(heard.map(m => [m[1], Number(m[2])]));
  }

  /** How many stints the timeline says the plan has: the N in "of N stints". */
  async planStints() {
    const counts = await evalIn(this.c, `[...new Set([...document.querySelectorAll('.tl-name')]
      .map(b => b.getAttribute('aria-label').match(/of (\\d+) stints$/)?.[1]))]`);
    if (counts.length !== 1) throw new Error(`planStints: the timeline shows ${JSON.stringify(counts)}`);
    return Number(counts[0]);
  }

  /** Open the plan's "Stint by stint" list and read its On the bench column:
      one array of short names per stint, in order ('—' cells are []). */
  async benchEachStint() {
    return (await this.#stintCells('sit')).map(t => (t === '—' ? [] : t.split(' ')));
  }

  /** The text of one column of the "Stint by stint" table (`floor` or `sit`), one per stint, opening the list first. */
  async #stintCells(column) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: `document.querySelector('#tabledetails:not([open]) > summary')` });
    if (result.objectId) await this.#tapObject(result.objectId, 'Stint by stint');
    return evalIn(this.c, `[...document.querySelectorAll('#plan table.grid td.${column}')].map(td => td.textContent)`);
  }

  /** The starting five the card prints under STARTING FIVE, in card order, as it shows them. Needs Card view. */
  starters() {
    return evalIn(this.c, `(document.querySelector('#sheet .card:not(.card-copy) .crow .lineup')?.textContent ?? '').trim().split(/\\s+/).filter(Boolean)`);
  }

  /** The players whose Lock is on, in By hand order. */
  lockedMinutes() {
    return evalIn(this.c, `[...document.querySelectorAll('.srow')]
      .filter(r => r.querySelector('.lockbtn')?.getAttribute('aria-pressed') === 'true')
      .map(r => r.querySelector('input').getAttribute('aria-label').replace(/^Target minutes for /, ''))`);
  }

  /** Bench mode: the minutes beside each floor row, top to bottom, as drawn ("0 / 16 min"). */
  floorMinutes() {
    return evalIn(this.c, `[...document.querySelectorAll('#gmFloor .gm-p .mn')].map(m => m.textContent.trim().replace(/\\s+/g, ' '))`);
  }

  /** Bench mode: how many bench rows are drawn whole inside the scrolling part of
      the screen right now, with nothing scrolled (#573). */
  benchRowsInView() {
    return evalIn(this.c, `(() => {
      const body = document.querySelector('.gm-body').getBoundingClientRect();
      const top = Math.max(body.top, 0), bottom = Math.min(body.bottom, document.documentElement.clientHeight);
      return [...document.querySelectorAll('#gmBench .gm-b')].filter(r => {
        const b = r.getBoundingClientRect();
        return b.top >= top - 0.5 && b.bottom <= bottom + 0.5;
      }).length;
    })()`);
  }

  /** Bench mode: who is on the floor in each stint from this one to the last (walks 'Next'). */
  async floorEachStint() {
    const floors = [];
    for (;;) {
      floors.push(await this.onFloor());
      const [at, of] = (await this.stint()).split(' of ').map(Number);
      if (at >= of) return floors;
      await this.tap('Next');
    }
  }

  /** Bench mode: who is on the floor in every stint, first to last (steps back to the first, then walks forward). */
  async floorEveryStint() {
    while ((await this.stint()).split(' of ')[0] !== '1') await this.tap('Previous stint');
    return this.floorEachStint();
  }

  /** Bench mode: step to stint `n` (1-based) with 'Previous stint' / 'Next'. */
  async goToStint(n) {
    for (;;) {
      const at = Number((await this.stint()).split(' of ')[0]);
      if (at === n) return;
      await this.tap(at < n ? 'Next' : 'Previous stint');
    }
  }

  /** The Blocked plan panel's words, without its button; '' when the plan is not blocked. */
  blockedPlan() {
    return evalIn(this.c, `(() => {
      const t = document.querySelector('#timeline .empty');
      if (!t) return '';
      return [...t.children].filter(c => c.tagName !== 'BUTTON').map(c => c.textContent.trim()).join(' ');
    })()`);
  }

  /** Whether the Tour is up, waiting up to `ms` for it: it opens a beat after
      the setup flow closes. Answers as soon as it shows; a coach who has seen
      the Tour waits the whole time. */
  async tourShows(ms = 1500) {
    const up = `(() => { const t = document.getElementById('tour'); return !!t && !t.hidden && t.getClientRects().length > 0; })()`;
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (await evalIn(this.c, up)) return true;
      await new Promise(ok => setTimeout(ok, 50));
    }
    return false;
  }

  /** The names of every control on screen, top to bottom. */
  async controls() {
    return (await this.#controls()).map(x => x.name).filter(Boolean);
  }

  /** Whether a control a coach would call `name` is showing. */
  async sees(name) {
    return (await this.controls()).includes(name);
  }

  /** What is in the field a coach would call `name`. */
  async valueOf(name) {
    const hit = (await this.#controls()).find(x => x.name === name);
    if (!hit) return null;
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: hit.node });
    const { result } = await this.c.send('Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: 'function () { return this.value; }', returnByValue: true });
    return result.value;
  }

  /** What a screen reader would announce for the focused control. */
  focused() {
    return evalIn(this.c, `(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return '';
      return (el.getAttribute('aria-label') || el.innerText || '').replace(/\\s+/g, ' ').trim();
    })()`);
  }

  /** The text in `sel` as it renders (innerText, so separate boxes keep a gap). */
  text(sel) {
    return evalIn(this.c, `(document.querySelector(${JSON.stringify(sel)})?.innerText || '').replace(/\\s+/g, ' ').trim()`);
  }

  /** The Plan sheet's "Make up minutes from" group as a coach sees it: its
      heading, its rows top to bottom with which one is checked, and the line
      under them. Null when the group is not showing. */
  makeUpRow() {
    return evalIn(this.c, `(() => {
      const host = document.querySelector('#planDay');
      if (!host || !host.getClientRects().length) return null;
      const rows = [...host.querySelectorAll('.pgrp .prow')].map(b => ({
        label: b.querySelector('.prow-t').textContent.trim(), on: b.getAttribute('aria-pressed') === 'true' }));
      const clean = e => e?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
      return { heading: clean(host.querySelector('.pgrp-h')), rows, footnote: clean(host.querySelector(':scope > .pgrp-f')) };
    })()`);
  }

  /** Add a rule's kinds as a coach sees them: each heading with the kind chips
      under it, top to bottom, `[{ heading, name, kinds: [{ label, on }] }]`
      (`name` is the chip row's accessible name). */
  addRuleKinds() {
    return evalIn(this.c, `[...document.querySelectorAll('#planSub .chips.plan-kinds')].map(row => ({
      heading: row.previousElementSibling?.classList.contains('pgrp-h') ? row.previousElementSibling.textContent.trim() : null,
      name: row.getAttribute('role') === 'group' ? row.getAttribute('aria-label') : null,
      kinds: [...row.querySelectorAll('button')].map(b => ({ label: b.textContent.trim(), on: b.getAttribute('aria-pressed') === 'true' })) }))`);
  }

  /** The line under the heading-and-chips on Add a rule: what the picked kind does. */
  kindLine() {
    return this.text('#planKindBody > .plan-kind-line');
  }

  /** The "Keep them on together" group on Add a rule or a Together rule's page:
      its heading, its rows with which one is checked, and the line under them.
      Null when it is not showing. */
  strengthRows() {
    return evalIn(this.c, `(() => {
      const h = [...document.querySelectorAll('#planSub .pgrp-h')].find(e => e.textContent.trim() === 'Keep them on together');
      if (!h || !h.getClientRects().length) return null;
      const box = h.nextElementSibling;
      const rows = [...box.querySelectorAll('.prow')].map(b => ({
        label: b.querySelector('.prow-t').textContent.trim(), on: b.getAttribute('aria-pressed') === 'true' }));
      return { heading: h.textContent.trim(), rows, footnote: box.nextElementSibling?.textContent.replace(/\\s+/g, ' ').trim() ?? null };
    })()`);
  }

  /** Add a game's step counter and progress as a coach sees them: the words
      ("1 of 2"), how many progress segments there are, and the label on the
      button that moves on. Null when the flow is not open. */
  addGameStep() {
    return evalIn(this.c, `(() => {
      const d = document.querySelector('#addGameFlow');
      if (!d || !d.open) return null;
      return { step: document.querySelector('#agStep').textContent.trim(),
        segments: document.querySelector('#agProg').children.length,
        next: document.querySelector('#agNext').textContent.trim() };
    })()`);
  }

  /** Settings' League rules as a coach reads them: how many "League rules"
      headings show, and each group under the first one in order, as
      `{ title, on, stepper, footnote, rows }` -- the rule's name (a switch row
      is named by its switch, "Plays at most"), whether its switch is on (null
      when it has none), the stepper's value (null when there is none), the
      line under it (null when none) and every row's own text. Null when the
      heading is not showing. */
  leagueRules() {
    return evalIn(this.c, `(() => {
      const shown = e => e.getClientRects().length > 0;
      const clean = e => e.textContent.replace(/\\s+/g, ' ').trim();
      const heads = [...document.querySelectorAll('#view-settings .pgrp-h')].filter(shown).filter(e => clean(e) === 'League rules');
      if (!heads.length) return null;
      const groups = [];
      for (let e = heads[0].nextElementSibling; e && !/^H[23]$/.test(e.tagName); e = e.nextElementSibling) {
        if (e.classList.contains('pgrp-f')) { if (shown(e) && groups.length && groups.at(-1).footnote === null) groups.at(-1).footnote = clean(e); continue; }
        if (!e.classList.contains('pgrp') || !shown(e)) continue;
        if (e.querySelector('#fineTuneBtn')) break; // the next section: Fine-tuning
        const sw = e.querySelector('input[switch]');
        const val = e.querySelector('.pstep-val');
        groups.push({
          title: sw ? sw.getAttribute('aria-label').split(':')[0] : clean(e.querySelector('.prow-t')),
          on: sw ? sw.checked : null,
          stepper: val && shown(val) ? clean(val) : null,
          footnote: null,
          rows: [...e.querySelectorAll('.prow-t')].filter(shown).map(clean),
        });
      }
      return { headings: heads.length, groups };
    })()`);
  }

  /** Tap `button` ("Shorter" or "Longer") on the stepper in the League rules
      group a coach calls `rule` ("Plays at most", "Sits at most"). */
  async stepRule(rule, button) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: `(() => {
      const heads = [...document.querySelectorAll('#view-settings .pgrp-h')].filter(e => e.textContent.trim() === 'League rules');
      for (let e = heads[0]?.nextElementSibling; e && !/^H[23]$/.test(e.tagName); e = e.nextElementSibling) {
        const sw = e.querySelector?.('input[switch]');
        if (sw?.getAttribute('aria-label').split(':')[0] === ${JSON.stringify(rule)}) {
          return [...e.querySelectorAll('.pstep-btn')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(button)}) ?? null;
        }
      }
      return null;
    })()` });
    if (!result.objectId) throw new Error(`stepRule ${JSON.stringify(rule)} ${JSON.stringify(button)}: no such button. League rules: ${JSON.stringify(await this.leagueRules())}`);
    await this.#tapObject(result.objectId, `${rule} ${button}`);
  }

  /** The gray lines under the groups of rows on the screen or sheet a coach
      is looking at, top to bottom. */
  footnotes() {
    return evalIn(this.c, `[...document.querySelectorAll('.pgrp-f')]
      .filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
  }

  /** The title of the Settings row just above the footnote `sel` -- the row
      the footnote is about. */
  settingsRowBefore(sel) {
    return evalIn(this.c, `document.querySelector(${JSON.stringify(sel)}).previousElementSibling
      ?.querySelector('.prow:last-child .prow-t')?.textContent ?? null`);
  }

  /** In How it works, the terms it defines, and what it says under `term` (or
      null when it defines no such term). */
  helpTerms() {
    return evalIn(this.c, `[...document.querySelectorAll('#help dt')].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
  }
  helpEntry(term) {
    return evalIn(this.c, `(() => {
      const dt = [...document.querySelectorAll('#help dt')].find(e => e.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(term)});
      return dt ? dt.nextElementSibling.textContent.replace(/\\s+/g, ' ').trim() : null;
    })()`);
  }

  /** How many elements match `sel`. */
  count(sel) {
    return evalIn(this.c, `document.querySelectorAll(${JSON.stringify(sel)}).length`);
  }

  /** Today's games, top to bottom, as the passes read ("Hawks, 9:00 AM, planned"); the
      Print card button beside a row is a control of its own, not a game. */
  async todayGames() {
    return (await this.#controls(`[document.querySelector('#todayGames')].filter(Boolean)`)).map(x => x.name)
      .filter(n => !n.startsWith('Print card for ') && !n.startsWith('Share to print card for '));
  }

  /** The Season screen's rows, as `{ callName: 'N games · M behind' }`: the
      second line a screen reader reads under each name. */
  seasonStanding() {
    return evalIn(this.c, `Object.fromEntries([...document.querySelectorAll('#seasonbox .sn-row')]
      .map(r => [r.querySelector('.sn-nm').textContent, r.querySelector('.sr-only')?.textContent.trim() ?? '']))`);
  }

  /** Tap the control a coach would call `name` and return the file the app
      saved, as `{ filename, text }`. Any other download Chrome makes into the
      folder is ignored; a control that saves more than one file fails. */
  async download(name) {
    const label = JSON.stringify(name);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchcard-download-'));
    const own = url => url.replace(/^blob:/, '').startsWith(`${this.origin}/`);
    const began = new Map(); // guid -> suggestedFilename, the app's downloads only
    const finished = new Map(); // guid -> completed event
    let settle;
    const onBegin = p => { if (own(p.url)) { began.set(p.guid, p.suggestedFilename); settle?.(); } };
    const onProgress = p => {
      if (!began.has(p.guid)) return;
      if (p.state === 'canceled') settle?.(new Error(`download ${label}: the browser canceled it`));
      if (p.state === 'completed') { finished.set(p.guid, p); settle?.(); }
    };
    let timer;
    try {
      await this.c.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true });
      this.c.on('Browser.downloadWillBegin', onBegin);
      this.c.on('Browser.downloadProgress', onProgress);
      const done = new Promise((ok, fail) => {
        timer = setTimeout(() => fail(new Error(`download ${label}: no file saved within 5s`)), 5000);
        settle = err => { if (err) fail(err); else if (finished.size) ok(); };
      });
      done.catch(() => {});
      await this.tap(name);
      await done;
      if (began.size !== 1) throw new Error(`download ${label}: saved ${began.size} files: ${JSON.stringify([...began.values()])}`);
      const [[guid, filename]] = began;
      const file = finished.get(guid).filePath ?? path.join(dir, filename);
      return { filename: path.basename(file), text: fs.readFileSync(file, 'utf8') };
    } finally {
      clearTimeout(timer);
      this.c.off('Browser.downloadWillBegin', onBegin);
      this.c.off('Browser.downloadProgress', onProgress);
      /* Chrome may still be writing another download into the folder (its own
         downloads.html, #401), and a recursive rm then races it: ENOTEMPTY on
         CI in run 41218820550. Stop downloads first, and retry the rm. */
      await this.c.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }

  /** Every control in Chrome's full accessibility tree, aria-modal ignored:
      what a screen reader that does not honor it can reach. */
  async everyControl() {
    const { nodes } = await this.c.send('Accessibility.getFullAXTree');
    return nodes.filter(n => !n.ignored && ROLES.has(n.role?.value))
      .map(n => (n.name?.value || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  /* ---- Settings ---- */

  /** Open the app on Today, game day, with a second Team (JV Ravens) beside
      Smoke Test: 10 other players, an empty season. Smoke Test is the one showing. */
  async onGameDayWithTwoTeams() {
    const two = withSecondTeam(gameDay());
    two.teams[1].players = SAMPLE_PLAYERS.map(p => ({ ...p }));
    two.teams[1].season = { games: [] };
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    await land(this.c, this.origin, { record: two, ready: TODAY_GAME_READY });
  }

  /** Open the app on Today, game day, on a connection where the module `file`
      ('trap.js') fails to load the first `failures` times it is asked for
      (every time, by default) and loads after. The app's own reload is let
      through (`land` spends it, so this clears it first, once), and the wait
      ends on Today or on the recovery panel, whichever the page lands on.
      `withoutSessionStorage` is a browser that denies the page its session
      storage. How many times the page navigated is `navigationCount`. */
  async onGameDayWithBrokenModule(file, { failures = Infinity, withoutSessionStorage = false } = {}) {
    const { c } = this;
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    const token = `${Date.now()}-${Math.random()}`;
    const key = JSON.stringify(RELOAD_FLAG);
    const clearOnce = `try { if (sessionStorage.getItem('__brokenModule') !== '${token}') {
      sessionStorage.removeItem(${key}); sessionStorage.setItem('__brokenModule', '${token}'); } } catch {}`;
    /* The flag `land` spent is cleared (once) BEFORE the denial is installed: a
       flag still set would show the panel with no reload whether or not
       storage was denied. */
    const denied = `Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });`;
    await c.send('Network.enable');
    await c.send('Network.setBypassServiceWorker', { bypass: true });
    /* Each ask for the file is answered here, one at a time, so "fails once,
       then loads" is exact: a reload cannot race an unblock. */
    let failed = 0;
    const onPaused = p => {
      if (failed < failures) { failed++; c.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Failed' }).catch(() => {}); }
      else c.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
    };
    c.on('Fetch.requestPaused', onPaused);
    await c.send('Fetch.enable', { patterns: [{ urlPattern: `*${file}`, requestStage: 'Request' }] });
    const ready = `(${TODAY_GAME_READY}) || document.getElementById('recover')`;
    /* `land` re-navigates once when it hears Chrome cancel the navigated
       document's module requests (#400). Here the app itself may have replaced
       that document with its reload, and a retry on top would be a second
       harness navigation the scenario counts and the app never made. So `land`
       is handed a client that hears no Network events (its retry is inert);
       the bypass above needed the domain on, the retry does not get it. */
    const deaf = new Proxy(c, { get: (t, k) => k === 'on' ? (ev, cb) => (ev.startsWith('Network.') ? undefined : t.on(ev, cb))
      : k === 'off' ? (ev, cb) => (ev.startsWith('Network.') ? undefined : t.off(ev, cb))
      : typeof t[k] === 'function' ? t[k].bind(t) : t[k] });
    try {
      try {
        await land(deaf, this.origin, { record: gameDay(), ready, scripts: withoutSessionStorage ? [clearOnce, denied] : [clearOnce] });
      } catch (err) {
        /* The page reloaded itself under land's wait (or never came up, which
           the scenario's own assertions then report): poll for where it ends up. */
        if (!/context was destroyed|Cannot find context|Inspected target navigated|^boot wait timed out/i.test(err.message)) throw err;
        await this.#until('the page never settled', async () => {
          try { return !!(await evalIn(c, ready)); } catch { return false; }
        }).catch(() => {});
      }
    } finally {
      await c.send('Fetch.disable');
      c.off('Fetch.requestPaused', onPaused);
      await c.send('Network.setBypassServiceWorker', { bypass: false });
      await c.send('Network.disable');
    }
  }

  /** Close the app and open it again where the coach left it: `screen` is
      'today', 'team', 'season' or 'settings'. Whatever survives was saved. */
  async comeBackLaterOn(screen) {
    await land(this.c, this.origin, { record: 'kept', ready: screenReadyExpr(`view-${screen}`) });
  }

  /** Whether the button a coach would call `name` is pressed in. */
  async isPressed(name) {
    const hit = (await this.#controls()).find(x => x.name === name);
    if (!hit) throw new Error(`isPressed ${JSON.stringify(name)}: not on screen. On screen: ${JSON.stringify(await this.controls())}`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: hit.node });
    const { result } = await this.c.send('Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: 'function () { return this.getAttribute("aria-pressed"); }', returnByValue: true });
    return result.value === 'true';
  }

  /** Whether the switch a coach would call `name` is on. */
  async isOn(name) {
    const hit = (await this.#controls()).find(x => x.name === name);
    if (!hit) throw new Error(`isOn ${JSON.stringify(name)}: not on screen. On screen: ${JSON.stringify(await this.controls())}`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: hit.node });
    const { result } = await this.c.send('Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: 'function () { return this.checked; }', returnByValue: true });
    return result.value === true;
  }

  /** The days of games the app has saved for the first team, as stored: what a reopen would read. */
  savedDays() {
    return evalIn(this.c, `JSON.parse(localStorage.getItem('benchcard.v7')).teams[0].days`);
  }

  /** Whether the disclosure button a coach would call `name` is open. */
  async isExpanded(name) {
    const hit = (await this.#controls()).find(x => x.name === name);
    if (!hit) throw new Error(`isExpanded ${JSON.stringify(name)}: not on screen. On screen: ${JSON.stringify(await this.controls())}`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: hit.node });
    const { result } = await this.c.send('Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: 'function () { return this.getAttribute("aria-expanded"); }', returnByValue: true });
    return result.value === 'true';
  }

  /** The color the page paints behind everything, as the browser reports it. */
  pageBackground() {
    return evalIn(this.c, 'getComputedStyle(document.body).backgroundColor');
  }

  /** The question the app is asking in its own dialog -- `{ title, body, modal }`
      -- or null when none is open. */
  dialog() {
    return evalIn(this.c, `(() => {
      const d = document.getElementById('confirm');
      if (!d || d.hidden) return null;
      const t = id => document.getElementById(id).innerText.replace(/\\s+/g, ' ').trim();
      return { title: t('confirmTitle'), body: t('confirmBody'), modal: d.getAttribute('aria-modal') === 'true' };
    })()`);
  }

  /* Poll `ready` until it holds, for at most 5 seconds. */
  async #until(what, ready) {
    for (let i = 0; i < 100; i++) {
      if (await ready()) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(`${what}: nothing happened in 5 seconds`);
  }

  /** Tap the control a coach would call `name` ("Restore from a file") and
      answer the file picker it opens with `file`, a `{ filename, text }` as
      `download` returns it. Waits for the app to answer with a toast that
      differs from the one showing before the tap. The file is written under
      this Chrome's own profile dir, which closeChrome removes. */
  async pickFile(name, { filename, text }) {
    if (!this.picking) {
      /* Registered once: `c.on` has no off. */
      this.picking = {};
      this.c.on('Page.fileChooserOpened', p => {
        if (this.picking.file) this.c.send('DOM.setFileInputFiles', { files: [this.picking.file], backendNodeId: p.backendNodeId });
      });
      await this.c.send('Page.setInterceptFileChooserDialog', { enabled: true });
    }
    this.picking.file = path.join(this.dir, filename);
    fs.writeFileSync(this.picking.file, text);
    const was = await this.toast();
    await this.tap(name);
    await this.#until(`pickFile ${JSON.stringify(name)}`, async () => (await this.toast()) !== was);
    await quiet(this.c);
  }

  /** The Card's rows, top to bottom, as a coach reads them across: the period
      and clock, the black boxes of who goes in, then each tag with its names.
      "Q2 4:00 | DEVO JORD SAM | OUT CASE HANA NIA | STAY ANA THEO"; the first
      row is "Q1 8:00 | STARTING FIVE ANA ... | BENCH ...". A tag the card
      leaves off (STAY on a crowded pocket card) is not in the row. The first
      copy of the card only. */
  cardRows() {
    return evalIn(this.c, `[...document.querySelectorAll('#sheet .card:not(.card-copy) .crow')].map(r => {
      const say = e => (e.children.length ? [...e.children].map(say).join(' ') : e.textContent).replace(/\\s+/g, ' ').trim();
      return [...r.querySelectorAll('.ctime, .cchips, .lineup, .grp')].filter(e => e.checkVisibility()).map(e =>
        e.matches('.lineup') ? say(r.querySelector('.eb')) + ' ' + say(e)
          : e.matches('.cchips') ? [...e.querySelectorAll('.cchip')].map(say).join(' ')
          : say(e)).join(' | ');
    })`);
  }

  /** The note under the card, in words ("Hawks needs 2 cards: ..."), or '' when there is none. */
  cardNote() {
    return evalIn(this.c, `document.querySelector('#cardnote')?.textContent.trim() ?? ''`);
  }

  /** The thick-or-thin rule above each row of the first card, in px as drawn: 0
      on the first row, 1 for a sub inside a period, 3 where a period starts. */
  cardRules() {
    return evalIn(this.c, `[...document.querySelectorAll('#sheet .card:not(.card-copy)')[0].querySelectorAll('.crow')]
      .map(r => parseFloat(getComputedStyle(r).borderTopWidth) || 0)`);
  }

  /** The footer of each card of the first copy, as printed: the key line, then the minutes strip when there is one. */
  cardFooters() {
    return evalIn(this.c, `[...document.querySelectorAll('#sheet .card:not(.card-copy) .card-ft')].map(f =>
      [...f.children].map(e => e.textContent.replace(/\\s+/g, ' ').trim()))`);
  }

  /** Each card's title as printed, scope included ("HAWKS Q1-Q2"), one per page of the first copy. */
  cardTitles() {
    return evalIn(this.c, `[...document.querySelectorAll('#sheet .card:not(.card-copy) .card-hd .opp')]
      .map(e => e.innerText.replace(/\\s+/g, ' ').trim())`);
  }

  /** The card's size in inches, as a ruler would read the print: '3.45 × 5' or '8 × 5.1'. */
  cardSize() {
    return evalIn(this.c, `(() => {
      const s = getComputedStyle(document.querySelector('#sheet .card:not(.card-copy)'));
      return [s.width, s.height].map(v => +(parseFloat(v) / 96).toFixed(2)).join(' × ');
    })()`);
  }

  /** The five on the floor at each row the Card prints, top to bottom
      (['ANA', 'CASE', ...]): the starters, then each row's black boxes with
      the names under STAY. Where a crowded pocket card leaves STAY off, the
      row holds only its boxes. */
  cardFives() {
    return evalIn(this.c, `[...document.querySelectorAll('#sheet .card:not(.card-copy) .crow')].map(r =>
      [...r.querySelectorAll('.lineup, .cchip, .g-stay .s')].filter(e => e.checkVisibility())
        .flatMap(e => e.textContent.trim().split(/\\s+/)).filter(Boolean))`);
  }

  /** Pick `option` in the dropdown a coach would call `name`: tap it, then pick
      the option as its open list does -- select it and fire input and change.
      Typed keys reach the list in headless Chrome on a Mac but not on Linux,
      so the list itself is the one step played by script. Fails by name if no
      option reads `option`, or if the dropdown does not keep it. */
  async choose(name, option) {
    await this.tap(name);
    const found = await evalIn(this.c, `(() => {
      const sel = document.activeElement;
      const o = [...(sel?.options ?? [])].find(o => o.text === ${JSON.stringify(option)});
      if (!o) return false;
      sel.value = o.value;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!found) throw new Error(`choose ${JSON.stringify(name)}: no option reads ${JSON.stringify(option)}`);
    await quiet(this.c);
    const shown = await evalIn(this.c, 'document.activeElement.selectedOptions?.[0]?.text ?? null');
    if (shown !== option) throw new Error(`choose ${JSON.stringify(name)}: wanted ${JSON.stringify(option)}, it shows ${JSON.stringify(shown)}`);
  }

  /** Each time the app asked the browser to print, the card titles on the
      page then ("VS HAWKS"), oldest first. */
  printed() { return evalIn(this.c, 'window.__prints'); }

  /** The screen (`view-…` id) showing at each time the app asked the browser to print, oldest first. */
  printedOn() { return evalIn(this.c, 'window.__printViews'); }

  /** From now on this page's share sheet fails the way a broken one does (a
      non-Abort error), whatever mode it is in. Call after the page has loaded. */
  shareFails() {
    return evalIn(this.c, `(() => {
      navigator.canShare = () => true;
      Object.defineProperty(navigator, 'share', { configurable: true,
        value: () => Promise.reject(new Error('share broke')) });
    })()`);
  }

  /** From now on this page's share sheet is dismissed without sharing, the way a coach backs out of it. */
  shareCancelled() {
    return evalIn(this.c, `(() => {
      navigator.canShare = () => true;
      Object.defineProperty(navigator, 'share', { configurable: true,
        value: () => Promise.reject(new DOMException('dismissed', 'AbortError')) });
    })()`);
  }

  /** Each image the app handed to the share sheet, oldest first, as `{ files: ['benchcard-ravens.png'], types, title, active }`;
      `active` is whether the tap's user activation still stood when the app called `share`, `inTap` whether
      the call was still inside the tap's click handler (`window.event` is unset in a timer or after an await, which is how iOS loses activation). */
  async imageShares() { return (await evalIn(this.c, 'window.__sharedImages')) ?? []; }

  /** The bytes of the last file the app handed to the share sheet, as a latin1 string (one char per byte), so a
      scenario can read a PDF's page count and placements out of what was really shared. Null when nothing was shared. */
  async sharedFileBytes() {
    // Carried as base64: a megabyte of raw latin1 through the DevTools protocol is slow enough to stall a run.
    const b64 = await evalIn(this.c, `(async () => {
      const f = window.__sharedFiles.at(-1);
      if (!f) return null;
      const u8 = new Uint8Array(await f.arrayBuffer());
      let s = '';
      for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192));
      return btoa(s);
    })()`);
    return b64 === null ? null : Buffer.from(b64, 'base64').toString('latin1');
  }

  /** From now on this page's share sheet takes only images, the way an iOS that cannot share a PDF does. */
  shareTakesOnlyImages() { return evalIn(this.c, 'window.__imagesOnly = true'); }

  /** The product events this page has sent to `/e`, in order, as the bodies
      the endpoint received (`{ e: 'welcome_seen', from: 'try' }`). */
  async sentEvents() {
    const all = await evalIn(this.c, 'window.__beacons');
    return all.filter(b => b.url === '/e').map(b => b.data);
  }

  /** The last link the share sheet was given; fails if nothing was shared. */
  async sharedLink() {
    const url = await evalIn(this.c, 'window.__sharedLink ?? null');
    if (!url) throw new Error('sharedLink: nothing was shared');
    return url;
  }

  /** On the Hand off pane: wait for Share link to come on (the link is built
      async, and a tap on the disabled button does nothing), tap it, and
      return the link it shared. */
  async shareLink() {
    await this.#until('Share link never came on', async () => !(await this.isDisabled('Share link')));
    await this.tap('Share link');
    return this.sharedLink();
  }

  /** Open `url` in a fresh page with no saved record (another phone) and wait for the game screen. */
  async openLink(url) {
    const u = new URL(url, this.origin);
    await this.c.send('Page.navigate', { url: 'about:blank' });
    await land(this.c, this.origin, { record: 'wiped', page: u.pathname, query: u.hash, ready: GAMES_VIEW_READY });
  }

  /** Open `url` on this same phone, its saved record kept, and wait for the game screen. */
  async openLinkAgain(url, ready = GAMES_VIEW_READY) {
    const u = new URL(url, this.origin);
    await this.c.send('Page.navigate', { url: 'about:blank' });
    await land(this.c, this.origin, { record: 'kept', page: u.pathname, query: u.hash, ready });
  }

  /** Whether the button a coach would call `name` is disabled. */
  async isDisabled(name) {
    const hit = (await this.#controls()).find(x => x.name === name);
    if (!hit) throw new Error(`isDisabled ${JSON.stringify(name)}: not on screen. On screen: ${JSON.stringify(await this.controls())}`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: hit.node });
    const { result } = await this.c.send('Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: 'function () { return this.disabled; }', returnByValue: true });
    return result.value === true;
  }

  /** Whether the Today screen or the Game screen is the one showing (`'today'` or `'game'`). */
  async showing(screen) {
    const id = { today: 'view-today', game: 'view-games' }[screen];
    if (!id) throw new Error(`showing ${JSON.stringify(screen)}: say 'today' or 'game'`);
    return evalIn(this.c, screenReadyExpr(id));
  }

  /** The screens (`view-…` ids) that faded in from transparent since the page loaded, in order. */
  fadedIn() { return evalIn(this.c, 'window.__fades'); }

  /** Play animations at their real speed from here on, for a scenario about the motion itself. */
  async realMotion() { await this.c.send('Animation.setPlaybackRate', { playbackRate: 1 }); }

  /** `onGameDay` with the Hawks game changed by `edits` (e.g. `{ granValue: 2, overtime: [2] }`).
      `rosterSize` cuts the roster to its first that-many players (`p0`...), so
      `onGameDayWith({ out: ['p9'] }, 10)` is nine here and a tenth marked out.
      `edits` may be a function of the game. `names` replaces the roster
      (`p0`...), `settings` is laid over the team's and `alone` drops the
      day's other games, `tiers` is `{ id: level }`. On the roster helper below,
      `tieBreak` is the odd minutes setting ('levels' or 'behind'), `rules` is laid
      over the game's constraints (`{ avoids: [['p0', 'p4']], minMinutes: { p0: 20 } }`). */
  async onGameDayWith(edits, rosterSize, { names, settings, alone, tiers, view } = {}) {
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    const record = gameDay();
    const [team] = record.teams;
    if (names) team.players = names.map((name, i) => ({ id: `p${i}`, name, number: '', tier: 3 }));
    if (settings) team.settings = { ...team.settings, ...settings };
    if (tiers) team.players = team.players.map(p => (p.id in tiers ? { ...p, tier: tiers[p.id] } : p));
    if (rosterSize) team.players = team.players.slice(0, rosterSize);
    const [day] = team.days;
    day.games = day.games.map((g, i) => (i === 0 ? { ...g, ...(typeof edits === 'function' ? edits(g) : edits) } : g));
    if (alone) day.games = day.games.slice(0, 1);
    await land(this.c, this.origin, { record, ready: TODAY_GAME_READY, ...view });
  }

  /** Game day with the team reshaped by `shape(team)` before the app opens:
      for a scenario that needs a started game, or a second day, beside the
      Hawks and Ravens. `ready` is the page's own signal, for a shape with no
      games on Today. */
  async onGameDayShaped(shape, ready = TODAY_GAME_READY) {
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    const record = structuredClone(gameDay()); // gameDay() shares RICH's games
    shape(record.teams[0]);
    await land(this.c, this.origin, { record, ready });
  }

  /** Game day with only the first game of the day, a roster of exactly `names`
      (`p0`...), 2 periods of 16 minutes, a sub every 4 minutes and
      `changing` players changing at once (#545's example). `edits` is laid
      over that game, e.g. `{ out: ['p1'] }`; `startingFive` is a Starting five
      rule, as ids. */
  async onGameDayWithRoster(names, { changing = 4, startingFive, rules, tiers, tieBreak, ...edits } = {}) {
    await this.onGameDayWith(g => ({
      periods: 2, periodMinutes: 16, granMode: 'everyN', granValue: 4, out: [], ...edits,
      ...(startingFive || rules ? { constraints: { ...g.constraints, ...rules, ...(startingFive ? { openingFive: startingFive } : {}) } } : {}),
    }), undefined, { names, tiers, settings: { maxSubs: changing, ...(tieBreak ? { tieBreak } : {}) }, alone: true });
  }

  /** The plan's "Stint by stint" table: who is on the floor each stint, as
      sorted arrays of the short names it shows. */
  async planFives() {
    return (await this.#stintCells('floor')).map(t => t.split(' ').sort());
  }

  /** The Plan sheet's player pickers, top to bottom (one per Platoon group, one for
      Closers): each one's picked players, by full name, in roster order. */
  picked() {
    return evalIn(this.c, `[...document.querySelectorAll('#stratbody .pick')]
      .map(p => [...p.querySelectorAll('button[aria-pressed="true"]')].map(b => b.getAttribute('aria-label')))`);
  }

  /** Tap `name` in the `n`th player picker on the Plan sheet (0-based), where
      several pickers show the same names. */
  async tapPicked(n, name, k = 0) {
    const { result } = await this.c.send('Runtime.evaluate', { expression: `[...(document.querySelectorAll('#stratbody .pick')[${n}]?.querySelectorAll('button') ?? [])]
      .filter(b => b.getAttribute('aria-label') === ${JSON.stringify(name)})[${k}] ?? null` });
    if (!result.objectId) throw new Error(`tapPicked ${n} ${JSON.stringify(name)}: no such tile`);
    await this.#tapObject(result.objectId, `${name} in picker ${n}`);
  }

  /** Which tile of the `n`th picker has focus, as its place in that picker (-1: none). */
  focusedTile(n) {
    return evalIn(this.c, `[...document.querySelectorAll('#stratbody .pick')[${n}].children].indexOf(document.activeElement)`);
  }

  /** Is the control named `name` inside the Plan sheet's visible box right now? */
  async inSheetView(name) {
    const found = (await this.#controls()).filter(x => x.name === name);
    if (found.length !== 1) throw new Error(`inSheetView ${JSON.stringify(name)}: ${found.length} controls`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: found[0].node });
    const { result } = await this.c.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () {
      const r = this.getBoundingClientRect(), s = document.getElementById('sheetPlanBody').getBoundingClientRect();
      return r.top >= s.top - 1 && r.bottom <= s.bottom + 1; }` });
    return result.value;
  }

  /** Scroll the `n`th picker's tile `name` to the middle of the screen, as a tap would. */
  async showPicked(n, name) {
    await evalIn(this.c, `[...document.querySelectorAll('#stratbody .pick')[${n}].querySelectorAll('button')]
      .find(b => b.getAttribute('aria-label') === ${JSON.stringify(name)}).scrollIntoView({ block: 'center' })`);
  }

  /** Scroll the control named `name` to the middle of the screen, as a tap would. */
  async show(name) {
    const found = (await this.#controls()).filter(x => x.name === name);
    if (found.length !== 1) throw new Error(`show ${JSON.stringify(name)}: ${found.length} controls`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: found[0].node });
    await this.c.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: "function () { this.scrollIntoView({ block: 'center' }); }" });
  }

  /** How far the Plan sheet is scrolled, in px. */
  sheetScroll() { return evalIn(this.c, `document.getElementById('sheetPlanBody').scrollTop`); }

  /** The farthest the Plan sheet can scroll right now, in px. */
  sheetScrollMax() { return evalIn(this.c, `(b => b.scrollHeight - b.clientHeight)(document.getElementById('sheetPlanBody'))`); }

  /** The Plan sheet's Rotation order list, top to bottom: each row's name. */
  orderList() {
    return evalIn(this.c, `[...document.querySelectorAll('#stratbody .orow')].map(r => r.querySelector('.prow-t').textContent)`);
  }

  /** The minutes each row of the Rotation order list shows, by name: `{ Avery: '20 min' }`.
      A row with no minutes line (out, running late, no plan) is left out. */
  orderMinutes() {
    return evalIn(this.c, `Object.fromEntries([...document.querySelectorAll('#stratbody .orow')]
      .map(r => [r.querySelector('.prow-t').textContent, r.querySelector('.ord-min')?.textContent ?? '']).filter(([, m]) => m))`);
  }

  /** The line under the Rotation order list: who built it and what the first five do. */
  orderFooter() { return evalIn(this.c, `[...document.querySelectorAll('#stratbody .pgrp-f')].at(-1).textContent`); }   // the footer is the last line; #570's pointer sits above the list

  /** The marks beside the Rotation order list's names: `{ name: 'Out' }`. */
  orderMarks() {
    return evalIn(this.c, `Object.fromEntries([...document.querySelectorAll('#stratbody .orow')]
      .map(r => [r.querySelector('.prow-t').textContent, r.querySelector('.ord-mark')?.textContent ?? '']).filter(([, m]) => m))`);
  }

  /** Who bench mode lists under Running late, top to bottom, by name; [] when the group is hidden. */
  runningLate() {
    return evalIn(this.c, `(() => {
      const sec = document.querySelector('#gmOutSec');
      if (!sec || sec.hidden) return [];
      return [...sec.querySelectorAll('.nm')].map(n => n.textContent);
    })()`);
  }

  /** Who bench mode lists once "Someone showed up?" is open, top to bottom, by name; []
      while it is closed or not shown (nobody is Out and not late). */
  showedUp() {
    return evalIn(this.c, `(() => {
      const list = document.querySelector('#gmShowed');
      if (!list || list.hidden || list.closest('[hidden]')) return [];
      return [...list.querySelectorAll('.nm')].map(n => n.textContent);
    })()`);
  }

  /** What the Who's here row for `name` says on its right: "Out" when the kid is off, '' when on. */
  whoMark(name) {
    return evalIn(this.c, `(() => {
      const row = [...document.querySelectorAll('#sheetWhoBody .who-row')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(name)});
      return row ? (row.querySelector('.prow-v')?.textContent ?? '') : null;
    })()`);
  }

  /** The width and height, in px, of the control a coach would call `name`. */
  async sizeOf(name) {
    const hit = (await this.#controls()).find(x => x.name === name);
    if (!hit) throw new Error(`sizeOf ${JSON.stringify(name)}: not on screen. On screen: ${JSON.stringify(await this.controls())}`);
    const { object } = await this.c.send('DOM.resolveNode', { backendNodeId: hit.node });
    const { result } = await this.c.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true,
      functionDeclaration: 'function () { const r = this.getBoundingClientRect(); return { width: r.width, height: r.height }; }' });
    return result.value;
  }

  /** `onGameDay` on a laptop-sized window, where Today and the game sit side by side. */
  async onGameDayWide() {
    this.errors.length = 0;
    await this.#setClock(SMOKE_CLOCK);
    await land(this.c, this.origin, { record: gameDay(), ready: TODAY_GAME_READY, width: 1280, height: 800, mobile: false });
  }
}

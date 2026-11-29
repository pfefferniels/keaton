// What the demo's pieces work with: the built app (dist/) in a headless
// Chromium window, gestures on it a frame at a time, and the frames as a
// video. Every frame is a screenshot taken after a step of the pointer or a
// key, so the video is as smooth as the steps are small and its pace is set
// by the frame counts here, not by how fast the machine is. A pointer, a
// ring while its button is down and the keys pressed are drawn over the
// window, since a browser's screenshot shows none of them.
import { chromium } from 'playwright';
import { preview } from 'vite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export const FPS = 30;
/** The window in CSS pixels, and how many device pixels each takes: 1920 × 1080. */
const VIEW = { width: 1280, height: 720 };
const SCALE = 1.5;
/** Frames the intro picture is shown for, and frames of its fade into the editor. */
const INTRO_FRAMES = 66;
const FADE_FRAMES = 27;

// The page's geometry, as score-render has it: page units of 1/4000 inch,
// origin at the paper's bottom-left corner, y up.

/** Page units per P3 unit, per scale step, and between the default places of neighbouring staves. */
export const P3_UNIT = 150;
export const STEP = 175;
export const GRID = 3150;
/** Page x of P3 = 0, and page y of the bottom line of staff 0 on the default grid. */
const LEFT = 2000;
const FIRST_BOTTOM = -3352 + GRID;

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
export const xy = (p) => [p.x, p.y];

/** The pointer, the ring, the keys and the intro picture, in the page. */
function overlay() {
  addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = `
      .demo-pointer { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; width: 22px; height: 22px; margin: -2px 0 0 -4px; }
      .demo-ring { position: fixed; left: 0; top: 0; z-index: 2147483646; pointer-events: none; width: 26px; height: 26px; margin: -13px 0 0 -13px;
        border-radius: 50%; background: rgba(37, 99, 235, 0.22); border: 1.5px solid rgba(37, 99, 235, 0.7); opacity: 0; }
      .demo-keys { position: fixed; left: 142px; top: 8px; z-index: 2147483645; pointer-events: none; display: flex; align-items: center; gap: 8px;
        height: 30px; padding: 0 12px 0 5px; border-radius: 8px; background: #111; color: #fff; font: 500 13px/1 system-ui, sans-serif; opacity: 0; }
      .demo-keys kbd { display: inline-block; min-width: 20px; padding: 4px 6px; border-radius: 5px; background: #fff; color: #111; font: 600 12px/1 ui-monospace, monospace; text-align: center; }
      .demo-intro { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; display: grid; place-items: center; background: #fff; }
      .demo-intro img { max-width: 88%; max-height: 82%; }
    `;
    document.head.append(style);
    const pointer = document.createElement('div');
    pointer.className = 'demo-pointer';
    pointer.innerHTML =
      '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M4.5 2.5v15.2l3.9-3.7 2.5 5.7 2.6-1.1-2.5-5.6h5.4z" fill="#111" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg>';
    const ring = document.createElement('div');
    ring.className = 'demo-ring';
    const keys = document.createElement('div');
    keys.className = 'demo-keys';
    document.body.append(ring, keys, pointer);
    const at = (e) => {
      const to = `translate(${e.clientX}px, ${e.clientY}px)`;
      pointer.style.transform = to;
      ring.style.transform = to;
    };
    addEventListener('pointermove', at, true);
    addEventListener('pointerdown', (e) => (at(e), (ring.style.opacity = '1')), true);
    addEventListener('pointerup', () => (ring.style.opacity = '0.45'), true);
    let intro = null;
    window.demo = {
      /** Covers the window with a picture; done once it can be painted. */
      intro(src) {
        intro = Object.assign(document.createElement('div'), { className: 'demo-intro' });
        const picture = Object.assign(new Image(), { src });
        intro.append(picture);
        document.body.append(intro);
        return picture.decode();
      },
      /** How much of the picture still shows: 1 all of it, 0 none, and it goes. */
      fade(opacity) {
        if (opacity > 0) intro.style.opacity = String(opacity);
        else intro.remove();
      },
      /** A dialog that is open lies over the whole page: the pointer and the ring go into it, to be seen. */
      raise() {
        const top = document.querySelector('dialog[open]') ?? document.body;
        if (pointer.parentElement !== top) top.append(ring, pointer);
      },
      ringOff: () => (ring.style.opacity = '0'),
      keys(caps, label) {
        keys.style.opacity = caps.length ? '1' : '0';
        keys.replaceChildren(...caps.map((c) => Object.assign(document.createElement('kbd'), { textContent: c })), label ?? '');
      },
    };
  });
}

/**
 * Opens the app in a window and starts the video `out` (none when `fast`:
 * the same gestures without frames, for working on a piece). `shots` keeps
 * a picture of the window after each step in that directory, and `stop`
 * ends after the step of that name.
 */
export async function open({ out, fast = false, shots = null, stop = null }) {
  const server = await preview({ preview: { port: 4179, strictPort: true } });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: SCALE });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const cdp = await page.context().newCDPSession(page);
  await page.addInitScript(overlay);

  // -------------------------------------------------------------------------
  // Frames

  const ffmpeg = fast
    ? null
    : spawn(
        'ffmpeg',
        ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out],
        { stdio: ['pipe', 'inherit', 'inherit'] },
      );
  let frameCount = 0;
  /** Frames the ring and the keys stay on for; counted down as frames are taken. */
  let ringFor = 0;
  let keysFor = 0;

  /** Takes a picture of the window and holds it for `n` frames. */
  async function frames(n = 1) {
    if (n <= 0) return;
    if (!fast) {
      await page.evaluate(() => (window.demo.raise(), new Promise((done) => requestAnimationFrame(() => done()))));
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, ...VIEW, scale: SCALE } });
      const png = Buffer.from(data, 'base64');
      for (let i = 0; i < n; i++) {
        if (!ffmpeg.stdin.write(png)) await once(ffmpeg.stdin, 'drain');
      }
      frameCount += n;
    }
    if (ringFor > 0 && (ringFor -= n) <= 0) await page.evaluate(() => window.demo.ringOff());
    if (keysFor > 0 && (keysFor -= n) <= 0) await page.evaluate(() => window.demo.keys([]));
  }

  // -------------------------------------------------------------------------
  // Gestures

  const pointer = { x: 640, y: 420 };
  /** How fast things go: above 1 for the stretches that repeat. The pointer takes fewer steps and what follows a gesture is held shorter. */
  let tempo = 1;
  /** Frames to hold, at the tempo in force. */
  const held = (n) => (n > 0 ? Math.max(1, Math.round(n / tempo)) : 0);

  /** Moves the pointer to a client position, a frame for each step; by default the further, the more steps. */
  async function move(x, y, steps) {
    const distance = Math.hypot(x - pointer.x, y - pointer.y);
    const count = Math.max(2, Math.round((steps ?? Math.max(3, Math.min(11, Math.round(3 + distance / 70)))) / tempo));
    const from = { ...pointer };
    for (let i = 1; i <= count; i++) {
      const t = ease(i / count);
      await page.mouse.move(from.x + (x - from.x) * t, from.y + (y - from.y) * t);
      await frames(1);
    }
    Object.assign(pointer, { x, y });
  }

  /** A click at a client position, with `keys` down (Shift: adds to the selection); `hold` frames follow. */
  async function click(x, y, hold = 3, keys = []) {
    await move(x, y);
    for (const k of keys) await page.keyboard.down(k);
    await page.mouse.down();
    await frames(1);
    await page.mouse.up();
    for (const k of keys) await page.keyboard.up(k);
    ringFor = 2;
    await frames(held(hold));
  }

  /** A drag from one client position to another. */
  async function drag(from, to, { steps, hold = 4, pause = 0 } = {}) {
    await move(from.x, from.y);
    await page.mouse.down();
    await frames(1);
    await move(to.x, to.y, steps ?? Math.max(5, Math.min(12, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / 30))));
    await frames(held(pause));
    await page.mouse.up();
    ringFor = 2;
    await frames(held(hold));
  }

  /** Shows keys as pressed, with what they do. */
  async function showKeys(caps, label = '') {
    await page.evaluate(([c, l]) => window.demo.keys(c, l), [caps, label]);
    keysFor = 22;
  }

  /** Presses a key (Playwright's name for it), shown as `caps` with what it does. */
  async function key(name, caps, label, hold = 5) {
    await showKeys(caps, label);
    await frames(1);
    await page.keyboard.press(name);
    await frames(held(hold));
  }

  /** Types into what has the focus, a frame for each character or two. */
  async function type(text, hold = 4) {
    let n = 0;
    for (const ch of text) {
      await page.keyboard.type(ch);
      if (++n % 2 === 0) await frames(1);
    }
    await frames(held(hold));
  }

  /** A click on an element of the window, at its middle. */
  async function clickOn(selector, hold = 4) {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`nothing to click: ${selector}`);
    await click(box.x + box.width / 2, box.y + box.height / 2, hold);
  }

  /** Scrolls the side panel until an element of it is in view. */
  async function reveal(selector) {
    const panel = await page.locator('#panel').boundingBox();
    for (let i = 0; i < 40; i++) {
      const box = await page.locator(selector).first().boundingBox();
      if (box && box.y > panel.y + 60 && box.y + box.height < panel.y + panel.height - 90) return;
      if (i === 0) await move(panel.x + panel.width / 2, panel.y + panel.height / 2);
      await page.mouse.wheel(0, box && box.y < panel.y + 60 ? -90 : 90);
      await frames(1);
    }
  }

  /** Sets a field of the side panel: scrolled into view, a click, the value, Enter. */
  async function field(selector, value) {
    await reveal(selector);
    await clickOn(selector, 3);
    await page.keyboard.press('ControlOrMeta+a');
    await type(value, 5);
    await key('Enter', ['↵'], '', 9);
  }

  /** Gives the keys back to the page when a field has them (the page's own keys do nothing then): Escape leaves the field. */
  async function leaveField() {
    const typing = await page.evaluate(() => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName ?? ''));
    if (typing) await key('Escape', ['Esc'], '', 2);
  }

  /** Clicks a button or a box of the side panel, scrolled into view. */
  async function press(selector, hold = 8) {
    await reveal(selector);
    await clickOn(selector, hold);
  }

  // -------------------------------------------------------------------------
  // Where things are on the screen

  /** Client pixels per page unit, and the client position of the paper's bottom-left corner. */
  const view = { scale: 1, x: 0, y: 0 };

  /** Reads the view off the pointer's place in the status line at two positions: after the page is shown, zoomed or scrolled. */
  async function calibrate() {
    const read = async (x, y, not) => {
      await page.mouse.move(x, y);
      await page.waitForFunction((old) => /^x\s+-?\d+\s+y\s+-?\d+/.test(document.getElementById('cursor').textContent) && document.getElementById('cursor').textContent !== old, not);
      const text = await page.textContent('#cursor');
      const [, px, py] = /^x\s+(-?\d+)\s+y\s+(-?\d+)/.exec(text);
      return { x: Number(px), y: Number(py), text };
    };
    const a = await read(300, 200, await page.textContent('#cursor'));
    const b = await read(900, 600, a.text);
    view.scale = 600 / (b.x - a.x);
    view.x = 300 - a.x * view.scale;
    view.y = 200 + a.y * view.scale;
    await page.mouse.move(pointer.x, pointer.y);
  }

  /** The staves by a name: their number and P4, once they are on the page. */
  const staves = {};

  /** Client position of a point of the paper: `x` page units from its left edge, `y` from its bottom. */
  const paper = (x, y) => ({ x: view.x + x * view.scale, y: view.y - y * view.scale });

  /** Page y of a level on a staff. */
  const levelY = (staff, level) => FIRST_BOTTOM + staves[staff].number * GRID + (staves[staff].p4 + level - 3) * STEP;

  /** Client position of P3 and a level on a staff. */
  const at = (staff, p3, level) => paper(LEFT + p3 * P3_UNIT, levelY(staff, level));

  /** Scale steps a staff's levels lie above another's. */
  const above = (staff, other) => (levelY(staff, 0) - levelY(other, 0)) / STEP;

  /** Names the staves on the page, from the top down. */
  async function nameStaves(names) {
    const found = (await items()).filter((i) => i.code === 8).sort((a, b) => b.staff - a.staff);
    if (found.length !== names.length) throw new Error(`${found.length} staves on the page, ${names.length} names`);
    names.forEach((name, i) => (staves[name] = { number: found[i].staff, p4: found[i].p4 }));
  }

  /** The selected item's handle of a name, once it is shown near client x (the selection follows the click a frame later). */
  async function handleOf(label, x) {
    const found = await page.waitForFunction(
      ([name, near]) => JSON.parse(document.getElementById('viewport').dataset.handles || '[]').find((h) => h.label === name && (near === null || Math.abs(h.x - near) < 3)),
      [label, x ?? null],
    );
    return found.jsonValue();
  }

  /** What the score holds, through the tools the app offers assistants (it does not show on the screen). */
  let rpc = 0;
  async function tool(name, input = {}) {
    const answer = await page.evaluate((m) => window.winscore.mcp(m), { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: input } });
    const text = answer?.result?.content?.find((c) => c.type === 'text')?.text;
    if (answer?.error || answer?.result?.isError) throw new Error(text ?? JSON.stringify(answer?.error));
    return JSON.parse(text);
  }
  const items = async () => (await tool('list_items', { limit: 500 })).items;
  /** The selected items, with their parameters and settings. */
  const selected = async () => tool('get_items', { ids: (await tool('get_document')).selection });

  // -------------------------------------------------------------------------
  // The steps of a piece

  let stepIndex = 0;
  let stopped = false;
  /** Runs a step of the demo; `stop` ends the piece after it. */
  async function step(name, run) {
    if (stopped) return;
    await run();
    stepIndex += 1;
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: path.join(shots, `${String(stepIndex).padStart(2, '0')}-${name}.png`) });
    }
    console.log(`${name}: ${frameCount} frames, ${(frameCount / FPS).toFixed(1)} s`);
    if (stop === name) stopped = true;
  }

  /** The app's start screen; with `intro` a picture first (the print a piece is set from), which fades into it. */
  async function start(intro) {
    await page.goto('http://localhost:4179/');
    await page.waitForSelector('#app[data-ready="true"]');
    await page.mouse.move(pointer.x, pointer.y);
    if (intro) {
      const kind = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.gif': 'gif', '.svg': 'svg+xml' }[path.extname(intro).toLowerCase()] ?? 'png';
      await page.evaluate((src) => window.demo.intro(src), `data:image/${kind};base64,${fs.readFileSync(intro).toString('base64')}`);
      await frames(INTRO_FRAMES);
      for (let i = 1; i <= FADE_FRAMES; i++) {
        await page.evaluate((opacity) => window.demo.fade(opacity), 1 - ease(i / FADE_FRAMES));
        await frames(1);
      }
    }
    await frames(20);
  }

  /** Ends the video and closes the window; throws what the page threw. */
  async function close() {
    if (ffmpeg) {
      await frames(1);
      ffmpeg.stdin.end();
      await once(ffmpeg, 'close');
    }
    await browser.close();
    await server.close();
    if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
    console.log(fast ? 'done (no frames)' : `${out}: ${frameCount} frames, ${(frameCount / FPS).toFixed(1)} s`);
  }

  return {
    page,
    start,
    close,
    step,
    frames,
    move,
    click,
    drag,
    key,
    showKeys,
    type,
    clickOn,
    reveal,
    field,
    leaveField,
    press,
    calibrate,
    view,
    staves,
    nameStaves,
    paper,
    at,
    above,
    handleOf,
    tool,
    items,
    selected,
    /** Sets how fast things go from here on: 1 as a rule, more for stretches that repeat. */
    pace: (to) => (tempo = to),
  };
}

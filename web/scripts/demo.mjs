// Records a screen video of the built app (dist/) in headless Chromium: a
// piece typeset from an empty page with the mouse and the keys alone, as
// someone at the editor would. The piece is no. 8 of the pieces for the palms
// in Kurtág's Játékok ("tenyerek egymás mellett"): clusters, drawn as large
// heads, on two systems.
//
//   npm run build && node scripts/demo.mjs [OUT.mp4] [intro=PICTURE] [fast] [stop=STEP] [shots=DIR]
//
// Every frame is a screenshot taken after a step of the pointer or a key,
// so the video is as smooth as the steps are small and its pace is set
// here (FPS, the frame counts below), not by how fast the machine is. A
// pointer and the keys pressed are drawn over the page, since a browser's
// screenshot shows neither. `intro=PICTURE` shows a picture first (the
// print the piece is set from), which fades into the editor. `fast` runs
// the same gestures without frames, `stop=STEP` ends after that step, and
// `shots=DIR` keeps a picture of the window after each step: for working on
// the script. Needs ffmpeg; CHROMIUM names another browser than Playwright's.
import { chromium } from 'playwright';
import { preview } from 'vite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const FAST = args.includes('fast');
const STOP = option('stop');
const SHOTS = option('shots');
const INTRO = option('intro');
const OUT = args.find((a) => a.endsWith('.mp4')) ?? 'demo.mp4';

const FPS = 30;
/** Frames the intro picture is shown for, and frames of its fade into the editor. */
const INTRO_FRAMES = 66;
const FADE_FRAMES = 27;
/** The window in CSS pixels, and how many device pixels each takes: 1920 × 1080. */
const VIEW = { width: 1280, height: 720 };
const SCALE = 1.5;

// ---------------------------------------------------------------------------
// The page's geometry, as score-render has it: page units of 1/4000 inch,
// origin at the paper's bottom-left corner, y up.

/** Page units per P3 unit, per scale step, and between the default places of neighbouring staves. */
const P3_UNIT = 150;
const STEP = 175;
const GRID = 3150;
/** Page x of P3 = 0, and page y of the bottom line of staff 0 on the default grid. */
const LEFT = 2000;
const FIRST_BOTTOM = -3352 + GRID;

// ---------------------------------------------------------------------------

const server = await preview({ preview: { port: 4179, strictPort: true } });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: SCALE });
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
const cdp = await page.context().newCDPSession(page);

// The pointer, a ring while its button is down, and the keys pressed.
await page.addInitScript(() => {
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
      ringOff: () => (ring.style.opacity = '0'),
      keys(caps, label) {
        keys.style.opacity = caps.length ? '1' : '0';
        keys.replaceChildren(...caps.map((c) => Object.assign(document.createElement('kbd'), { textContent: c })), label ?? '');
      },
    };
  });
});

// ---------------------------------------------------------------------------
// Frames

const ffmpeg = FAST
  ? null
  : spawn(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT],
      { stdio: ['pipe', 'inherit', 'inherit'] },
    );
let frameCount = 0;
/** Frames the ring and the keys stay on for; counted down as frames are taken. */
let ringFor = 0;
let keysFor = 0;

/** Takes a picture of the window and holds it for `n` frames. */
async function frames(n = 1) {
  if (n <= 0) return;
  if (!FAST) {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())));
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

// ---------------------------------------------------------------------------
// Gestures

const pointer = { x: 640, y: 420 };
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
/** How fast the pointer moves: above 1 for the stretches that repeat. */
let tempo = 1;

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

/** A click at a client position; `hold` frames follow. */
async function click(x, y, hold = 3) {
  await move(x, y);
  await page.mouse.down();
  await frames(1);
  await page.mouse.up();
  ringFor = 2;
  await frames(hold);
}

/** A drag from one client position to another. */
async function drag(from, to, { steps, hold = 4, pause = 0 } = {}) {
  await move(from.x, from.y);
  await page.mouse.down();
  await frames(1);
  await move(to.x, to.y, steps ?? Math.max(5, Math.min(12, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / 30))));
  await frames(pause);
  await page.mouse.up();
  ringFor = 2;
  await frames(hold);
}

/** Presses a key (Playwright's name for it), shown as `caps` with what it does. */
async function key(name, caps, label, hold = 5) {
  await page.evaluate(([c, l]) => window.demo.keys(c, l), [caps, label ?? '']);
  keysFor = 22;
  await frames(1);
  await page.keyboard.press(name);
  await frames(hold);
}

/** Types into what has the focus, a frame for each character or two. */
async function type(text, hold = 4) {
  let n = 0;
  for (const ch of text) {
    await page.keyboard.type(ch);
    if (++n % 2 === 0) await frames(1);
  }
  await frames(hold);
}

/** A click on an element of the window, at its middle. */
async function clickOn(selector, hold = 4) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`nothing to click: ${selector}`);
  await click(box.x + box.width / 2, box.y + box.height / 2, hold);
}

/** Scrolls the side panel until an element of it is in view, then sets a field of it: a click, the value, Enter. */
async function field(selector, value) {
  const panel = await page.locator('#panel').boundingBox();
  for (let i = 0; i < 40; i++) {
    const box = await page.locator(selector).boundingBox();
    if (box && box.y > panel.y + 60 && box.y + box.height < panel.y + panel.height - 90) break;
    if (i === 0) await move(panel.x + panel.width / 2, panel.y + panel.height / 2);
    await page.mouse.wheel(0, box && box.y < panel.y + 60 ? -90 : 90);
    await frames(1);
  }
  await clickOn(selector, 3);
  await page.keyboard.press('ControlOrMeta+a');
  await type(value, 5);
  await key('Enter', ['↵'], '', 9);
}

// ---------------------------------------------------------------------------
// Where things are on the screen

/** Client pixels per page unit, and the client position of the paper's bottom-left corner. */
const view = { scale: 1, x: 0, y: 0 };

/** Reads the view off the pointer's place in the status line at two positions. */
async function calibrate() {
  const read = async (x, y) => {
    await page.mouse.move(x, y);
    await page.waitForFunction(() => /^x\s+-?\d+\s+y\s+-?\d+/.test(document.getElementById('cursor').textContent));
    const [, px, py] = /^x\s+(-?\d+)\s+y\s+(-?\d+)/.exec(await page.textContent('#cursor'));
    return { x: Number(px), y: Number(py) };
  };
  const a = await read(200, 200);
  const b = await read(900, 600);
  view.scale = 700 / (b.x - a.x);
  view.x = 200 - a.x * view.scale;
  view.y = 200 + a.y * view.scale;
  await page.mouse.move(pointer.x, pointer.y);
}

/** The staves by a name: their number and P4, once they are on the page. */
const staves = {};

/** Client position of P3 and a level on a staff. */
function at(staff, p3, level) {
  const s = staves[staff];
  const y = FIRST_BOTTOM + s.number * GRID + (s.p4 + level - 3) * STEP;
  return { x: view.x + (LEFT + p3 * P3_UNIT) * view.scale, y: view.y - y * view.scale };
}

/** The selected item's handle of a name, once it is shown at client x (the selection follows the click a frame later). */
async function handleOf(label, x) {
  const found = await page.waitForFunction(
    ([name, near]) => JSON.parse(document.getElementById('viewport').dataset.handles || '[]').find((h) => h.label === name && Math.abs(h.x - near) < 3),
    [label, x],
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

// ---------------------------------------------------------------------------
// The steps

let stepIndex = 0;
/** Runs a step of the demo; `stop=NAME` ends after it. */
async function step(name, run) {
  if (step.done) return;
  await run();
  stepIndex += 1;
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${String(stepIndex).padStart(2, '0')}-${name}.png`) });
  }
  console.log(`${name}: ${frameCount} frames, ${(frameCount / FPS).toFixed(1)} s`);
  if (STOP === name) step.done = true;
}

/** The four staves by name: the upper and the lower one of each system. */
const U1 = 'u1';
const L1 = 'l1';
const U2 = 'u2';
const L2 = 'l2';
/** The clusters: notes of this size and width. */
const HEAD = { size: 3.5, width: 0.8 };
/** One step of a note's stem under its handle: half a step of the note's own size, in scale steps. */
const STEM_UNIT = HEAD.size / 2;
/** A cluster's width in P3 units: its stem stands at its left edge when down, at its right edge when up. */
const HEAD_WIDTH = (425 / P3_UNIT) * HEAD.size * HEAD.width;

/**
 * The piece, a beam at a time: the staff the beam hangs on, which way the
 * stems go, the levels of the beam at its first and last stem (the edge the
 * stems end at), and its clusters, each [staff, P3 of its left edge, level].
 * The levels are the print's to within a step, chosen so that each stem can
 * end in its beam.
 */
const GROUPS = [
  { on: L1, stems: 'down', beam: [1, 1], notes: [[U1, 11, 6], [L1, 24, 12], [U1, 35, 6], [L1, 49, 12]] },
  { on: L1, stems: 'down', beam: [0, 0], notes: [[U1, 70, 5], [L1, 84, 11], [U1, 97, 3], [L1, 107.5, 11]] },
  { on: L1, stems: 'down', beam: [0, -2], notes: [[U1, 131, 5], [L1, 148.5, 12], [U1, 162.5, 16], [L1, 177, 12]] },
  { on: L2, stems: 'down', beam: [-1, -1], notes: [[U2, 9, 6], [L2, 18, 12], [U2, 30, 18], [U2, 40, -1]] },
  { on: L2, stems: 'down', beam: [-1, -1], notes: [[U2, 56, 18], [L2, 67, 12], [U2, 79.5, 6], [L2, 91, 12]] },
  { on: U2, stems: 'up', beam: [17, 15], notes: [[U2, 110, 6], [L2, 119, 10], [U2, 133, 3], [L2, 143, -4]] },
  { on: U2, stems: 'up', beam: [13, 14], notes: [[U2, 155.5, -3], [L2, 164, -4], [U2, 175, 3], [L2, 186, 9]] },
];
/** Barlines by type (the Barline mode's option): [upper staff, lower staff, P3]. */
const BARS = [
  ['5', [[U1, L1, 63.5], [U1, L1, 125], [U2, L2, 104.5]]],
  ['3', [[U1, L1, 200], [U2, L2, 200]]],
  ['7', [[U2, L2, 52], [U2, L2, 153.2]]],
];
/** Clefs that change within the line. */
const CLEFS = [
  ['treble', L1, 42],
  ['treble', U1, 115.5],
  ['treble', L1, 141.5],
  ['bass', L1, 78],
  ['bass', U1, 91],
  ['bass', L2, 113],
  ['bass', U2, 127.7],
];
/** Octave signs: the mode's kind, staff, from and to (P3), level. */
const OTTAVAS = [
  ['OVA', U2, 37.5, 48, 4],
  ['OBA', L2, 154.5, 164, 10],
];
/** Texts: what is typed, and where it begins. */
const TEXTS = [
  ['(tenyerek egymás mellett)', U1, 73, 35],
  ['(handflächen nebeneinander)', U1, 29, 29],
  ['(one palm beside the other)', U1, 111, 29],
  ['8', U1, 0.5, 14],
  ['a)', U1, 7, 14],
  ['b)', U1, 66, 14],
  ['c)', U1, 127, 14],
  ['d)', U2, 8, 14],
  ['e)', U2, 106, 14],
];
const xy = (p) => [p.x, p.y];

/** P3 of a note's stem in a group. */
const stemAt = (group, p3) => p3 + (group.stems === 'up' ? HEAD_WIDTH : 0);

/** A group's beam: P3 and level of its ends, at its first and last stem. */
function beamEnds(group) {
  return [0, 1].map((i) => [stemAt(group, group.notes.at(-i)[1]), group.beam[i]]);
}

/** Scale steps a staff's levels lie above another's. */
const above = (staff, other) => ((staves[staff].number - staves[other].number) * GRID) / STEP + staves[staff].p4 - staves[other].p4;

/**
 * Where a note's stem is to end so that it ends in its group's beam: the
 * level on the note's staff, and the stem length (P8) that reaches it. The
 * handle sets P8 in halves, STEM_UNIT scale steps each for these heads; the
 * beam is one step thick, from the edge it was dragged at back towards the
 * notes.
 */
function stemFit(group, [staff, p3, level]) {
  const [[x0, y0], [x1, y1]] = beamEnds(group);
  const edge = y0 + ((y1 - y0) * (stemAt(group, p3) - x0)) / (x1 - x0);
  const reach = Math.abs(edge - (level + above(staff, group.on)));
  const halves = Math.floor(reach / STEM_UNIT + 1e-6);
  const inside = reach - halves * STEM_UNIT;
  if (inside > 0.9) throw new Error(`the stem of the note at ${staff} ${p3} would end ${inside.toFixed(2)} steps inside its beam: move it or the beam`);
  const length = halves * STEM_UNIT;
  return { end: level + (group.stems === 'up' ? length : -length), p8: halves / 2 - 7, inside };
}

try {
  await page.goto('http://localhost:4179/');
  await page.waitForSelector('#app[data-ready="true"]');
  await page.mouse.move(pointer.x, pointer.y);
  if (INTRO) {
    // The print first, then a cross-fade into the editor.
    const kind = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.gif': 'gif', '.svg': 'svg+xml' }[path.extname(INTRO).toLowerCase()] ?? 'png';
    await page.evaluate((src) => window.demo.intro(src), `data:image/${kind};base64,${fs.readFileSync(INTRO).toString('base64')}`);
    await frames(INTRO_FRAMES);
    for (let i = 1; i <= FADE_FRAMES; i++) {
      await page.evaluate((opacity) => window.demo.fade(opacity), 1 - ease(i / FADE_FRAMES));
      await frames(1);
    }
  }
  await frames(20);

  await step('new', async () => {
    await clickOn('#start-new', 8);
    await page.focus('#viewport');
    await calibrate();
  });

  // Four staves, from the top: the two systems.
  await step('staves', async () => {
    await key('f', ['F'], 'Staff');
    const x = view.x + (LEFT + 100 * P3_UNIT) * view.scale;
    const top = view.y - 56000 * view.scale;
    for (const [name, down] of [[U1, 6850], [L1, 10350], [U2, 15250], [L2, 18750]]) {
      await click(x + (name === U1 ? 0 : 20), top + down * view.scale, 4);
    }
    const found = (await items()).filter((i) => i.code === 8).sort((a, b) => b.staff - a.staff);
    [U1, L1, U2, L2].forEach((name, i) => (staves[name] = { number: found[i].staff, p4: found[i].p4 }));
  });

  // Each system's line at the left and its brace, then the clefs.
  await step('systems', async () => {
    await key('b', ['B'], 'Barline');
    for (const [upper, lower] of [[U1, L1], [U2, L2]]) await drag(at(lower, 0, 7), at(upper, 0, 7));
    await clickOn('[data-option="barline:8"]');
    for (const [upper, lower] of [[U1, L1], [U2, L2]]) await drag(at(lower, 0, 7), at(upper, 0, 7));
  });

  await step('clefs', async () => {
    await key('c', ['C'], 'Clef');
    await click(...xy(at(U1, 3, 7)));
    await click(...xy(at(U2, 3, 7)));
    await click(...xy(at(L2, 3, 7)));
    await key('2', ['2'], 'Bass');
    await click(...xy(at(L1, 3, 7)));
  });

  // The clusters, as ordinary notes first: stems down, in e) up.
  await step('notes', async () => {
    await key('n', ['N'], 'Note');
    let stems = '';
    for (const group of GROUPS) {
      if (group.stems !== stems) await clickOn(`[data-option="stem:${(stems = group.stems)}"]`);
      for (const [staff, p3, level] of group.notes) await click(...xy(at(staff, p3, level)), 2);
    }
  });

  // All the notes at once: large, a little narrower, and without ledger lines.
  await step('clusters', async () => {
    await key('Escape', ['Esc'], 'Select');
    await key('Meta+a', ['⌘', 'A'], 'Select all', 8);
    await clickOn('.item-kinds button:has-text("Note")', 8);
    await field('#p15', '3.5');
    await field('#p20', '0.8');
    await field('#p7', '-2');
    await click(...xy(at(U1, 60, 26)), 6);
  });

  // A beam for each group, dragged where it is to lie: below the staves stems go down, above them up.
  await step('beams', async () => {
    await key('g', ['G'], 'Beam');
    for (const group of GROUPS) {
      const [from, to] = beamEnds(group);
      await drag(at(group.on, from[0], from[1]), at(group.on, to[0], to[1]));
    }
  });

  // Each stem, by its handle, to its beam.
  await step('stems', async () => {
    await key('Escape', ['Esc'], 'Select');
    for (const [index, group] of GROUPS.entries()) {
      // The first group at leisure, the others faster.
      tempo = index === 0 ? 1 : 1.6;
      for (const note of group.notes) {
        const [staff, p3, level] = note;
        const fit = stemFit(group, note);
        await click(...xy(at(staff, p3 + HEAD_WIDTH / 2, level)), 1);
        const handle = await handleOf('Stem', at(staff, stemAt(group, p3), level).x);
        await drag(handle, { x: handle.x, y: at(staff, 0, fit.end).y }, { hold: 2 });
        const [made] = await tool('get_items', { ids: (await tool('get_document')).selection });
        const p8 = made?.settings?.['Stem length'];
        if (Math.abs(p8 - fit.p8) > 0.01) throw new Error(`the stem of the note at ${staff} ${p3} has length ${p8}, not ${fit.p8}`);
      }
    }
    tempo = 1;
  });

  // Repeat signs and dashed barlines through both staves, then the clefs that change on the way.
  await step('barlines', async () => {
    await key('b', ['B'], 'Barline');
    for (const [kind, bars] of BARS) {
      await clickOn(`[data-option="barline:${kind}"]`, 3);
      for (const [upper, lower, p3] of bars) await drag(at(lower, p3, 7), at(upper, p3, 7), { hold: 3 });
    }
  });

  await step('clef-changes', async () => {
    await key('c', ['C'], 'Clef');
    let kind = '';
    for (const [type, staff, p3] of CLEFS) {
      if (type !== kind) await key(type === 'treble' ? '1' : '2', [type === 'treble' ? '1' : '2'], type === 'treble' ? 'Treble' : 'Bass', 3);
      kind = type;
      await click(...xy(at(staff, p3, 7)), 3);
    }
  });

  // An octave higher, an octave lower.
  await step('ottavas', async () => {
    await key('o', ['O'], 'Ottava');
    for (const [kind, staff, from, to, level] of OTTAVAS) {
      await clickOn(`[data-option="kind:${kind}"]`, 3);
      await drag(at(staff, from, level), at(staff, to, level));
    }
  });

  await step('texts', async () => {
    await key('t', ['T'], 'Text');
    for (const [text, staff, p3, level] of TEXTS) {
      await click(...xy(at(staff, p3, level)), 3);
      await type(text, 3);
      await key('Enter', ['↵'], '', 4);
    }
  });

  await step('end', async () => {
    await key('Escape', ['Esc'], 'Select');
    await click(...xy(at(L2, 100, -12)), 2);
    await move(1110, 420);
    await frames(75);
  });
} finally {
  await frames(1);
  if (ffmpeg) {
    ffmpeg.stdin.end();
    await once(ffmpeg, 'close');
  }
  await browser.close();
  await server.close();
}
if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
console.log(FAST ? 'done (no frames)' : `${OUT}: ${frameCount} frames, ${(frameCount / FPS).toFixed(1)} s`);

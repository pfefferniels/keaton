// End-to-end check of the built app (dist/) in headless Chromium: start a
// new score and put a staff and notes on it with the insertion modes; open a
// sample, click a staff line, edit a parameter, insert notes, slurs and clefs
// with the mouse, drag handles and guides, answer group commands, save.
// Set stems, transpose and copy staves from the panel; draw a symbol, change it, save it and open it elsewhere.
// Open several files as the pages of one score, change between them, copy
// from one to another and save them all. Then the same app on a phone: its layout, touch gestures and the list of
// commands.
import { chromium } from 'playwright';
import { preview } from 'vite';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = await preview({ preview: { port: 4178, strictPort: true } });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  /** Runs the command `action` (its `data-action`) of menu `menu` from the list the `?` dialog shows. */
  const menu = async (name, action) => {
    await page.click('#help');
    await page.click(`.command-list section:has(h3:text-is("${name.charAt(0).toUpperCase()}${name.slice(1)}")) [data-action="${action}"]`);
  };
  /** Selects item `index` (numbered from 0, as the panel does), scrolled into view, and gives the keyboard to the page. */
  const pick = async (index) => {
    await page.evaluate((i) => window.keaton.select([i]), index);
    await page.focus('#viewport');
  };
  /** A point on the screen where a click selects item `index`, found on a grid across its box from the middle out. */
  const spotOf = async (index) => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('viewport').dataset.selection === '');
    await pick(index);
    await page.waitForFunction(() => document.getElementById('viewport').dataset.selection !== '');
    const box = JSON.parse(await page.getAttribute('#viewport', 'data-selection'));
    const steps = [0.5, 0.3, 0.7, 0.1, 0.9];
    for (const fy of steps) {
      for (const fx of steps) {
        const spot = { x: box.x + box.width * fx, y: box.y + box.height * fy };
        await page.keyboard.press('Escape');
        await page.mouse.click(spot.x, spot.y);
        if ((await page.textContent('#item h2')).startsWith(`Item ${index} `)) return spot;
      }
    }
    throw new Error(`no click in its box selects item ${index}`);
  };

  // Without a sample in the URL the start screen offers a new score, a file and the samples.
  await page.goto('http://localhost:4178/');
  await page.waitForSelector('#app[data-ready="true"]');
  assert.ok(await page.isVisible('#start'));
  assert.ok(await page.isHidden('#panel'));
  assert.deepEqual(await page.locator('#start button').allTextContents(), ['New score', 'Open…']);

  // A new score is empty; F puts a staff where the paper is clicked, and N notes on it, each where it is clicked.
  await page.click('#start-new');
  assert.ok(await page.isHidden('#start'));
  assert.equal(await page.textContent('#status'), 'untitled.mus');
  assert.equal(await page.getAttribute('#app', 'data-items'), '0');
  assert.ok(await page.isVisible('#empty-hint'));
  assert.ok(await page.isVisible('#palette'));
  const blank = await page.evaluate(() => {
    const r = document.getElementById('viewport').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  });
  await page.focus('#viewport');
  await page.keyboard.press('f');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), 'staff');
  await page.mouse.move(blank.x, blank.y);
  await page.waitForFunction(() => /^New staff \d+$/.test(document.getElementById('stage').dataset.preview));
  await page.mouse.click(blank.x, blank.y);
  assert.equal(await page.getAttribute('#app', 'data-items'), '1');
  assert.match(await page.textContent('#item h2'), /^Item 0 · Staff/);
  await page.keyboard.press('n');
  for (let i = 0; i < 4; i++) await page.mouse.click(blank.x - 150 + 60 * i, blank.y);
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), '');
  await page.waitForFunction(() => document.getElementById('app').dataset.items === '5');
  assert.ok(await page.isHidden('#empty-hint'));
  assert.equal(await page.textContent('#doc-state'), 'Unsaved changes');
  const [fresh] = await Promise.all([page.waitForEvent('download'), menu('file', 'save')]);
  assert.equal(fresh.suggestedFilename(), 'untitled.mus');
  const freshBytes = fs.readFileSync(await fresh.path());
  assert.equal(freshBytes.readUInt16LE(0) * 4 + 2, freshBytes.length);
  assert.equal(await page.textContent('#doc-state'), '');

  // Opening another score asks before unsaved changes are thrown away.
  await pick(1);
  await page.keyboard.press('Delete');
  assert.equal(await page.getAttribute('#app', 'data-items'), '4');
  page.once('dialog', (dialog) => dialog.dismiss());
  await menu('file', 'new');
  assert.equal(await page.getAttribute('#app', 'data-items'), '4');
  page.once('dialog', (dialog) => dialog.accept());
  await menu('file', 'new');
  assert.equal(await page.getAttribute('#app', 'data-items'), '0');

  // There is no menu bar and no command field: `?` lists every command, as the menus had them, and
  // Escape closes it.
  assert.equal(await page.locator('.menubar').count(), 0);
  await page.click('#help');
  assert.ok((await page.locator('.command-list .command').count()) > 30);
  assert.equal(await page.getAttribute('.command-list [data-action="panel"]', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('.command-list [data-action="tool:note"]', 'aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#shortcuts-dialog'));
  assert.equal(await page.locator('.ai-prompt, .ai-input').count(), 0);

  // Staves of other than five lines, and what crosses them. F with "1 line" puts a staff of one
  // line where it is clicked (P7 301); a barline dragged from a five-line staff below up to it ends
  // on the lines they have (P10, P11), as its preview shows.
  // The primary selected item's parameters, which the panel shows only as settings, through the MCP server's test hook.
  const paramsOn = (on, ...ns) =>
    on.evaluate(async (ns) => {
      const call = async (name, args) =>
        JSON.parse((await window.keaton.mcp({ jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name, arguments: args } })).result.content[0].text);
      const { selection } = await call('get_document', {});
      const [item] = await call('get_items', { ids: selection.slice(-1) });
      return ns.map((n) => item.params[n - 1] ?? 0);
    }, ns);
  const params = (...ns) => paramsOn(page, ...ns);
  await page.focus('#viewport');
  await page.keyboard.press('f');
  await page.click('[data-option="lines:301"]');
  await page.mouse.click(blank.x, blank.y);
  assert.deepEqual(await params(7), [301]);
  await page.click('[data-option="lines:0"]');
  await page.mouse.click(blank.x, blank.y + 150);
  assert.equal(await page.getAttribute('#app', 'data-items'), '2');
  await page.keyboard.press('b');
  await page.mouse.move(blank.x - 100, blank.y + 150);
  await page.mouse.down();
  await page.mouse.move(blank.x - 100, blank.y, { steps: 5 });
  await page.mouse.up();
  assert.match(await page.textContent('#item h2'), /^Item \d+ · Barline/);
  assert.deepEqual(await params(10, 11), [3, 7]);
  // A line dragged straight down is a vertical one, where it was pressed, from the lower level to the higher.
  await page.keyboard.press('l');
  await page.mouse.move(blank.x + 100, blank.y + 20);
  await page.mouse.down();
  await page.mouse.move(blank.x + 100, blank.y + 120, { steps: 5 });
  await page.mouse.up();
  assert.match(await page.textContent('#item h2'), /^Item \d+ · Line/);
  const upright = await params(3, 4, 5, 6);
  assert.ok(upright[3] === upright[0] && upright[2] > upright[1], `a vertical line: P3 P4 P5 P6 ${upright}`);
  // A symbol of the music font comes at the size it has in music, a quarter of its library size.
  await page.keyboard.press('y');
  await page.waitForSelector('#symbol-dialog[open]');
  await page.fill('#symbol-search', 'sharp');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /sharp/.test(document.querySelector('[data-option="symbol"]')?.textContent ?? ''));
  await page.mouse.click(blank.x + 200, blank.y + 150);
  assert.deepEqual(await params(5, 6), [7, 0.25]);
  // After a value typed into a field of the panel and Escape, ⌘C copies the item, not the field's text.
  await page.click('#p6');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('0.3');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => document.getElementById('app').dataset.items === '6');
  page.once('dialog', (dialog) => dialog.accept());
  await menu('file', 'new');
  assert.equal(await page.getAttribute('#app', 'data-items'), '0');

  await page.goto('http://localhost:4178/?sample=mozart.mus&zoom=400');
  await page.waitForSelector('#app[data-ready="true"]');

  // At 400 % the staff does not fit, so selecting it with `I 3` scrolls it
  // to the middle of the view. Clicks down the centre column then hit one of
  // its lines (spaced about 33 px at this zoom).
  await pick(2);
  assert.equal(await page.textContent('#item h2'), 'Item 2 · Staff');
  await page.keyboard.press('Escape');
  assert.equal(await page.textContent('#item h2'), 'Nothing selected');
  const centre = await page.evaluate(() => {
    const r = document.getElementById('viewport').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const offsets = Array.from({ length: 41 }, (_, i) => (i - 20) * 6);
  const titles = [];
  for (const dy of offsets) {
    await page.mouse.click(centre.x, centre.y + dy);
    titles.push(await page.textContent('#item h2'));
  }
  assert.ok(titles.includes('Item 2 · Staff'), `clicks selected ${[...new Set(titles)]}`);
  assert.ok(titles.includes('Nothing selected'));
  const onStaff = { x: centre.x, y: centre.y + offsets[titles.indexOf('Item 2 · Staff')] };
  await pick(2);
  assert.match(await page.textContent('#cursor'), /^x \d+ {2}y \d+/);

  // Keyboard nudges, undo and redo.
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.inputValue('#p4'), '25');
  await page.click('#undo');
  assert.equal(await page.inputValue('#p4'), '24');
  await page.keyboard.press('Control+y');
  assert.equal(await page.inputValue('#p4'), '25');
  await page.keyboard.press('Control+z');
  assert.equal(await page.inputValue('#p4'), '24');

  // Dragging the selected staff to the right changes P3; undo restores it.
  await page.mouse.move(onStaff.x, onStaff.y);
  await page.mouse.down();
  await page.mouse.move(onStaff.x + 60, onStaff.y, { steps: 6 });
  await page.mouse.up();
  const draggedP3 = Number(await page.inputValue('#p3'));
  assert.ok(draggedP3 > 3 && draggedP3 < 5, `P3 after drag: ${draggedP3}`);
  await page.keyboard.press('Control+z');
  assert.equal(await page.inputValue('#p3'), '0');

  // Insertion modes. N, then a click puts a note on the staff nearest the pointer, at the height
  // clicked, selected, as one undo step; the preview says what it will be, and 4 makes it an eighth.
  // A click a line higher puts the next note two steps higher.
  await page.keyboard.press('Escape');
  await page.focus('#viewport');
  await page.keyboard.press('n');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), 'note');
  assert.equal(await page.getAttribute('.palette [data-tool="note"]', 'aria-pressed'), 'true');
  const noteAt = { x: onStaff.x + 40, y: onStaff.y };
  await page.mouse.move(noteAt.x, noteAt.y);
  await page.waitForFunction(() => /· quarter · staff 1$/.test(document.getElementById('stage').dataset.preview));
  await page.keyboard.press('4');
  assert.equal(await page.getAttribute('[data-option="value:4"]', 'aria-pressed'), 'true');
  await page.waitForFunction(() => /· eighth · staff 1$/.test(document.getElementById('stage').dataset.preview));
  await page.mouse.click(noteAt.x, noteAt.y);
  assert.equal(await page.getAttribute('#app', 'data-items'), '345');
  assert.equal(await page.textContent('#item h2'), 'Item 344 · Note');
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Insert note /);
  assert.deepEqual(await params(2, 7), [1, 0.5]);
  const [firstLevel] = await params(4);
  // Staff lines lie about 33 px apart at 400 %.
  await page.mouse.click(noteAt.x + 40, noteAt.y - 33);
  assert.equal(await page.textContent('#item h2'), 'Item 345 · Note');
  assert.deepEqual(await params(4), [firstLevel + 2]);
  // S draws a slur from where the button goes down to where it comes up.
  await page.keyboard.press('s');
  await page.mouse.move(noteAt.x, noteAt.y - 60);
  await page.mouse.down();
  await page.mouse.move(noteAt.x + 100, noteAt.y - 60, { steps: 5 });
  assert.match(await page.getAttribute('#stage', 'data-preview'), /^Slur, curving up · staff 1$/);
  await page.mouse.up();
  assert.equal(await page.textContent('#item h2'), 'Item 346 · Slur, tie, ending');
  const [slurP3, slurP6] = await params(3, 6);
  assert.ok(slurP6 - slurP3 > 5 && slurP6 - slurP3 < 9, `the slur spans the drag: P3 ${slurP3}, P6 ${slurP6}`);
  // Esc goes back to selecting, the new item still selected; each insertion undoes on its own.
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), '');
  assert.equal(await page.textContent('#item h2'), 'Item 346 · Slur, tie, ending');
  for (let i = 0; i < 3; i++) await page.click('#undo');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  // G draws a beam where it is dragged. SCORE places a beam by the notes it joins, a stem's length
  // (7 steps) away, and for stems up a head's width to the left of where it is drawn.
  await page.keyboard.press('g');
  const beamOf = async (stems) => {
    await page.click(`[data-option="stems:${stems}"]`);
    await page.mouse.move(noteAt.x, noteAt.y);
    await page.mouse.down();
    await page.mouse.move(noteAt.x + 100, noteAt.y, { steps: 5 });
    assert.equal(await page.getAttribute('#stage', 'data-preview'), 'Beam (1) · staff 1');
    await page.mouse.up();
    assert.equal(await page.textContent('#item h2'), 'Item 344 · Beam');
    const [p3, p4, p5, p6, p7] = await params(3, 4, 5, 6, 7);
    await page.click('#undo');
    return { p3, p4, p5, p6, p7 };
  };
  const beamDown = await beamOf('down');
  const beamUp = await beamOf('up');
  assert.deepEqual([beamDown.p4, beamDown.p5, beamDown.p7], [firstLevel + 7, firstLevel + 7, 21]);
  assert.deepEqual([beamUp.p4, beamUp.p5, beamUp.p7], [firstLevel - 7, firstLevel - 7, 11]);
  // A head is 17/6 P3 units wide on a staff of size 1; this one's size is 0.9.
  assert.ok(Math.abs(beamDown.p3 - beamUp.p3 - (17 / 6) * 0.9) < 0.02, `a head's width apart: P3 ${beamDown.p3} for stems down, ${beamUp.p3} for stems up`);
  assert.ok(Math.abs(beamDown.p6 - beamDown.p3 - (beamUp.p6 - beamUp.p3)) < 0.02, 'both beams span the drag');
  await page.click('[data-option="stems:auto"]');
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  // Insert lists the modes; one chosen there waits for the click. A clef clicked mid-staff is a small one.
  await menu('insert', 'tool:clef');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), 'clef');
  await page.click('[data-option="clef:1"]');
  await page.mouse.click(noteAt.x, noteAt.y);
  assert.equal(await page.textContent('#item h2'), 'Item 344 · Clef');
  assert.deepEqual(await params(4, 5), [100, 1]);
  await page.keyboard.press('v');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), '');
  await page.click('#undo');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  await pick(2);

  // Enter on the page moves edit mode to the next item, as in WinScore.
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#item h2'), 'Item 3 · Clef');
  await pick(2);

  // The panel's buttons send WinScore's edit-mode commands to the selection.
  await page.click('#item [data-command="U1"]');
  assert.equal(await page.inputValue('#p4'), '25');
  await page.click('#undo');
  assert.equal(await page.inputValue('#p4'), '24');

  // The panel's settings read and write a note's packed parameters: item 4 is
  // a beamed sixteenth G2 (P4 3), stem up (P5 10), after a bass clef.
  await pick(4);
  assert.equal(await page.inputValue('#f-pitch'), 'G2');
  await page.fill('#f-pitch', 'F#3');
  await page.press('#f-pitch', 'Enter');
  assert.equal(await page.inputValue('#f-pitch'), 'F♯3');
  assert.deepEqual(await params(4, 5), [9, 12]);
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Set Pitch /);
  await page.click('#f-stem-2');
  assert.deepEqual(await params(5), [22]);
  await page.selectOption('#f-value', { label: 'Eighth' });
  assert.deepEqual(await params(6, 7, 9), [0, 0.5, 0]);
  await page.click('#f-dots-1');
  assert.deepEqual(await params(7, 9), [0.75, 10]);
  for (let i = 0; i < 4; i++) await page.click('#undo');
  assert.deepEqual(await params(4, 5, 7), [3, 10, 0.25]);
  // The panel names every parameter; what is seldom needed is in groups that unfold, a dot marking one in use.
  assert.doesNotMatch(await page.textContent('#item'), /\bP\d/);
  const colours = page.locator('#item details', { has: page.locator('h3', { hasText: /^Colour and opacity$/ }) });
  assert.equal(await colours.evaluate((details) => details.open), false);
  assert.equal(await colours.locator('h3.changed').count(), 0);
  await colours.locator('summary').click();
  await page.fill('#f-colour', '#ff0000');
  assert.deepEqual(await params(26), [990000]);
  assert.equal(await colours.evaluate((details) => details.open), true);
  assert.equal(await colours.locator('h3.changed').count(), 1);
  await colours.locator('summary').click();
  await page.click('#undo');
  // A library symbol as the note head, chosen from the grid.
  await page.selectOption('#f-head', { label: 'Library symbol' });
  assert.deepEqual(await params(6), [89]);
  await page.click('.with-button button');
  await page.click('#symbol-grid .symbol-cell[data-number="50"]');
  // The dialog hands its choice over a moment after the click, once it has closed.
  await page.waitForFunction(() => document.getElementById('f-head-symbol')?.value === '50');
  assert.deepEqual(await params(5, 6), [10, 50]);
  for (let i = 0; i < 2; i++) await page.click('#undo');

  // Several selected items are edited together: shared settings show what they agree on, "Mixed"
  // where they differ, and a change goes to every one as one undo step; ↑/↓ step each on its own.
  const seventh = await spotOf(7);
  const third = await spotOf(3);
  await pick(4);
  await page.keyboard.down('Shift');
  await page.mouse.click(seventh.x, seventh.y);
  await page.keyboard.up('Shift');
  assert.match(await page.textContent('#item h2'), /^2 items/);
  assert.equal(await page.inputValue('#f-pitch'), '');
  assert.equal(await page.getAttribute('#f-pitch', 'placeholder'), 'Mixed');
  await page.selectOption('#f-value', { label: 'Eighth' });
  assert.deepEqual(await params(7), [0.5]);
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Set .* of 2 items /);
  await page.click('#undo');
  const before = await params(4);
  await page.focus('#f-pitch');
  await page.keyboard.press('ArrowUp');
  await page.click('#undo');
  assert.deepEqual(await params(4), before);
  // A mixed selection offers the kinds as buttons that narrow it to one.
  await page.keyboard.down('Shift');
  await page.mouse.click(third.x, third.y);
  await page.keyboard.up('Shift');
  assert.match(await page.textContent('#item h2'), /^3 items/);
  assert.equal(await page.locator('.item-kinds button').count(), 2);
  await page.click('.item-kinds button:has-text("Note")');
  assert.match(await page.textContent('#item h2'), /^2 items · Note/);
  await pick(2);

  // The menus send WinScore's commands to the selection: Flip turns a note's stem over.
  await pick(4);
  await menu('edit', 'FLI');
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo FLI /);
  assert.deepEqual(await params(5), [20]);
  await page.keyboard.press('Control+z');
  await pick(2);

  // Delete and undo it.
  await pick(3);
  assert.equal(await page.textContent('#item h2'), 'Item 3 · Clef');
  await page.keyboard.press('Delete');
  assert.equal(await page.getAttribute('#app', 'data-items'), '343');
  await page.keyboard.press('Control+z');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  assert.equal(await page.textContent('#item h2'), 'Item 3 · Clef');

  // Ctrl+C and Ctrl+V: the copy lands beside its original, selected, as one undo step; after a click
  // on the page it lands there. Edit ▸ Duplicate copies without the clipboard. Another tab pastes
  // from the system clipboard, in place.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await pick(4);
  const noteP3 = Number(await page.inputValue('#p3'));
  await page.keyboard.press('Control+c');
  assert.equal(await page.textContent('#message'), 'Copied 1 item');
  await page.keyboard.press('Control+v');
  assert.equal(await page.getAttribute('#app', 'data-items'), '345');
  assert.equal(await page.textContent('#item h2'), 'Item 344 · Note');
  assert.ok(Math.abs(Number(await page.inputValue('#p3')) - (noteP3 + 10)) < 1e-6);
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Paste /);
  await page.mouse.click(onStaff.x, onStaff.y);
  const clickedX = Number(/^x (\d+)/.exec(await page.textContent('#cursor'))[1]);
  await page.keyboard.press('Control+v');
  assert.equal(await page.textContent('#item h2'), 'Item 345 · Note');
  assert.ok(Math.abs(Number(await page.inputValue('#p3')) - (clickedX - 2000) / 150) < 0.02);
  await menu('edit', 'duplicate');
  assert.equal(await page.getAttribute('#app', 'data-items'), '347');
  const otherTab = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] });
  await otherTab.goto('http://localhost:4178/?new');
  await otherTab.waitForSelector('#app[data-ready="true"]');
  await otherTab.focus('#viewport');
  await otherTab.keyboard.press('Control+v');
  assert.equal(await otherTab.textContent('#item h2'), 'Item 0 · Note');
  assert.ok(Math.abs(Number(await otherTab.inputValue('#p3')) - noteP3) < 1e-6);
  await otherTab.close();
  await page.bringToFront();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');

  // Ctrl+A and Edit ▸ Select all select every item; in a field Ctrl+A selects its text.
  await page.keyboard.press('Control+a');
  assert.match(await page.textContent('#item h2'), /^344 items/);
  await page.keyboard.press('Escape');
  await menu('edit', 'select-all');
  assert.match(await page.textContent('#item h2'), /^344 items/);
  await page.keyboard.press('Escape');
  await pick(2);
  await page.focus('#p3');
  await page.keyboard.press('Control+a');
  assert.equal(await page.textContent('#item h2'), 'Item 2 · Staff');
  assert.deepEqual(await page.$eval('#p3', (input) => [input.selectionStart, input.selectionEnd]), [0, 1]);
  await page.keyboard.press('Escape');

  await pick(2);
  await page.fill('#p5', '1.2');
  await page.press('#p5', 'Enter');
  assert.equal(await page.textContent('#doc-state'), 'Unsaved changes');
  assert.equal(await page.inputValue('#p5'), '1.2');

  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  const saved = fs.readFileSync(await download.path());
  const original = fs.readFileSync('../assets/samples/mozart.mus');
  assert.equal(saved.length, original.length);
  assert.notDeepEqual(saved, original);

  // SVG export downloads the printed page with the faces its text uses; Print puts the same
  // SVG alone on the page for the print stylesheet.
  const [svgDownload] = await Promise.all([page.waitForEvent('download'), menu('file', 'export-svg')]);
  assert.equal(svgDownload.suggestedFilename(), 'mozart.svg');
  const svg = fs.readFileSync(await svgDownload.path(), 'utf8');
  assert.match(svg, /^<svg[^>]*width="8.5in"/);
  assert.match(svg, /@font-face \{ font-family: "WS Termes"; font-style: normal; [^}]*src: url\(data:font\/woff2;base64,/);
  assert.doesNotMatch(svg, /font-family: "WS Heros Cn"/);

  // Colour and opacity: P26 and the decimals of P25 of most items, P16 and P15 of a text (with
  // P14 = -1); the page, its SVG and undo follow, and black and opaque leaves the item as it was.
  const look = page.locator('#item details', { has: page.locator('h3', { hasText: /^Colour and opacity$/ }) });
  const setLook = async (colour, opacity) => {
    await page.fill('#f-colour', colour);
    await page.fill('#f-opacity-slider', String(opacity));
    assert.deepEqual([await page.inputValue('#f-colour'), await page.inputValue('#f-opacity')], [colour, String(opacity)]);
  };
  /** Waits until the page, painted on the next frame, has a pixel of just this colour. */
  const painted = (rgb) =>
    page.waitForFunction((rgb) => {
      const canvas = document.getElementById('canvas');
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) if (rgb.every((c, at) => Math.abs(data[i + at] - c) <= 1)) return true;
      return false;
    }, rgb, { timeout: 5000 });
  await page.evaluate(() => window.keaton.select([4]));
  await look.locator('summary').click();
  for (const [item, ...numbers] of [[4, 25, 26], [24, 15, 16]]) {
    await page.evaluate((i) => window.keaton.select([i]), item);
    await setLook('#cc0000', 40);
    assert.deepEqual(await params(...numbers), [0.4, 800000]);
    if (item === 24) assert.deepEqual(await params(14), [-1]);
    // The layer number and the opacity share a parameter and leave each other alone.
    await page.fill('#f-layer', '2');
    await page.press('#f-layer', 'Enter');
    assert.deepEqual([...(await params(...numbers)), await page.inputValue('#f-opacity')], [2.4, 800000, '40']);
    await page.click('#undo');
    // #cc0000 at 40 % on white, which shows while the slider has the keyboard.
    await page.focus('#f-opacity-slider');
    await painted([235, 153, 153]);
    const [file] = await Promise.all([page.waitForEvent('download'), menu('file', 'export-svg')]);
    const group = /<g opacity="0.4">[^]*?<\/g>/.exec(fs.readFileSync(await file.path(), 'utf8'))?.[0] ?? '';
    assert.ok(group.includes('#cc0000') && group.includes(`data-item="${item}"`));
    // Undo from the slider takes back the opacity.
    await page.focus('#f-opacity-slider');
    await page.keyboard.press('Control+z');
    assert.deepEqual(await params(...numbers), [0, 800000]);
    await setLook('#000000', 100);
    assert.deepEqual(await params(...numbers), [0, 0]);
    if (item === 24) assert.deepEqual(await params(14), [0]);
  }
  await look.locator('summary').click();
  await page.evaluate(() => (window.print = () => (document.body.dataset.printed = 'yes')));
  await menu('file', 'print');
  await page.waitForSelector('body[data-printed="yes"]', { state: 'attached' });
  const printed = () => [...document.querySelectorAll('#print-page svg')].map((s) => [s.getAttribute('width'), s.getAttribute('height')]);
  assert.deepEqual(await page.evaluate(printed), [['8.5in', '14in']]);
  await page.emulateMedia({ media: 'print' });
  assert.ok(await page.isHidden('#app'));
  assert.ok(await page.isVisible('#print-page svg'));
  await page.emulateMedia({ media: 'screen' });

  // Text: Insert ▸ Text opens the dialog; the font goes in front as _NN.
  await pick(2);
  await menu('insert', 'text');
  await page.fill('#text-value', 'Allegro');
  await page.selectOption('#text-font', '1');
  await page.click('#text-insert');
  await page.waitForFunction(() => document.getElementById('app').dataset.items === '345');
  assert.match(await page.textContent('#item h2'), /^Item 344 · Text/);
  assert.deepEqual([await page.inputValue('#item-text'), await page.inputValue('#item-font')], ['Allegro', '1']);
  await page.fill('#item-text', 'Allegro vivace');
  await page.press('#item-text', 'Enter');
  assert.match(await page.textContent('#message'), /^Edit text/);
  assert.deepEqual([await page.inputValue('#item-text'), await page.inputValue('#item-font')], ['Allegro vivace', '1']);
  await page.click('#undo');
  await page.click('#undo');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');

  // Text on the page: T and a click, then it is typed where it stands, in its font; ⌘B changes that, and
  // so does a font code typed out, which does not show. "/" is a character of it.
  const typing = () => page.locator('.type-input').count();
  const typed = () => page.inputValue('.type-input');
  const cursor = async () => {
    await page.waitForTimeout(50);
    const box = await page.locator('.type-caret').boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await page.focus('#viewport');
  await page.keyboard.press('t');
  await page.mouse.click(blank.x, blank.y);
  await page.keyboard.type('and/or _02ma');
  await page.keyboard.press('Control+b');
  await page.keyboard.type(' non');
  assert.equal(await typed(), 'and/or ma non');
  assert.equal(await page.inputValue('#type-font'), '3');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  const last = await cursor();
  assert.ok(last.x > blank.x + 40);
  await page.keyboard.press('Enter');
  assert.equal(await typing(), 0);
  assert.equal(await page.getAttribute('#app', 'data-items'), '345');
  assert.match(await page.inputValue('#item-text'), /^and\/or _02ma_03 non$/);

  // A click on a text puts the cursor there; ⌘Z undoes in it, Escape leaves it as it was, a click elsewhere takes it.
  await page.mouse.click(last.x, last.y);
  await page.keyboard.type('!');
  assert.equal(await typed(), 'and/or ma non!');
  await page.keyboard.press('Control+z');
  assert.equal(await typed(), 'and/or ma non');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('gone');
  await page.keyboard.press('Escape');
  assert.equal(await typing(), 0);
  await page.keyboard.press('v');
  await page.mouse.dblclick(last.x - 3, last.y);
  await page.keyboard.press('Home');
  await page.keyboard.type('x');
  await page.mouse.click(blank.x, blank.y + 200);
  assert.equal(await typing(), 0);
  await page.evaluate(() => window.keaton.select([344]));
  assert.match(await page.inputValue('#item-text'), /^xand\/or _02ma_03 non$/);
  await page.click('#undo');
  await page.click('#undo');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');

  // Symbol picker: a searchable grid of library symbols drawn by the renderer.
  await pick(2);
  await menu('insert', 'symbol');
  await page.waitForSelector('#symbol-grid .symbol-cell');
  const symbol = await page.getAttribute('#symbol-grid .symbol-cell:nth-child(2)', 'data-number');
  await page.fill('#symbol-search', 'no symbol is called this');
  assert.equal(await page.textContent('#symbol-count'), '0 symbols');
  await page.fill('#symbol-search', '');
  await page.click('#symbol-grid .symbol-cell:nth-child(2)');
  await page.waitForFunction(() => document.getElementById('app').dataset.items === '345');
  assert.match(await page.textContent('#item h2'), /^Item 344 · Symbol/);
  assert.equal(await page.inputValue('#p5'), symbol);
  await page.click('#undo');

  // Group edit: the command asks for the area, then the destination, in a bar over the page, whose
  // field takes numbers as an answer; Cancel ends it. An insertion mode gives way to the question.
  await page.focus('#viewport');
  await page.keyboard.press('n');
  await menu('edit', 'M');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), '');
  assert.match(await page.textContent('.question-text'), /^Enter staff, left position/);
  assert.equal(await page.evaluate(() => document.activeElement.className), 'question-answer');
  await page.keyboard.type('1 0 200 2');
  await page.keyboard.press('Enter');
  assert.match(await page.textContent('.question-text'), /^Enter destination staff/);
  await page.click('.question-cancel');
  assert.ok(await page.isHidden('.question'));
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');

  // Layout: LJ asks for the system; the result is one undo step. LJA's objection to this score
  // (unequal beats) shows in the status line.
  await menu('layout', 'LJ');
  assert.match(await page.textContent('.question-text'), /Lowest Staff/);
  await page.keyboard.type('1 2');
  await page.keyboard.press('Enter');
  assert.ok(await page.isHidden('.question'));
  assert.ok(await page.isEnabled('#undo'));
  await page.click('#undo');
  await menu('layout', 'LJA');
  assert.match(await page.textContent('#message.error'), /beats/);
  assert.ok(await page.isHidden('.question'));
  await page.click('#undo');

  // A box drawn over empty paper selects the items inside it (fresh view: scrolled to the music).
  await page.goto('http://localhost:4178/?sample=mozart.mus');
  await page.waitForSelector('#app[data-ready="true"]');
  const area = await page.evaluate(() => {
    const r = document.getElementById('viewport').getBoundingClientRect();
    return { x0: r.left + 6, y0: r.top + 6, x1: r.left + r.width * 0.6, y1: r.top + r.height * 0.95 };
  });
  const drawBox = async () => {
    await page.mouse.move(area.x0, area.y0);
    await page.mouse.down();
    await page.mouse.move(area.x1, area.y1, { steps: 5 });
    await page.mouse.up();
  };
  await drawBox();
  assert.match(await page.textContent('#item h2'), /^\d+ items/);
  await page.keyboard.press('Escape');

  // While a group command waits for its area, the box answers it.
  await menu('edit', 'M');
  await drawBox();
  assert.match(await page.textContent('.question-text'), /^Enter destination staff/);
  await page.click('.question-cancel');
  assert.ok(await page.isHidden('.question'));

  // Slurs snap to notes: pressed near one note's head and let go near another's, a slur ends clear of
  // both, with the curve SCORE gives one of its length. With Ctrl a click puts one where the pointer is.
  await page.goto('http://localhost:4178/?sample=mozart.mus&zoom=200');
  await page.waitForSelector('#app[data-ready="true"]');
  const boxOf = async (index) => {
    await pick(index);
    await page.waitForFunction((i) => document.getElementById('viewport').dataset.selection !== '' && document.querySelector('#item h2').textContent.startsWith(`Item ${i} `), index);
    await page.waitForTimeout(50);
    return JSON.parse(await page.getAttribute('#viewport', 'data-selection'));
  };
  /** Near the head of a note with its stem up. */
  const nearHead = async (index) => {
    const box = await boxOf(index);
    return { x: box.x + 10, y: box.y + box.height - 12 };
  };
  const snapsTo = () => page.getAttribute('#stage', 'data-snapped');
  await boxOf(7);
  const [firstNote] = await params(3);
  await boxOf(10);
  const [lastNote] = await params(3);
  const [slurFrom, slurTo] = [await nearHead(7), await nearHead(10)];
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  await page.mouse.move(slurFrom.x, slurFrom.y);
  await page.mouse.down();
  await page.mouse.move(slurTo.x, slurTo.y, { steps: 5 });
  assert.equal(await snapsTo(), 'clear of the note');
  await page.mouse.up();
  assert.equal(await page.textContent('#item h2'), 'Item 344 · Slur, tie, ending');
  assert.deepEqual(await params(3, 4, 5, 6, 7), [firstNote, 16.07, 15.4, lastNote, 1.6]);
  // Its end dragged up is let go of near that height again, and snaps there.
  await page.keyboard.press('Escape');
  const slurBox = JSON.parse(await page.getAttribute('#viewport', 'data-selection'));
  assert.ok(slurBox.width > 60);
  await page.fill('#p5', '18');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  const handleSpot = JSON.parse(await page.getAttribute('#viewport', 'data-handles')).find((h) => h.label === 'End');
  await page.mouse.move(handleSpot.x, handleSpot.y);
  await page.mouse.down();
  await page.mouse.move(handleSpot.x + 2, handleSpot.y + 19, { steps: 5 });
  await page.waitForFunction(() => /clear of the note/.test(document.getElementById('viewport').dataset.guides));
  await page.mouse.up();
  assert.deepEqual(await params(5, 6), [15.4, lastNote]);
  for (let i = 0; i < 3; i++) await page.click('#undo');
  await page.focus('#viewport');
  await page.keyboard.press('s');
  await page.keyboard.down('Control');
  await page.mouse.move(slurFrom.x, slurFrom.y);
  assert.equal(await snapsTo(), '');
  await page.mouse.click(slurFrom.x, slurFrom.y);
  await page.keyboard.up('Control');
  assert.equal((await params(4))[0] % 1, 0);
  assert.notEqual((await params(3))[0], firstNote);
  await page.click('#undo');

  // A syllable begun under a note is centred on it, whatever its hyphen, and keeps the note's position.
  await page.focus('#viewport');
  await page.keyboard.press('t');
  await page.mouse.move(slurTo.x - 4, slurTo.y + 90);
  await page.waitForFunction(() => /^centred on the note/.test(document.getElementById('stage').dataset.snapped));
  await page.mouse.click(slurTo.x - 4, slurTo.y + 90);
  await page.keyboard.type('glo -');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#app', 'data-items'), '345');
  const [syllableAt, syllableShift] = await params(3, 11);
  assert.equal(syllableAt, lastNote);
  assert.ok(syllableShift < 0 && syllableShift > -3, `P11 ${syllableShift}`);
  await page.click('#undo');

  // Handles: the page lists the selected item's handles (data-handles, client pixels). A slur's
  // curve handle sets its curvature live and as one undo step; Escape cancels a handle drag.
  const viewportData = async (name) => JSON.parse((await page.getAttribute('#viewport', `data-${name}`)) || 'null');
  await page.goto('http://localhost:4178/?sample=mozart.mus&zoom=300&select=38');
  await page.waitForSelector('#app[data-ready="true"]');
  const slurHandles = await viewportData('handles');
  assert.deepEqual(slurHandles.map((h) => h.label), ['Start', 'End', 'Curve']);
  const curve = slurHandles.find((h) => h.label === 'Curve');
  assert.equal(await page.inputValue('#p7'), '4');
  await page.mouse.move(curve.x, curve.y);
  await page.mouse.down();
  await page.mouse.move(curve.x, curve.y - 30, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.inputValue('#p7'), '4');
  assert.ok(await page.isDisabled('#undo'));
  await page.mouse.move(curve.x, curve.y);
  await page.mouse.down();
  await page.mouse.move(curve.x, curve.y - 30, { steps: 6 });
  await page.mouse.up();
  assert.match(await page.textContent('#message'), /^Curve · Item 38 [^\d]+$/);
  assert.ok(Number(await page.inputValue('#p7')) > 5, 'the curve rose');
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Curve /);
  await page.click('#undo');
  assert.equal(await page.inputValue('#p7'), '4');

  // Guides: the p on staff 2 dragged down snaps to the level of the cresc. on staff 4 and says so;
  // with Ctrl held while dragging nothing snaps.
  await page.goto('http://localhost:4178/?sample=mozart.mus&zoom=200&select=78');
  await page.waitForSelector('#app[data-ready="true"]');
  const dynamic = await viewportData('selection');
  const grab = { x: dynamic.x + dynamic.width / 2, y: dynamic.y + dynamic.height / 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x, grab.y + 10, { steps: 4 });
  await page.mouse.move(grab.x + 2, grab.y + 24, { steps: 4 });
  const guides = await viewportData('guides');
  assert.ok(guides.some((g) => g.axis === 'y' && g.music && /as on staff 4/.test(g.label)), JSON.stringify(guides));
  await page.mouse.up();
  assert.equal(await page.inputValue('#p4'), '-5');
  await page.click('#undo');
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.keyboard.down('Control');
  await page.mouse.move(grab.x, grab.y + 10, { steps: 4 });
  await page.mouse.move(grab.x + 2, grab.y + 24, { steps: 4 });
  assert.deepEqual(await viewportData('guides'), []);
  await page.mouse.up();
  await page.keyboard.up('Control');
  assert.notEqual(await page.inputValue('#p4'), '-5');
  await page.click('#undo');

  // Stems and beams: with a passage selected the panel has buttons for its stems, one undo step each. With
  // nothing selected it has the page's own actions, whose dialogs say where and what.
  await page.goto('http://localhost:4178/?sample=mozart.mus');
  await page.waitForSelector('#app[data-ready="true"]');
  await drawBox();
  await page.click('.stem-actions [data-command="FLU"]');
  assert.match(await page.textContent('#item h2'), /^\d+ items/, 'the selection stays');
  await page.click('#undo');
  assert.ok(await page.isDisabled('#undo'));
  await page.focus('#viewport');
  await page.keyboard.press('Escape');
  await page.click('#item [data-action="select-kinds"]');
  await page.click('#passage-dialog .chips button:has-text("Slur")');
  await page.click('#passage-dialog .primary');
  await page.waitForFunction(() => /^\d+ items · Slur/.test(document.querySelector('#item h2').textContent));
  await page.focus('#viewport');
  await page.keyboard.press('Escape');
  await page.click('#item [data-action="transpose"]');
  await page.click('#passage-dialog [data-value="down"]');
  await page.click('#passage-dialog .primary');
  await page.waitForFunction(() => !document.getElementById('undo').disabled);
  await page.click('#undo');
  await page.click('#item [data-action="copy-to-staves"]');
  await page.click('#passage-dialog .chips button:has-text("(new)")');
  await page.click('#passage-dialog .primary');
  await page.waitForFunction(() => Number(document.getElementById('app').dataset.items) > 344);
  await page.click('#undo');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  // Where SCORE's own words ask for an area, the whole page is one button.
  await menu('edit', 'DG');
  await page.click('.question-all');
  assert.ok(await page.isHidden('.question'));
  assert.ok(Number(await page.getAttribute('#app', 'data-items')) < 344);
  await page.click('#undo');

  // Drawing: P, then shapes on the page; Done makes one item of them, whose .DRW file is saved with the
  // score. A double click edits it again; undo and Delete are the drawing's own until it is done.
  await page.focus('#viewport');
  await page.keyboard.press('Escape');
  await page.keyboard.press('p');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), 'draw');
  const stroke = async (points) => {
    await page.mouse.move(...points[0]);
    await page.mouse.down();
    for (const point of points.slice(1)) await page.mouse.move(...point);
    await page.mouse.up();
  };
  await stroke(Array.from({ length: 40 }, (_, i) => [300 + 4 * i, 300 + 25 * Math.sin(i / 6)]));
  await page.click('[data-draw="circle"]');
  await page.click('[data-draw="fill"]');
  await stroke([[500, 260], [540, 300], [580, 340]]);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => !document.getElementById('redo').disabled);
  await page.keyboard.press('Control+Shift+z');
  await page.click('[data-draw="hole"]');
  await stroke([[520, 280], [540, 300], [560, 320]]);
  await page.keyboard.press('3');
  await page.click('[data-draw="line"]');
  for (const corner of [[620, 330], [650, 270], [680, 330]]) await page.mouse.click(...corner);
  await page.keyboard.press('Enter');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344', 'nothing is on the page before it is done');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('app').dataset.items === '345');
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), '');
  assert.match(await page.textContent('#message'), /^Draw · /);
  const drawingName = await page.inputValue('#item .setting-control input');
  assert.match(drawingName, /^D[0-9A-Z]{7}\.DRW$/);
  await page.keyboard.press('Escape');
  await page.mouse.dblclick(505, 300);
  assert.equal(await page.getAttribute('#viewport', 'data-tool'), 'draw');
  await page.mouse.click(505, 300);
  await page.keyboard.press('Delete');
  await page.click('.draw-done');
  assert.match(await page.textContent('#message'), /^Edit drawing · /);
  assert.notEqual(await page.inputValue('#item .setting-control input'), drawingName, 'a changed drawing is a file of its own');
  await page.click('#undo');
  assert.equal(await page.inputValue('#item .setting-control input'), drawingName);
  await page.click('[data-action="edit-drawing"]');
  await page.click('.draw-cancel');
  assert.equal(await page.inputValue('#item .setting-control input'), drawingName);
  const saves = [];
  const keep = (download) => saves.push(download);
  page.on('download', keep);
  await page.keyboard.press('Control+s');
  await page.waitForFunction((name) => document.getElementById('message').textContent.includes(name), drawingName);
  page.off('download', keep);
  assert.deepEqual(saves.map((d) => d.suggestedFilename()), ['mozart.mus', drawingName]);
  const [drawnScore, drawnFile] = await Promise.all(saves.map(async (d) => ({ name: d.suggestedFilename(), mimeType: 'application/octet-stream', buffer: fs.readFileSync(await d.path()) })));
  // Another browser, which never saw the drawing, says it is missing until its file is opened too.
  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  other.on('pageerror', (err) => errors.push(err.message));
  await other.goto('http://localhost:4178/');
  await other.waitForSelector('#app[data-ready="true"]');
  await other.setInputFiles('#file', [drawnScore]);
  await other.waitForFunction(() => document.querySelector('#message.error')?.textContent.includes('missing'));
  await other.setInputFiles('#file', [drawnFile]);
  await other.waitForFunction((name) => document.getElementById('message').textContent === `Opened ${name}`, drawingName);
  await other.evaluate(() => window.keaton.select([344]));
  assert.ok(await other.isVisible('[data-action="edit-drawing"]'));
  // From then on this browser knows it.
  await other.reload();
  await other.waitForSelector('#app[data-ready="true"]');
  await other.setInputFiles('#file', [drawnScore]);
  await other.waitForFunction(() => document.getElementById('app').dataset.items === '345');
  assert.equal(await other.locator('#message.error').count(), 0);
  await elsewhere.close();
  assert.deepEqual(errors, []);

  // MCP, as the desktop app answers assistants (the same server, through the page's test hook): read the
  // score, change a note by its settings, write notes by pitch, insert by SCORE's words, look at the page.
  await page.goto('http://localhost:4178/?sample=mozart.mus');
  await page.waitForSelector('#app[data-ready="true"]');
  let rpc = 0;
  const mcp = async (method, params = {}) => (await page.evaluate((m) => window.keaton.mcp(m), { jsonrpc: '2.0', id: ++rpc, method, params })).result;
  const tool = async (name, args = {}) => {
    const result = await mcp('tools/call', { name, arguments: args });
    const text = result.content.find((c) => c.type === 'text')?.text ?? '';
    return { result, text, data: result.isError ? null : JSON.parse(text.startsWith('{') || text.startsWith('[') ? text : 'null') };
  };
  const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke' } });
  assert.equal(init.serverInfo.name, 'keaton');
  assert.ok((await mcp('tools/list')).tools.some((t) => t.name === 'add_notes'));
  assert.equal((await tool('get_document')).data.items, 344);
  const [melody] = (await tool('list_items', { staff: 8, code: 1, limit: 1 })).data.items;
  assert.equal(melody.summary, 'C5 Half');
  await tool('set_settings', { ids: [melody.id], settings: { Pitch: 'D5', Value: 'Quarter' } });
  const [changed] = (await tool('get_items', { ids: [melody.id] })).data;
  assert.deepEqual([changed.settings.Pitch, changed.settings.Value, changed.p4], ['D5', 'Quarter', 9]);
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Set Pitch, Value /);
  assert.equal(await page.textContent('#message'), 'smoke: Set Pitch, Value');
  const notes = (await tool('add_notes', { staff: 8, notes: [{ position: 150, pitch: 'F#5', duration: 'eighth', dots: 1 }, { position: 165, pitch: 'rest' }] })).data;
  assert.equal(notes.ids.length, 2);
  const [sharp] = (await tool('get_items', { ids: [notes.ids[0]] })).data;
  assert.deepEqual([sharp.settings.Pitch, sharp.settings.Value, sharp.settings.Dots], ['F♯5', 'Eighth', '1']);
  assert.equal((await tool('insert_items', { items: [{ word: 'MF', staff: 8, position: 150, level: -4 }] })).data.ids.length, 1);
  assert.ok((await tool('set_settings', { ids: [melody.id], settings: { Colour: 'red' } })).result.isError);
  assert.equal(await page.getAttribute('#app', 'data-items'), '347');
  const image = (await mcp('tools/call', { name: 'render_page', arguments: { staves: [7, 8] } })).content[0];
  assert.equal(image.mimeType, 'image/png');
  assert.ok(Buffer.from(image.data, 'base64').length > 10000);
  assert.deepEqual((await tool('undo', { steps: 4 })).data.undone.length, 3);
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');

  // run_script: code an assistant writes runs against the page as one undo step; its reads follow its own
  // edits, it gets back what the code returns and logs, and a failure undoes all of it.
  assert.ok((await mcp('tools/list')).tools.some((t) => t.name === 'run_script'));
  const script = (code, label) => tool('run_script', { code, ...(label ? { label } : {}) });
  const bars = 'const bars = [...new Set(score.items({ staff: 7, code: 14 }).map((b) => b.p3))].filter((p3) => p3 < 200);';
  const survey = (await script(`${bars}
    console.log(bars.length, 'bars');
    return { staves: score.staves().length, notes: score.items({ staff: 8, code: 1 }).length, bars, clef: score.clefAt(1, 50) };`)).data;
  assert.equal(survey.done, 'nothing changed');
  assert.deepEqual(survey.result, { staves: 8, notes: 15, bars: [0, 57.87, 106.48, 152.2], clef: 'bass' });
  assert.deepEqual(survey.log, ['4 bars']);
  assert.equal(await page.getAttribute('#undo', 'title'), 'Nothing to undo');
  const edited = (await script(`${bars}
    const before = score.items({ staff: 8, code: 1 }).map((n) => n.settings.Pitch);
    for (const n of score.items({ staff: 8, code: 1 })) n.move(0, 2);
    const marks = bars.map((bar) => score.insert({ word: 'P', staff: 8, position: score.items({ staff: 8, code: 1, from: bar + 0.01 })[0].p3, level: -4 }));
    const low = score.addNote({ staff: 1, position: 190, pitch: 'C3', duration: 'half' });
    score.select(marks);
    return { before: before.slice(0, 3), after: score.items({ staff: 8, code: 1 }).slice(0, 3).map((n) => n.settings.Pitch), marks: marks.map((m) => m.p3), low: low.summary };`, 'Up a third, p in each bar')).data;
  assert.equal(edited.done, 'Up a third, p in each bar');
  assert.deepEqual(edited.result, { before: ['C5', 'E5', 'G5'], after: ['E5', 'G5', 'B5'], marks: [15.19, 60.91, 109.52, 155.24], low: 'C3 Half' });
  assert.equal(edited.selection.length, 4);
  assert.equal(await page.getAttribute('#app', 'data-items'), '349');
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Up a third, p in each bar /);
  assert.equal(await page.textContent('#message'), 'smoke: Up a third, p in each bar');
  const failed = await script(`for (const n of score.items({ staff: 8, code: 1 })) n.delete(); console.log('deleted'); score.item(-1);`);
  assert.ok(failed.result.isError);
  assert.equal(failed.text, 'No item has the id -1 (deleted?) (line 1). Nothing was changed.\nIts log:\ndeleted');
  assert.equal(await page.getAttribute('#app', 'data-items'), '349');
  assert.match((await script('await score.items();')).text, /^The script does not parse/);
  assert.match((await script('return Promise.resolve(1);')).text, /runs synchronously/);
  assert.deepEqual((await tool('undo')).data.undone, ['Undo Up a third, p in each bar']);
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  assert.equal((await tool('get_items', { ids: [melody.id] })).data[0].settings.Pitch, 'C5');

  assert.deepEqual(errors, []);

  // Pages: .mus files chosen together open as the pages of one score, in the order of their names,
  // with a tab for each over the page. The tabs, F2 and F3 and the `?` list change the page shown,
  // each page keeping its own undo history; items copied on one page paste onto another. Save all
  // downloads each page with unsaved changes; a new page is named by the next number; closing a page
  // with changes asks first, and with one page left the tabs go.
  await page.goto('http://localhost:4178/');
  await page.waitForSelector('#app[data-ready="true"]');
  assert.ok(await page.isHidden('#pagebar'));
  await page.setInputFiles('#file', ['../assets/samples/mozart.mus', '../assets/samples/carmen.mus']);
  await page.waitForFunction(() => document.getElementById('app').dataset.pages === '2');
  assert.ok(await page.isVisible('#pagebar'));
  const tabs = () => page.locator('.page-label').allTextContents();
  assert.deepEqual(await tabs(), ['carmen.mus', 'mozart.mus']);
  assert.equal(await page.textContent('#status'), 'carmen.mus');
  assert.equal(await page.getAttribute('.page-name[aria-current="page"]', 'data-page'), '0');
  const carmenItems = Number(await page.getAttribute('#app', 'data-items'));
  await page.click('.page-name[data-page="1"]');
  assert.equal(await page.textContent('#status'), 'mozart.mus');
  assert.equal(await page.getAttribute('#app', 'data-items'), '344');
  assert.equal(await page.getAttribute('#app', 'data-page'), '2');
  await page.keyboard.press('F2');
  assert.equal(await page.textContent('#status'), 'carmen.mus');
  await page.keyboard.press('F2');
  assert.equal(await page.textContent('#message'), 'This is the first page');
  await page.keyboard.press('F3');
  assert.equal(await page.textContent('#status'), 'mozart.mus');
  await pick(4);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('F2');
  await page.keyboard.press('Control+v');
  assert.equal(Number(await page.getAttribute('#app', 'data-items')), carmenItems + 1);
  assert.match(await page.textContent('#item h2'), /· Note$/);
  assert.match(await page.getAttribute('#undo', 'title'), /^Undo Paste /);
  assert.equal(await page.locator('.page-tab .page-dot').count(), 1);
  assert.equal(await page.locator('.page-name[data-page="0"] .page-dot').count(), 1);
  await page.keyboard.press('F3');
  assert.ok(await page.isDisabled('#undo'), 'mozart.mus has nothing to undo');
  assert.equal(await page.textContent('#doc-state'), '');
  const [one] = await Promise.all([page.waitForEvent('download'), menu('file', 'save-all')]);
  assert.equal(one.suggestedFilename(), 'carmen.mus');
  assert.ok(fs.readFileSync(await one.path()).length > fs.readFileSync('../assets/samples/carmen.mus').length, 'the pasted note is saved');
  assert.equal(await page.locator('.page-tab .page-dot').count(), 0);
  await pick(4);
  await page.keyboard.press('Delete');
  await page.keyboard.press('F2');
  await pick(1);
  await page.keyboard.press('Delete');
  const both = [];
  const collect = (d) => both.push(d.suggestedFilename());
  page.on('download', collect);
  await page.keyboard.press('Control+Alt+s');
  await page.waitForFunction(() => document.querySelectorAll('.page-tab .page-dot').length === 0);
  await page.waitForTimeout(200);
  page.off('download', collect);
  assert.deepEqual(both.sort(), ['carmen.mus', 'mozart.mus']);
  assert.match(await page.textContent('#message'), /^Saved carmen\.mus and mozart\.mus$/);

  // A new page goes after the page shown, empty, named by the next number; the `?` list shows the pages.
  await page.click('#page-new');
  assert.deepEqual(await tabs(), ['carmen.mus', 'carmen2.mus', 'mozart.mus']);
  assert.equal(await page.textContent('#status'), 'carmen2.mus');
  assert.equal(await page.getAttribute('#app', 'data-items'), '0');
  assert.ok(await page.isVisible('#empty-hint'));
  await page.click('#help');
  assert.equal(await page.getAttribute('.command-list [data-action="page:2"]', 'aria-pressed'), 'true');
  await page.click('.command-list [data-action="page:3"]');
  assert.equal(await page.textContent('#status'), 'mozart.mus');
  await pick(4);
  await page.keyboard.press('Delete');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.click('.page-close[data-page="2"]');
  assert.equal(await page.getAttribute('#app', 'data-pages'), '3');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('.page-close[data-page="2"]');
  await page.waitForFunction(() => document.getElementById('app').dataset.pages === '2');
  assert.equal(await page.textContent('#status'), 'carmen2.mus');

  // Print puts every page on a sheet of its own.
  await page.evaluate(() => (window.print = () => (document.body.dataset.printed = String(document.querySelectorAll('#print-page svg').length))));
  await menu('file', 'print');
  await page.waitForSelector('body[data-printed="2"]', { state: 'attached' });

  // Assistants see the pages and change them through MCP.
  const pages = (await tool('get_document')).data;
  assert.equal(pages.page, 2);
  assert.deepEqual(pages.pages.map((p) => p.file), ['carmen.mus', 'carmen2.mus']);
  assert.equal((await tool('show_page', { file: 'carmen.mus' })).data.page, 1);
  assert.equal(await page.textContent('#status'), 'carmen.mus');
  assert.equal((await tool('new_score', { add_page: true })).data.opened, 'carmen3.mus');
  assert.deepEqual(await tabs(), ['carmen.mus', 'carmen3.mus', 'carmen2.mus']);
  await tool('insert_items', { items: [{ word: 'STAFF', staff: 1, position: 0, level: 0 }] });
  assert.ok((await tool('close_page', {})).result.isError, 'a page with changes stays without discard_changes');
  assert.deepEqual((await tool('save', { all_pages: true })).data.notSavedWithoutFile, ['carmen3.mus']);
  assert.equal((await tool('close_page', { page: 2, discard_changes: true })).data.pages, 2);
  await page.click('.page-close[data-page="1"]');
  await page.waitForFunction(() => document.getElementById('app').dataset.pages === '1');
  assert.ok(await page.isHidden('#pagebar'));
  assert.equal(await page.textContent('#status'), 'carmen.mus');
  assert.deepEqual(errors, []);

  // On a phone: the app bar's essentials, the modes in a row over the page, the panel hidden until asked for.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobile = await phone.newPage();
  mobile.on('pageerror', (err) => errors.push(err.message));
  const cdp = await phone.newCDPSession(mobile);
  /** One finger (or two) at client points, as the touch screen reports them. */
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (from, to, hold = 0) => {
    await touch('touchStart', [from]);
    if (hold) await mobile.waitForTimeout(hold);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[from[0] + ((to[0] - from[0]) * i) / 6, from[1] + ((to[1] - from[1]) * i) / 6]]);
    await touch('touchEnd', []);
  };
  const scrolled = () => mobile.evaluate(() => document.getElementById('viewport').scrollTop);
  await mobile.goto('http://localhost:4178/?sample=mozart.mus&zoom=400&select=2');
  await mobile.waitForSelector('#app[data-ready="true"]');
  assert.ok(await mobile.evaluate(() => document.querySelector('.appbar').scrollWidth <= innerWidth));
  assert.ok(await mobile.isHidden('#panel'));
  assert.ok(await mobile.isVisible('#help'));
  assert.ok(await mobile.isVisible('#palette'));
  assert.match(await mobile.textContent('#message'), /^Item 2 Staff$/);

  // A tap selects; taps down the centre column find the staff, as the clicks above did.
  const middle = await mobile.evaluate(() => {
    const r = document.getElementById('viewport').getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  });
  let staffAt = null;
  for (let dy = -120; dy <= 120 && staffAt === null; dy += 12) {
    await touch('touchStart', [[middle[0], middle[1] + dy]]);
    await touch('touchEnd', []);
    if ((await mobile.textContent('#message')).startsWith('Item 2 Staff')) staffAt = [middle[0], middle[1] + dy];
  }
  assert.ok(staffAt, 'a tap selects the staff');

  // A finger dragged from the selected staff moves it; undo puts it back.
  await swipe(staffAt, [staffAt[0] + 60, staffAt[1]]);
  assert.match(await mobile.textContent('#message'), /^Drag · Item 2 Staff$/);
  assert.ok((await paramsOn(mobile, 3))[0] >= 1, 'the finger moved the staff');
  await mobile.locator('#undo').tap();
  assert.match(await mobile.textContent('#message'), /^Undo Drag · Item 2 Staff$/);
  assert.deepEqual(await paramsOn(mobile, 3), [0]);

  // Elsewhere it pans, and the selection stays; two fingers pinch the zoom.
  const top = await scrolled();
  await swipe([middle[0], middle[1] + 150], [middle[0], middle[1] + 30]);
  assert.ok((await scrolled()) >= top + 100, 'a drag on the paper pans');
  assert.match(await mobile.textContent('#message'), /Item 2 Staff/);
  await touch('touchStart', [[middle[0] - 80, middle[1]], [middle[0] + 80, middle[1]]]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[middle[0] - 80 + 10 * i, middle[1]], [middle[0] + 80 - 10 * i, middle[1]]]);
  await touch('touchEnd', []);
  await mobile.waitForFunction(() => document.getElementById('zoom').value === '100');

  // A long press and a drag select a box; a quick drag leaves the next tap a click.
  await mobile.goto('http://localhost:4178/?sample=mozart.mus');
  await mobile.waitForSelector('#app[data-ready="true"]');
  const sheet = await mobile.evaluate(() => {
    const r = document.getElementById('viewport').getBoundingClientRect();
    return [r.left + 8, r.top + 8, r.left + r.width * 0.8, r.top + r.height * 0.9];
  });
  await swipe([sheet[0], sheet[1]], [sheet[2], sheet[3]], 600);
  assert.match(await mobile.textContent('#item h2'), /^\d+ items/);

  // In the drawing mode a finger draws, two still pinch, and what the first began is given up.
  await mobile.locator('[data-tool="draw"]').tap();
  await swipe([middle[0] - 60, middle[1]], [middle[0] + 60, middle[1] + 40]);
  await mobile.waitForFunction(() => !document.getElementById('undo').disabled);
  await mobile.locator('#undo').tap();
  await mobile.waitForFunction(() => document.getElementById('undo').disabled);
  await touch('touchStart', [[middle[0] - 80, middle[1]]]);
  await touch('touchStart', [[middle[0] - 80, middle[1]], [middle[0] + 80, middle[1]]]);
  await touch('touchMove', [[middle[0] - 120, middle[1]], [middle[0] + 120, middle[1]]]);
  await touch('touchEnd', []);
  await mobile.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.ok(await mobile.isDisabled('#undo'), 'a pinch draws nothing');
  await mobile.locator('.draw-cancel').tap();
  assert.equal(await mobile.getAttribute('#app', 'data-items'), '344');

  // `?` lists the commands across the screen, and a tap runs one.
  await mobile.locator('#help').tap();
  const listed = await mobile.evaluate(() => document.getElementById('shortcuts-dialog').getBoundingClientRect());
  assert.ok(listed.left >= 0 && listed.right <= (await mobile.evaluate(() => innerWidth)), 'the list fits the screen');
  await mobile.locator('.command-list [data-action="actual-size"]').tap();
  await mobile.waitForFunction(() => document.getElementById('zoom').value === '100');
  assert.ok(await mobile.isHidden('#shortcuts-dialog'));
  await phone.close();
  assert.deepEqual(errors, []);

  // Without the wasm module the page says so instead of staying blank.
  const blocked = await browser.newPage();
  await blocked.route('**/*.wasm', (route) => route.abort());
  await blocked.goto('http://localhost:4178/');
  await blocked.waitForSelector('.fatal');
  assert.match(await blocked.textContent('.fatal strong'), /WebAssembly module could not be loaded/);
  console.log('smoke: ok');
} finally {
  await browser.close();
  server.httpServer.close();
}

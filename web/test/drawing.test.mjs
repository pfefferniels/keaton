// The shapes of drawings: curves through nodes, what the pen draws, and the points of .DRW files.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './load.mjs';

const { box, decodePaths, ellipse, encode, moved, nodeNear, outline, pathAt, penned, withNode, withNodeAt } = await load('drawing-shape');

/** A grid of a drawing on a staff of usual size, in page units. */
const GRID = 6.25;
const at = (x, y, corner = false) => ({ x, y, corner });
const line = (...nodes) => ({ ink: 'line', closed: false, nodes });
/** How far the points of `points` are from distance `r` of (`cx`, `cy`), at most. */
const offCircle = (points, cx, cy, r) => Math.max(...points.map((p) => Math.abs(Math.hypot(p.x - cx, p.y - cy) - r)));
/** Points of an arc of radius `r` around 0, `from` to `to` degrees, each off by up to `shake`. */
const arc = (r, from, to, count, shake = 0) =>
  Array.from({ length: count }, (_, i) => {
    const a = ((from + ((to - from) * i) / (count - 1)) * Math.PI) / 180;
    const off = r + shake * Math.sin(i * 12.9898) * Math.cos(i * 78.233);
    return { x: off * Math.cos(a), y: off * Math.sin(a) };
  });
/** The points of `encode`, three numbers each. */
const triples = (numbers) => Array.from({ length: numbers.length / 3 }, (_, i) => numbers.slice(3 * i, 3 * i + 3));

test('corners are joined by straight pieces, round nodes on a circle by the circle', () => {
  assert.deepEqual(outline(line(at(0, 0, true), at(300, 0, true), at(300, 400, true))).length, 3);
  const circle = { ink: 'line', closed: true, nodes: [0, 90, 180, 270].map((a) => at(1000 * Math.cos((a * Math.PI) / 180), 1000 * Math.sin((a * Math.PI) / 180))) };
  const points = outline(circle, GRID);
  assert.ok(offCircle(points, 0, 0, 1000) < 1, 'its points are on the circle');
  assert.ok(points.length >= 24 && points.length < 60, `${points.length} points`);
  assert.ok(Math.hypot(points[0].x - points.at(-1).x, points[0].y - points.at(-1).y) < 1e-9, 'it closes');
  // An arc between ends: the node in the middle decides it.
  const half = outline(line(at(-1000, 0, true), at(0, 1000), at(1000, 0, true)), GRID);
  assert.ok(offCircle(half, 0, 0, 1000) < 1);
});

test('small curves get no more points than their grid can hold', () => {
  const dot = outline(ellipse({ x: 0, y: 0 }, { x: 120, y: 120 }, 'fill'), GRID);
  assert.ok(dot.length >= 9 && dot.length <= 17, `${dot.length} points`);
});

test('an ellipse is one', () => {
  for (const [rx, ry] of [[1000, 1000], [2000, 1000], [3000, 600]]) {
    const points = outline(ellipse({ x: -rx, y: -ry }, { x: rx, y: ry }, 'fill'), GRID);
    const off = Math.max(...points.map((p) => Math.abs(Math.hypot(p.x / rx, p.y / ry) - 1)));
    assert.ok(off < 0.001, `${rx} × ${ry}: off by ${off}`);
    const changed = outline(moved({ ...ellipse({ x: -rx, y: -ry }, { x: rx, y: ry }, 'fill'), points: undefined }, 0, 0), GRID);
    assert.ok(Math.max(...changed.map((p) => Math.abs(Math.hypot(p.x / rx, p.y / ry) - 1))) < 0.04, 'nearly one when its nodes take over');
  }
  assert.deepEqual(box({ x: 0, y: 0 }, { x: 4, y: 3 }, 'line').nodes.map((n) => [n.x, n.y]), [[0, 0], [4, 0], [4, 3], [0, 3]]);
});

test('no way the nodes lie makes a curve run away', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 300; run++) {
    const nodes = Array.from({ length: 2 + (run % 6) }, () => at(Math.round(random() * 6) * 100, Math.round(random() * 6) * 100, random() < 0.3));
    for (const p of outline({ ink: 'fill', closed: run % 2 === 0, nodes }, GRID)) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 2500 && Math.abs(p.y) < 2500, JSON.stringify({ p, nodes }));
  }
});

test('a pen’s line becomes a smooth one with few nodes', () => {
  const drawn = penned(arc(2000, 0, 150, 90, 25), 'line', 60, 300);
  assert.ok(!drawn.closed && drawn.nodes.length <= 5, `${drawn.nodes.length} nodes`);
  assert.ok(offCircle(outline(drawn), 0, 0, 2000) < 80);
  const ring = penned(arc(2000, 0, 356, 160, 25), 'line', 60, 300);
  assert.ok(ring.closed && ring.nodes.length <= 9, `${ring.nodes.length} nodes`);
  assert.ok(offCircle(outline(ring), 0, 0, 2000) < 100);
  assert.ok(penned(arc(2000, 0, 180, 90), 'fill', 60, 300).closed, 'a filled area is closed however it ends');
  assert.equal(penned([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 5, y: 0 }], 'line', 60, 300), null);
});

test('a pen’s corners stay corners', () => {
  const leg = (from, to) => Array.from({ length: 40 }, (_, i) => ({ x: from[0] + ((to[0] - from[0]) * i) / 39, y: from[1] + ((to[1] - from[1]) * i) / 39 }));
  const v = penned([...leg([0, 3000], [1000, 0]), ...leg([1000, 0], [2000, 3000])], 'line', 60, 300);
  assert.equal(v.nodes.length, 3);
  assert.ok(v.nodes[1].corner && Math.hypot(v.nodes[1].x - 1000, v.nodes[1].y) < 150, JSON.stringify(v.nodes));
});

test('a drawing’s points start each shape with its pen, a hole after what it is in', () => {
  const [big, other] = [box({ x: 0, y: 0 }, { x: 900, y: 900 }, 'fill'), box({ x: 2000, y: 0 }, { x: 2900, y: 900 }, 'fill')];
  const hole = box({ x: 300, y: 300 }, { x: 600, y: 600 }, 'hole');
  const stroke = line(at(0, 1500, true), at(900, 1500, true));
  const points = triples(encode([big, other, stroke, hole], GRID));
  assert.deepEqual(points.filter(([, , pen]) => pen > 0), [[0, 0, 2], [300, 300, 3], [2000, 0, 2], [0, 1500, 1]]);
  assert.deepEqual(triples(encode([hole], GRID))[0], [300, 300, 2]);
  assert.deepEqual(encode([line(at(5, 5))], GRID), []);
});

test('what is read back has few nodes, and its own points until it is changed', () => {
  const paths = [ellipse({ x: 0, y: 0 }, { x: 2000, y: 2000 }, 'fill'), box({ x: 700, y: 700 }, { x: 1300, y: 1300 }, 'hole'), line(at(0, 0, true), at(1000, -800), at(2000, 0, true))];
  const numbers = encode(paths, GRID).map(Math.round);
  const read = decodePaths(numbers, 8);
  assert.deepEqual(read.map((p) => [p.ink, p.closed]), [['fill', true], ['hole', true], ['line', false]]);
  assert.ok(read[0].nodes.length <= 9 && read[0].nodes.every((n) => !n.corner), JSON.stringify(read[0].nodes));
  assert.ok(read[1].nodes.length === 4 && read[1].nodes.every((n) => n.corner));
  assert.ok(read[2].nodes.length <= 4, JSON.stringify(read[2].nodes));
  assert.deepEqual(encode(read, GRID), numbers, 'unchanged');
  const right = moved(read[0], 100, 0);
  assert.equal(outline(right)[0].x, outline(read[0])[0].x + 100);
  assert.ok(offCircle(outline(withNodeAt(read[0], 0, read[0].nodes[0])), 1000, 1000, 1000) < 15, 'the curve through its nodes is the one it was read from');
  // A filled triangle of three points, as WinScore's own libraries have them.
  const [triangle] = decodePaths([0, 0, 2, 500, 0, 0, 250, 400, 0], 8);
  assert.ok(triangle.closed && triangle.nodes.length === 3);
});

test('shapes and nodes are found under the pointer, the last drawn first', () => {
  const paths = [box({ x: 0, y: 0 }, { x: 1000, y: 1000 }, 'fill'), box({ x: 200, y: 200 }, { x: 800, y: 800 }, 'line')];
  assert.deepEqual([[500, 500], [205, 500], [5, 5], [-300, 0]].map(([x, y]) => pathAt(paths, { x, y }, 20)), [0, 1, 0, null]);
  assert.deepEqual([nodeNear(paths[0], { x: 990, y: 5 }, 20), nodeNear(paths[0], { x: 500, y: 0 }, 20)], [1, null]);
});

test('a node put on the line leaves the line about where it is', () => {
  const circle = ellipse({ x: -1000, y: -1000 }, { x: 1000, y: 1000 }, 'line');
  const { path, node } = withNode(circle, { x: 950, y: 420 });
  assert.equal(node, 1);
  assert.equal(path.nodes.length, 9);
  assert.ok(offCircle(outline(path), 0, 0, 1000) < 2);
  const last = withNode(box({ x: 0, y: 0 }, { x: 1000, y: 1000 }, 'line'), { x: 0, y: 480 });
  assert.deepEqual([last.node, last.path.nodes[4].x], [4, 0]);
});

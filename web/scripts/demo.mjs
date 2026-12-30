// Records a screen video of the built app (dist/) in headless Chromium: a
// piece typeset from an empty page with the mouse and the keys alone, as
// someone at the editor would.
//
//   npm run build && node scripts/demo.mjs [PIECE] [OUT.mp4] [intro=PICTURE] [fast] [stop=STEP] [shots=DIR]
//
// PIECE is one of the pieces in scripts/demo/ (from Kurtág's Játékok):
// `palms` (the default), no. 8 of the pieces for the palms, clusters with
// stems and beams, or `exercise`, the palm exercise A, on staves with lines
// of their own above and below, with dashed curves, pause signs and bars
// across the whole keyboard. Each writes its own video, default
// demo-PIECE.mp4, 1920 × 1080.
//
// `intro=PICTURE` shows a picture first (the print the piece is set from),
// which fades into the editor. `fast` runs the same gestures without
// frames, `stop=STEP` ends after that step, and `shots=DIR` keeps a picture
// of the window after each step: for working on a piece. Needs ffmpeg;
// CHROMIUM names another browser than Playwright's. How the frames are made
// is in scripts/demo/kit.mjs.
import { open } from './demo/kit.mjs';

const PIECES = ['palms', 'exercise'];

const args = process.argv.slice(2);
/** The value of the argument `name=…`, if it is given. */
const option = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const piece = args.find((a) => PIECES.includes(a)) ?? PIECES[0];
const { default: typeset } = await import(`./demo/${piece}.mjs`);

const director = await open({
  out: args.find((a) => a.endsWith('.mp4')) ?? `demo-${piece}.mp4`,
  fast: args.includes('fast'),
  shots: option('shots') ?? null,
  stop: option('stop') ?? null,
});
try {
  await director.start(option('intro'));
  await typeset(director);
} finally {
  await director.close();
}

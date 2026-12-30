// The app's TypeScript modules for the tests, compiled by Vite as in the app.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { runnerImport } = await import(require.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));

/** Stands in for style sheets, which the runner cannot load and the tests do not see. */
const noStyles = {
  name: 'no-styles',
  enforce: 'pre',
  resolveId: (id) => (id.endsWith('.css') ? '\0no-styles' : null),
  load: (id) => (id === '\0no-styles' ? '' : null),
};

/** The exports of src/`name`.ts. Modules loaded apart share no state. */
export async function load(name) {
  const path = fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url));
  const { module } = await runnerImport(path, { plugins: [noStyles] });
  return module;
}

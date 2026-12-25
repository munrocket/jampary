// zora test harness, loaded from the CDN in browsers and from node_modules in Node.
// GitHub Pages only serves tracked files, so the browser must not import node_modules.
// Uses createHarness() because zora's default auto-start waits for window's `load` event,
// which can fire before the dynamic CDN import() resolves.

const ZORA_VERSION = '3.1.9';

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

const { createHarness } = await import(
  isBrowser
    ? `https://cdn.jsdelivr.net/npm/zora@${ZORA_VERSION}/dist/bundle/index.mjs`
    : 'zora'
);

const harness = createHarness();
const test = harness.test.bind(harness);
test.skip = harness.skip.bind(harness);
test.only = harness.only.bind(harness);

let started = false;
export function report() {
  if (started) return;
  started = true;
  return harness.report();
}

if (!isBrowser) {
  setTimeout(async () => {
    await report();
    if (!harness.pass) process.exitCode = 1;
  }, 0);
}

export { test };

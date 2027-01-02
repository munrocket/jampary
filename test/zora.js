// zora test harness, loaded from the CDN in browsers and from node_modules in Node.
// GitHub Pages only serves tracked files, so the browser must not import node_modules.
// Uses createHarness() because zora's default auto-start waits for window's `load` event,
// which can fire before the dynamic CDN import() resolves.

const ZORA_VERSION = '6.0.4';
const DEFAULT_TIMEOUT = 60000;

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

const { createHarness, createTAPReporter } = await import(
  isBrowser
    ? `https://cdn.jsdelivr.net/npm/zora@${ZORA_VERSION}/dist/index.js`
    : 'zora'
);

const harness = createHarness();
const test = (description, spec, opts) =>
  harness.test(description, spec, { timeout: DEFAULT_TIMEOUT, ...opts });
test.skip = (description, spec, opts) =>
  harness.skip(description, spec, { timeout: DEFAULT_TIMEOUT, ...opts });
test.only = (description, spec, opts) =>
  harness.only(description, spec, { timeout: DEFAULT_TIMEOUT, ...opts });

let started = false;
export async function report() {
  if (started) return;
  started = true;
  let passed = true;
  const tapReporter = createTAPReporter();
  await harness.report({
    reporter: async (stream) => {
      async function* inspect() {
        for await (const msg of stream) {
          if ((msg.type === 'ASSERTION' && !msg.data.pass) || msg.type === 'ERROR') {
            passed = false;
          }
          yield msg;
        }
      }
      return tapReporter(inspect());
    },
  });
  return passed;
}

if (!isBrowser) {
  setTimeout(async () => {
    try {
      const passed = await report();
      if (!passed) process.exitCode = 1;
    } catch (err) {
      console.error(err);
      process.exitCode = 1;
    }
  }, 0);
}

export { test };

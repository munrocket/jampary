// zora test harness, loaded from the CDN in browsers and from node_modules in Node.
// GitHub Pages only serves tracked files, so the browser must not import node_modules.

const ZORA_VERSION = '3.1.9';

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

const { test } = await import(
  isBrowser
    ? `https://cdn.jsdelivr.net/npm/zora@${ZORA_VERSION}/dist/bundle/index.mjs`
    : 'zora'
);

export { test };

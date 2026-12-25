import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGE = '/test/unit.html';
const TIMEOUT = Number(process.env.TEST_TIMEOUT || 300000);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm'
};

function serve() {
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0]);
    const file = path.join(ROOT, clean === '/' ? 'index.html' : clean);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function main() {
  const { server, port } = await serve();
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu']
  });
  let code = 1;
  try {
    const page = await browser.newPage();
    const logs = [];
    page.on('console', msg => logs.push(msg.text()));
    page.on('pageerror', err => logs.push(String(err)));

    await page.goto('http://127.0.0.1:' + port + PAGE);
    const ready = await page.waitForFunction(
      () => document.body.getAttribute('data-status'),
      null,
      { timeout: TIMEOUT }
    ).then(() => true, () => false);

    if (!ready) {
      process.stdout.write(logs.join('\n') + '\n');
      throw new Error('Unit tests did not finish within ' + (TIMEOUT / 1000) + 's');
    }

    const result = await page.evaluate(() => {
      const collect = id => Array.from(document.querySelectorAll('#' + id + ' details.suite')).map(d => ({
        name: d.querySelector('summary').firstElementChild.textContent,
        count: d.querySelector('.suite-count').textContent
      }));
      return {
        status: document.body.getAttribute('data-status'),
        title: document.getElementById('title').textContent,
        passed: document.getElementById('badge-pass').textContent,
        failed: document.getElementById('badge-fail').textContent,
        gpu: document.getElementById('view-count-gpu').textContent,
        cpuSuites: collect('cpu-suites'),
        gpuSuites: collect('gpu-suites')
      };
    });

    const print = (label, suites) => {
      process.stdout.write(label + ' (' + suites.length + ' suites)\n');
      for (const suite of suites) {
        process.stdout.write('  ' + suite.name + ' — ' + suite.count + '\n');
      }
    };
    print('CPU', result.cpuSuites);
    print('GPU', result.gpuSuites);
    process.stdout.write(result.title + '\n');
    process.stdout.write(result.passed + ', ' + result.failed + ' (gpu: ' + result.gpu + ')\n');

    if (result.status === 'pass') {
      code = 0;
    } else {
      const raw = await page.evaluate(() => document.getElementById('raw-tap').textContent);
      process.stdout.write(raw + '\n');
    }
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(code);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

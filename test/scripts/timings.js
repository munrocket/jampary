import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test', 'timings.json');
const GRADES = [15, 26, 41, 56, 60, 100, 300, 500, 1000];
const KEYS = [
  { key: 'add', header: 'add (+)' },
  { key: 'sub', header: 'sub (-)' },
  { key: 'mul', header: 'mul (*)' },
  { key: 'div', header: 'div (/)' },
  { key: 'parse', header: 'str->arb' },
  { key: 'format', header: 'arb->str' },
  { key: 'sin', header: 'sin' },
  { key: 'cos', header: 'cos' },
  { key: 'exp', header: 'exp' },
  { key: 'log', header: 'log' },
  { key: 'pow', header: 'pow' },
  { key: 'opsMean', header: 'ops mean' },
  { key: 'convMean', header: 'conv mean' },
  { key: 'mathMean', header: 'math mean' }
];

async function canReach(url) {
  try {
    const res = await fetch(url, { method: 'GET' });
    return res.ok;
  } catch (err) {
    return false;
  }
}

async function ensureServer() {
  for (const port of [1234, 1235]) {
    const url = 'http://127.0.0.1:' + port + '/test/benchmark.html';
    if (await canReach(url)) return { base: 'http://127.0.0.1:' + port, child: null };
  }
  const child = spawn('npx', ['servez', '-p', '1234'], {
    cwd: ROOT,
    stdio: 'ignore'
  });
  const started = Date.now();
  while (Date.now() - started < 15000) {
    if (await canReach('http://127.0.0.1:1234/test/benchmark.html')) {
      return { base: 'http://127.0.0.1:1234', child };
    }
    await new Promise(r => setTimeout(r, 200));
  }
  child.kill();
  throw new Error('Could not start or reach the local static server');
}

async function waitForBenchmark(page, digits) {
  const deadline = Date.now() + 1200000;
  let last = '';
  while (Date.now() < deadline) {
    const title = await page.evaluate(() => {
      const el = document.getElementById('title');
      return el ? el.textContent || '' : '';
    });
    if (title && title !== last) {
      process.stdout.write('  ' + title + '\n');
      last = title;
    }
    if (/Ops & String Conversion Benchmark/.test(title)) return;
    if (/Benchmark error/.test(title)) throw new Error(title);
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('Timed out waiting for the ' + digits + '-digit ops benchmark');
}

async function scrapeGrade(page, base, digits) {
  await page.goto(base + '/test/benchmark.html?digits=' + digits, { waitUntil: 'networkidle' });
  await page.waitForSelector('#run:not([disabled])', { timeout: 120000 });
  await page.click('#run');
  await waitForBenchmark(page, digits);
  return page.$eval('#bench-results table', (table, keys) => {
    const headers = Array.from(table.querySelectorAll('thead th')).map(th => th.textContent.trim());
    return Array.from(table.querySelectorAll('tbody tr')).map(tr => {
      const cells = Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim());
      const results = {};
      keys.forEach(item => {
        const idx = headers.indexOf(item.header);
        const raw = idx >= 0 ? (cells[idx] || '') : '';
        if (raw === '-' || raw === 'fail' || raw === 'n/a' || raw === '') results[item.key] = raw || 'n/a';
        else {
          const n = Number(raw);
          results[item.key] = Number.isFinite(n) ? n : raw;
        }
      });
      return { name: cells[0], results };
    });
  }, KEYS);
}

function browserName(userAgent) {
  const ua = String(userAgent || '');
  if (/Edg\//.test(ua)) return 'Edge';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\/|Chromium\/|HeadlessChrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Unknown';
}

function mdCell(value) {
  if (value == null || value === '') return 'n/a';
  return String(value);
}

function markdownGradeTable(grade) {
  const cols = KEYS.filter(item => item.key.indexOf('Mean') === -1);
  const header = '| library | ' + cols.map(item => item.header).join(' | ') + ' |';
  const sep = '| ' + ['---'].concat(cols.map(() => '---')).join(' | ') + ' |';
  const lines = [header, sep];
  (grade.rows || []).forEach(row => {
    const cells = cols.map(item => mdCell(row.results ? row.results[item.key] : 'n/a'));
    lines.push('| ' + row.name + ' | ' + cells.join(' | ') + ' |');
  });
  return lines.join('\n');
}

function markdownOpTable(payload, opKey, opLabel) {
  const grades = payload.grades || [];
  const names = [];
  const seen = {};
  grades.forEach(grade => {
    (grade.rows || []).forEach(row => {
      if (!seen[row.name]) {
        seen[row.name] = true;
        names.push(row.name);
      }
    });
  });
  const header = '| library | ' + grades.map(grade => grade.digits + ' digits').join(' | ') + ' |';
  const sep = '| ' + ['---'].concat(grades.map(() => '---')).join(' | ') + ' |';
  const lines = [
    '### ' + opLabel + ' (' + (payload.unit || 'ns/op') + ')',
    '',
    header,
    sep
  ];
  names.forEach(name => {
    const cells = grades.map(grade => {
      const row = (grade.rows || []).filter(r => r.name === name)[0];
      return mdCell(row && row.results ? row.results[opKey] : 'n/a');
    });
    lines.push('| ' + name + ' | ' + cells.join(' | ') + ' |');
  });
  return lines.join('\n');
}

function markdownPayload(payload) {
  return {
    ...payload,
    grades: (payload.grades || []).filter(grade => grade.digits !== 1000)
  };
}

function printMarkdown(payload) {
  const md = markdownPayload(payload);
  process.stdout.write('\n');
  (md.grades || []).forEach(grade => {
    process.stdout.write('## ' + grade.digits + ' digits\n\n');
    process.stdout.write(markdownGradeTable(grade) + '\n\n');
  });
  process.stdout.write(markdownOpTable(md, md.mean || 'opsMean', 'ops mean') + '\n');
}

async function main() {
  if (process.argv.indexOf('--print') !== -1) {
    const payload = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    printMarkdown(payload);
    return;
  }
  const server = await ensureServer();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const grades = [];
  let userAgent = '';
  try {
    userAgent = await page.evaluate(() => navigator.userAgent);
    for (let i = 0; i < GRADES.length; i++) {
      const digits = GRADES[i];
      const started = Date.now();
      process.stdout.write('Running ops benchmark at ' + digits + ' digits (' + (i + 1) + '/' + GRADES.length + ')...\n');
      const rows = await scrapeGrade(page, server.base, digits);
      grades.push({ digits, rows });
      process.stdout.write('Finished ' + digits + ' digits in ' + ((Date.now() - started) / 1000).toFixed(1) + ' s\n');
    }
  } finally {
    await browser.close();
    if (server.child) server.child.kill();
  }
  const payload = {
    generatedAt: new Date().toISOString(),
    browser: browserName(userAgent),
    userAgent,
    unit: 'ns/op',
    ops: ['add', 'sub', 'mul', 'div', 'parse', 'format', 'sin', 'cos', 'exp', 'log', 'pow'],
    mean: 'opsMean',
    grades
  };
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + '\n');
  process.stdout.write('Wrote ' + OUT + '\n');
  printMarkdown(payload);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

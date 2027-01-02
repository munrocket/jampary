import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

const SRC_DIR = path.resolve('src');
const DIST_DIR = path.resolve('dist');
const TSC_BIN = path.resolve('node_modules/.bin/tsc');

const baseOptions = {
  target: 'esnext',
  module: 'esnext',
  moduleResolution: 'bundler',
  noImplicitAny: true,
  removeComments: true,
  preserveConstEnums: true,
  sourceMap: false,
  declaration: true,
  rootDir: SRC_DIR,
  lib: ['es2018', 'esnext.bigint'],
};

const coreTsconfig = {
  compilerOptions: baseOptions,
  include: ['src/**/*.ts'],
  exclude: ['src/webgpu.ts', 'src/webgpu', 'node_modules', '**/*.spec.ts'],
};

// TS 7's dom lib includes WebGPU globals (GPUDevice, navigator.gpu, etc.).
const webgpuTsconfig = {
  compilerOptions: {
    ...baseOptions,
    lib: [...baseOptions.lib, 'dom'],
    types: [],
    newLine: 'lf',
    strict: true,
  },
  include: ['src/webgpu.ts', 'src/webgpu/**/*.ts'],
};

const PUBLIC_DTS = new Set(['jampary.d.ts', 'math.d.ts', 'mandel.d.ts', 'webgpu.d.ts']);

function listTsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function createCompiler(config) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jampary-tsc-'));
  const outDir = path.join(tmpDir, 'out');
  const configPath = path.join(tmpDir, 'tsconfig.json');
  const resolved = {
    ...config,
    compilerOptions: {
      ...config.compilerOptions,
      outDir,
      declarationDir: outDir,
    },
    include: config.include.map((p) => path.resolve(p)),
    exclude: config.exclude ? config.exclude.map((p) => path.resolve(p)) : undefined,
  };
  fs.writeFileSync(configPath, JSON.stringify(resolved, null, 2));

  let built = false;
  const compile = () => {
    if (built) return;
    fs.rmSync(outDir, { recursive: true, force: true });
    execFileSync(TSC_BIN, ['-p', configPath], { stdio: 'inherit' });
    built = true;
  };

  process.on('exit', () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    outDir,
    compile,
    invalidate() { built = false; },
  };
}

const coreCompiler = createCompiler(coreTsconfig);
const webgpuCompiler = createCompiler(webgpuTsconfig);

function tsPlugin(compiler = coreCompiler, dtsName) {
  return {
    name: 'tsc7',
    watchChange() {
      compiler.invalidate();
    },
    buildStart() {
      compiler.compile();
      for (const file of listTsFiles(SRC_DIR)) {
        this.addWatchFile(file);
      }
    },
    resolveId(source, importer) {
      if (!importer || !importer.startsWith(SRC_DIR) || !source.startsWith('.')) return null;
      const base = path.resolve(path.dirname(importer), source);
      const candidates = [
        base.endsWith('.js') ? base.slice(0, -3) + '.ts' : null,
        base + '.ts',
        path.join(base, 'index.ts'),
        base,
      ];
      for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      }
      return null;
    },
    load(id) {
      if (!id.startsWith(SRC_DIR) || !id.endsWith('.ts')) return null;
      const rel = path.relative(SRC_DIR, id).replace(/\.ts$/, '.js');
      return fs.readFileSync(path.join(compiler.outDir, rel), 'utf8');
    },
    writeBundle() {
      if (!dtsName || !PUBLIC_DTS.has(dtsName)) return;
      fs.mkdirSync(DIST_DIR, { recursive: true });
      fs.copyFileSync(
        path.join(compiler.outDir, dtsName),
        path.join(DIST_DIR, dtsName)
      );
    },
  };
}

function pruneDeclarations() {
  return {
    name: 'prune-declarations',
    writeBundle() {
      for (const name of fs.readdirSync(DIST_DIR)) {
        const fullPath = path.join(DIST_DIR, name);
        if (fs.statSync(fullPath).isDirectory()) {
          fs.rmSync(fullPath, { recursive: true, force: true });
        } else if (name.endsWith('.d.ts') && !PUBLIC_DTS.has(name)) {
          fs.unlinkSync(fullPath);
        }
      }
    },
  };
}

function isCoreModule(id) {
  return id === './jampary' || /(^|[\\/])jampary(\.ts)?$/.test(id);
}

export default [
  {
    input: 'src/jampary.ts',
    output: [
      { file: 'dist/jampary.js', name: 'Jampary', format: 'iife', exports: 'named' },
      { file: 'dist/jampary.esm.js', name: 'Jampary', format: 'esm', exports: 'named' },
    ],
    plugins: [ tsPlugin(coreCompiler, 'jampary.d.ts'), pruneDeclarations() ]
  },
  {
    input: 'src/math.ts',
    external: isCoreModule,
    output: [
      {
        file: 'dist/math.js',
        name: 'JamparyMath',
        format: 'iife',
        exports: 'named',
        globals: (id) => isCoreModule(id) ? 'Jampary' : id,
      },
      {
        file: 'dist/math.esm.js',
        name: 'JamparyMath',
        format: 'esm',
        exports: 'named',
        paths: (id) => isCoreModule(id) ? './jampary.esm.js' : id,
      },
    ],
    plugins: [ tsPlugin(coreCompiler, 'math.d.ts'), pruneDeclarations() ]
  },
  {
    input: 'src/mandel.ts',
    external: isCoreModule,
    output: [
      {
        file: 'dist/mandel.js',
        name: 'JamparyMandel',
        format: 'iife',
        exports: 'named',
        globals: (id) => isCoreModule(id) ? 'Jampary' : id,
      },
      {
        file: 'dist/mandel.esm.js',
        name: 'JamparyMandel',
        format: 'esm',
        exports: 'named',
        paths: (id) => isCoreModule(id) ? './jampary.esm.js' : id,
      },
    ],
    plugins: [ tsPlugin(coreCompiler, 'mandel.d.ts'), pruneDeclarations() ]
  },
  {
    input: 'src/webgpu.ts',
    output: [
      { file: 'dist/webgpu.js', name: 'JamparyWebGPU', format: 'iife', exports: 'named' },
      { file: 'dist/webgpu.esm.js', format: 'esm' },
    ],
    plugins: [ tsPlugin(webgpuCompiler, 'webgpu.d.ts'), pruneDeclarations() ]
  }
];

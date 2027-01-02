import fs from 'fs';
import path from 'path';
import typescript from 'rollup-plugin-typescript2';

const tsconfig = {
  "compilerOptions": {
    "target": "esnext",
    "module": "es6",
    "moduleResolution": "node",
    "noImplicitAny": true,
    "removeComments": true,
    "preserveConstEnums": true,
    "outDir": "./dist",
    "declarationDir": "./dist",
    "sourceMap": false,
    "declaration": true,
    "lib": ["es2018", "esnext.bigint"]
  },
  "include": ["src/**/*.ts"],
  "exclude": ["src/webgpu.ts", "src/webgpu", "node_modules", "**/*.spec.ts"]
}

// Only the optional WebGPU target needs browser and device types.
const webgpuConfig = {
  compilerOptions: {
    ...tsconfig.compilerOptions,
    lib: [...tsconfig.compilerOptions.lib, 'dom'],
    types: [],
    newLine: 'lf',
    strict: true,
  },
  // Load the WebGPU globals for this build without adding a triple-slash
  // dependency to the emitted declarations. Newer DOM libs include them.
  files: ['node_modules/@webgpu/types/dist/index.d.ts'],
  include: ['src/webgpu.ts', 'src/webgpu/**/*.ts'],
};

function tsPlugin(config = tsconfig) {
  return typescript({ tsconfigOverride: config, useTsconfigDeclarationDir: true });
}

const PUBLIC_DTS = new Set(['jampary.d.ts', 'math.d.ts', 'mandel.d.ts', 'webgpu.d.ts']);

function pruneDeclarations() {
  return {
    name: 'prune-declarations',
    writeBundle() {
      const dist = path.resolve('dist');
      for (const name of fs.readdirSync(dist)) {
        const fullPath = path.join(dist, name);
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
    plugins: [ tsPlugin(), pruneDeclarations() ]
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
    plugins: [ tsPlugin(), pruneDeclarations() ]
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
    plugins: [ tsPlugin(), pruneDeclarations() ]
  },
  {
    input: 'src/webgpu.ts',
    output: [
      { file: 'dist/webgpu.js', name: 'JamparyWebGPU', format: 'iife', exports: 'named' },
      { file: 'dist/webgpu.esm.js', format: 'esm' },
    ],
    plugins: [ tsPlugin(webgpuConfig), pruneDeclarations() ]
  }
];

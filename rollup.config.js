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
  "exclude": ["node_modules", "**/*.spec.ts"]
}

function tsPlugin() {
  return typescript({ tsconfigOverride: tsconfig, useTsconfigDeclarationDir: true });
}

const PUBLIC_DTS = new Set(['jampary.d.ts', 'math.d.ts', 'mandel.d.ts']);

function pruneDeclarations() {
  return {
    name: 'prune-declarations',
    writeBundle() {
      const dist = path.resolve('dist');
      for (const name of fs.readdirSync(dist)) {
        if (name.endsWith('.d.ts') && !PUBLIC_DTS.has(name)) {
          fs.unlinkSync(path.join(dist, name));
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
  }
];

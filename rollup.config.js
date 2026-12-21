import pkg from './package.json';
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
    "sourceMap": false,
    "declaration": false,
    "lib": ["es2018", "esnext.bigint"]
  },
  "include": ["src/**/*.ts"],
  "exclude": ["node_modules", "**/*.spec.ts"]
}

function tsPlugin() {
  return typescript({ tsconfigOverride: tsconfig });
}

export default [
  {
    input: 'src/jampary.ts',
    output: [
      { file: pkg.main, name: 'Jampary', format: 'iife', exports: 'named' },
      { file: pkg.module, name: 'Jampary', format: 'esm', exports: 'named' },
    ],
    plugins: [ tsPlugin() ]
  },
  {
    input: 'src/fixed.ts',
    output: [
      { file: 'dist/fixed-point.js', name: 'FixedPoint', format: 'iife', exports: 'named' },
    ],
    plugins: [ tsPlugin() ]
  },
  {
    input: 'src/float.ts',
    output: [
      { file: 'dist/floating-point.js', name: 'Floating', format: 'iife', exports: 'named' },
    ],
    plugins: [ tsPlugin() ]
  }
];

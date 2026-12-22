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
    input: 'src/math.ts',
    output: [
      { file: 'dist/math.js', name: 'JamparyMath', format: 'iife', exports: 'named' },
      { file: 'dist/math.esm.js', name: 'JamparyMath', format: 'esm', exports: 'named' },
    ],
    plugins: [ tsPlugin() ]
  }
];

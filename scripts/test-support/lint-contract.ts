// Keep each example in its own file. A parser failure or another rule
// reporting the same line cannot stand in for the expected diagnostic.
const javascript = {
  "constructor-super": "class Child extends Parent { constructor() {} }",
  "for-direction": "for (let i = 0; i < 10; i--) consume(i);",
  "getter-return": "const item = {get value(){ console.log('read'); }};",
  "no-async-promise-executor": "new Promise(async (resolve) => resolve(1));",
  "no-case-declarations": "switch (key) { case 1: let v = 1; consume(v); }",
  "no-class-assign": "class Item {} Item = null;",
  "no-compare-neg-zero": "consume(input === -0);",
  "no-cond-assign": "if (value = 1) consume(value);",
  "no-const-assign": "const value=1; value=2;",
  "no-constant-binary-expression": "consume([] === []);",
  "no-constant-condition": "if (false) consume(1);",
  "no-control-regex": "consume(/\\x03/);",
  "no-debugger": "debugger;",
  "no-dupe-class-members": "class A { f(){} f(){} }",
  "no-dupe-else-if": "if (a) f(); else if (a) g();",
  "no-dupe-keys": "consume({a:1,a:2});",
  "no-duplicate-case": "switch(x){case 1: break; case 1: break;}",
  "no-empty": "if (test) {}",
  "no-empty-character-class": "consume(/[]/);",
  "no-empty-pattern": "const {} = value;",
  "no-empty-static-block": "class A { static {} }",
  "no-ex-assign": "try { f(); } catch (error) { error=1; }",
  "no-extra-boolean-cast": "if (!!x) f();",
  "no-fallthrough": "switch(key){case 1: a(); case 2: b();}",
  "no-func-assign": "function f(){} f = 1;",
  "no-global-assign": "Object = 0;",
  "no-import-assign": "import { item } from './example'; item = 1;",
  "no-invalid-regexp": "new RegExp('[');",
  "no-irregular-whitespace": "const\u00a0item = 1;",
  "no-loss-of-precision": "consume(9007199254740993);",
  "no-misleading-character-class": "consume(/[a\\u0301]/);",
  "no-new-native-nonconstructor": "new Symbol('x');",
  "no-obj-calls": "Math();",
  "no-prototype-builtins": "input.hasOwnProperty('key');",
  "no-regex-spaces": "consume(/a   b/);",
  "no-self-assign": "value = value;",
  "no-setter-return": "const item = {set v(x){return x;}};",
  "no-shadow-restricted-names": "function read(undefined){return undefined;}",
  "no-sparse-arrays": "consume([1,,2]);",
  "no-this-before-super":
    "class Child extends Parent { constructor() {this.x=1;super();} }",
  "no-unassigned-vars": "let v; console.log(v);",
  "no-undef": "syntheticMissing();",
  "no-unexpected-multiline": "const result = func\n(1);",
  "no-unreachable": "function f(){return;consume(1);}",
  "no-unsafe-finally": "function f(){try{return 1;}finally{return 2;}}",
  "no-unsafe-negation": "if (!key in item) f();",
  "no-unsafe-optional-chaining": "(value?.item).name;",
  "no-unused-labels": "unused: while (ready) run();",
  "no-unused-private-class-members": "class A { #value=1; }",
  "no-useless-assignment": "let n=1; n=2; consume(n);",
  "no-useless-backreference": "consume(/(a\\1)/);",
  "no-useless-catch": "try { work(); } catch(error) { throw error; }",
  "no-useless-escape": "consume('\\!');",
  "preserve-caught-error":
    "try {work();} catch (error) { throw new Error('failed'); }",
  "require-yield": "function* entries(){return 1;}",
  "use-isnan": "consume(value === NaN);",
  "valid-typeof": "consume(typeof x === 'strn');",
};
const commonjs = {
  "no-delete-var": "var v = 1; delete v;",
  "no-dupe-args": "function read(key,key){ return key; }",
  "no-nonoctal-decimal-escape": "module.exports = '\\8';",
  "no-octal": "module.exports = 0123;",
  "no-redeclare": "var a=1; var a=2;",
  "no-with": "with (obj) { run(); }",
};
const typescript = {
  "no-var": "var v=1; consume(v);",
  "prefer-const": "let v=1; consume(v);",
  "prefer-rest-params": "function f(){return arguments[0];}",
  "prefer-spread": "sum.apply(null, values);",
};
const react = {
  "rules-of-hooks":
    "import {useState} from 'react';export function View({ready}){ if (ready) useState(0); return null; }",
  "exhaustive-deps":
    "import {useEffect} from 'react';export function View({id}){ useEffect(()=>log(id),[]); return null; }",
  "static-components":
    "export function View(){ const Nested=()=> <div/>; return <Nested/>; }",
  "use-memo":
    "import {useMemo} from 'react';export function View(){const val=useMemo((x)=>x,[]);return <p>{val}</p>;}",
  "incompatible-library":
    "import {useForm} from 'react-hook-form';export function View(){const {watch}=useForm();return <div>{watch('name')}</div>;}",
  immutability:
    "export function View({item}){item.x=1;return <div>{item.x}</div>;}",
  globals:
    "let count=0;export function View(){count=count+1;return <div>{count}</div>;}",
  refs: "import {useRef} from 'react';export function View(){const ref=useRef(1);return <div>{ref.current}</div>;}",
  "set-state-in-effect":
    "import {useState,useEffect} from 'react';export function View({id}){const [v,set]=useState(0);useEffect(()=>{set(id)},[id]);return <div>{v}</div>;}",
  "error-boundaries":
    "export function View(){try{return <Child/>;} catch {return null;}}",
  purity: "export function View(){return <div>{Math.random()}</div>;}",
  "set-state-in-render":
    "import {useState} from 'react';export function View(){const [v,set]=useState(1);set(v+1);return <div>{v}</div>;}",
  "unsupported-syntax":
    "export function View({id}){return <div>{eval(id)}</div>}",
};
const warnings = new Set([
  "exhaustive-deps",
  "incompatible-library",
  "unsupported-syntax",
]);
function cases(
  group: Record<string, string>,
  extension: string,
  reactRule = false,
) {
  return Object.entries(group).map(([name, source]) => ({
    file: (reactRule ? "apps/web/src/" : "scripts/") + name + "." + extension,
    source,
    rule: reactRule ? "react-hooks/" + name : name,
    severity: warnings.has(name) ? "warn" : "error",
  }));
}
export const lintFaults = [
  {
    file: "scripts/browser-globals.ts",
    source: "AudioSession = null;",
    rule: "no-global-assign",
    severity: "error",
  },
  {
    file: "scripts/node-scope.mjs",
    source: "window.alert('test');",
    rule: "no-undef",
    severity: "error",
  },
  ...cases(javascript, "mjs"),
  ...cases(commonjs, "cjs"),
  ...cases(typescript, "ts"),
  ...cases(react, "tsx", true),
  {
    file: "apps/web/src/memo.tsx",
    source:
      "import {useMemo} from 'react';export function View({a,b}){const item=useMemo(()=>({a,b}),[a]);return <div>{item.b}</div>;}",
    rule: "react-hooks/exhaustive-deps",
    severity: "warn",
  },
  {
    file: "packages/ui/src/refresh.tsx",
    source:
      "export function View(){return <div/>;} export function helper(){return true;}",
    rule: "react-refresh/only-export-components",
    severity: "warn",
  },
];

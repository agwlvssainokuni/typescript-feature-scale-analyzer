/*
 * Copyright 2026 agwlvssainokuni
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isTargetRelativePath, scanProject } from "../src/scan/project.ts";
import type { ScannedProject } from "../src/scan/project.ts";
import { parseExcludePatterns } from "../src/scan/exclude.ts";
import { InputError } from "../src/core/errors.ts";
import type { InputIssue } from "../src/core/errors.ts";
import { JsxEmit } from "typescript/sync";

function makeProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fsa-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

test("tsconfig.json の対象のうち、.d.ts とテストのファイルを除き、相対パスの辞書順に並べる（FR2.1・FR2.2）", () => {
  const dir = makeProject({
    "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "preserve" }, include: ["src"] }),
    "src/b.ts": "export const b = 1;\n",
    "src/a/Z.tsx": "export const z = 1;\n",
    "src/a/a.ts": "export const a = 1;\n",
    // 大文字と小文字を区別しないファイルシステムでも重ならない名前にする
    "src/C.ts": "export const C = 1;\n",
    "src/types.d.ts": "declare const x: number;\n",
    "src/a.test.ts": "export {};\n",
    "src/c.spec.tsx": "export {};\n",
    "src/__tests__/d.ts": "export {};\n",
    "src/e.js": "export {};\n",
    "other/outside.ts": "export {};\n",
  });
  try {
    const scanned = scanProject(dir);
    assert.deepEqual(
      scanned.files.map((f) => f.relativePath),
      ["src/C.ts", "src/a/Z.tsx", "src/a/a.ts", "src/b.ts"],
    );
    assert.equal(scanned.compilerOptions.noEmit, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tsconfig.json がない・読めないときは入力の誤り（FR2.1）", () => {
  const none = makeProject({ "src/a.ts": "export {};\n" });
  const broken = makeProject({ "tsconfig.json": "{ \"compilerOptions\": { \"strict\": } }" });
  try {
    assert.throws(() => scanProject(none), InputError);
    assert.throws(() => scanProject(broken), InputError);
    assert.throws(() => scanProject(path.join(none, "missing")), InputError);
  } finally {
    fs.rmSync(none, { recursive: true, force: true });
    fs.rmSync(broken, { recursive: true, force: true });
  }
});

/** Vite のひな形と同じ構成：tsconfig.json は references だけを持つ。 */
const SOLUTION = JSON.stringify({ files: [], references: [{ path: "./tsconfig.node.json" }, { path: "./tsconfig.app.json" }] });

function scanOf(files: Record<string, string>, excludes: string[] = []): ScannedProject {
  const dir = makeProject(files);
  try {
    return scanProject(dir, parseExcludePatterns(excludes));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function issuesOf(files: Record<string, string>, excludes: string[] = []): readonly InputIssue[] {
  try {
    scanOf(files, excludes);
  } catch (e) {
    if (e instanceof InputError) return e.issues;
    throw e;
  }
  return assert.fail("入力の誤りになりませんでした");
}

test("references だけの tsconfig.json は、参照先の対象を合わせ、対象が最も多い設定のコンパイラの設定を使う", () => {
  const scanned = scanOf({
    "tsconfig.json": SOLUTION,
    "tsconfig.app.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" }, include: ["src"] }),
    "tsconfig.node.json": JSON.stringify({ compilerOptions: { module: "nodenext" }, include: ["vite.config.ts"] }),
    "vite.config.ts": "export default {};\n",
    "src/a.tsx": "export const a = 1;\n",
    "src/b.ts": "export const b = 1;\n",
    "src/b.test.ts": "export {};\n",
  });
  assert.deepEqual(scanned.files.map((f) => f.relativePath), ["src/a.tsx", "src/b.ts", "vite.config.ts"]);
  assert.equal(scanned.programFiles.length, 4);
  // 先に書いた tsconfig.node.json ではなく、対象の多い tsconfig.app.json の設定
  assert.equal(scanned.compilerOptions.jsx, JsxEmit.ReactJSX);
  assert.equal(path.basename(scanned.compilerOptions.configFilePath as string), "tsconfig.app.json");
  assert.deepEqual(scanned.referencedConfigs, [
    { relativePath: "tsconfig.app.json", targetFileCount: 2 },
    { relativePath: "tsconfig.node.json", targetFileCount: 1 },
  ]);
  assert.deepEqual(scanned.configWarnings, []);
});

test("references はディレクトリの指定・入れ子・互いの参照もたどり、2 つの設定に入るファイルは 1 度だけ数える", () => {
  const scanned = scanOf({
    "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./packages" }, { path: "./packages/b" }] }),
    "packages/tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./a" }] }),
    "packages/a/tsconfig.json": JSON.stringify({ include: ["src", "../shared"], references: [{ path: "../b" }] }),
    "packages/b/tsconfig.json": JSON.stringify({ include: ["src", "../shared"], references: [{ path: "../a", circular: true }] }),
    "packages/a/src/a.ts": "export const a = 1;\n",
    "packages/b/src/b.ts": "export const b = 1;\n",
    "packages/shared/s.ts": "export const s = 1;\n",
  });
  assert.deepEqual(scanned.files.map((f) => f.relativePath), ["packages/a/src/a.ts", "packages/b/src/b.ts", "packages/shared/s.ts"]);
  assert.equal(scanned.programFiles.length, 3);
});

test("自分の対象がある tsconfig.json の references はたどらない（前の版と同じ対象のまま）", () => {
  const scanned = scanOf({
    "tsconfig.json": JSON.stringify({ include: ["src"], references: [{ path: "./tsconfig.node.json" }] }),
    "tsconfig.node.json": JSON.stringify({ include: ["vite.config.ts"] }),
    "vite.config.ts": "export default {};\n",
    "src/a.ts": "export const a = 1;\n",
  });
  assert.deepEqual(scanned.files.map((f) => f.relativePath), ["src/a.ts"]);
  assert.deepEqual(scanned.referencedConfigs, []);
});

test("参照先の paths は合わせ、同じ名前で行き先が違うときは、対象の多い設定のものを使って警告する", () => {
  const scanned = scanOf({
    "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./a" }, { path: "./b" }] }),
    "a/tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"], "same/*": ["../same/*"] } }, include: ["src"] }),
    "b/tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"], "same/*": ["../same/*"], "b/*": ["./src/*"] } }, include: ["src"] }),
    "a/src/a1.ts": "export const a = 1;\n",
    "a/src/a2.ts": "export const a = 1;\n",
    "b/src/b.ts": "export const b = 1;\n",
  });
  const paths = scanned.compilerOptions.paths!;
  assert.deepEqual(Object.keys(paths).sort(), ["@/*", "b/*", "same/*"]);
  assert.deepEqual(paths["@/*"], ["./src/*"]);
  assert.match(paths["b/*"]![0]!, /^\/.*\/b\/src\/\*$/);
  assert.deepEqual(scanned.configWarnings, [
    "paths の @/* の行き先が a/tsconfig.json と b/tsconfig.json で違います（a/tsconfig.json のものを使うので、b/tsconfig.json のファイルの取り込みを正しくたどれないことがあります）",
  ]);
});

test("参照先がない・読めないとき、対象が 1 つもないときは、直し方を示す入力の誤り", () => {
  const missing = issuesOf({ "tsconfig.json": SOLUTION, "tsconfig.app.json": '{ "include": [ }' });
  assert.deepEqual(missing.map((i) => i.file), ["tsconfig.node.json", "tsconfig.app.json"]);
  assert.match(missing[0]!.reason, /^tsconfig\.json の references の先の設定がありません$/);

  const empty = issuesOf({ "tsconfig.json": JSON.stringify({ include: ["src"] }), "other/a.ts": "export {};\n" });
  assert.deepEqual(empty.map((i) => [i.reason, i.file]), [["計測の対象のファイルが 1 つもありません", "tsconfig.json"]]);

  const excluded = issuesOf({ "tsconfig.json": JSON.stringify({ include: ["src"] }), "src/a.ts": "export {};\n" }, ["src/**"]);
  assert.deepEqual(excluded.map((i) => [i.reason, i.item]), [["すべての対象のファイル（1 件）が除外のパターンに当たり、計測するものがありません", "excludes・--exclude"]]);
});

test("対象のファイルの判定", () => {
  assert.equal(isTargetRelativePath("src/node_modules/x.ts"), false);
  assert.equal(isTargetRelativePath("src/x.tsx"), true);
  assert.equal(isTargetRelativePath("src/x.d.ts"), false);
});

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
import { scanProject } from "../src/scan/project.ts";
import { readSource } from "../src/measure/lines.ts";
import { measureFile } from "../src/measure/units.ts";
import { createAnalysisContext } from "../src/graph/callGraph.ts";
import { collectDeclaredLines } from "../src/graph/declaredLines.ts";

const TSCONFIG = JSON.stringify({
  compilerOptions: { jsx: "preserve", strict: true, target: "es2022", module: "esnext", moduleResolution: "bundler" },
  include: ["src"],
});

/** 単位のないファイルの宣言ごとに、[code の行数, 使う単位の名前]。 */
function declared(files: Record<string, string[]>): Record<string, [number, string[]]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fsa-"));
  try {
    for (const [rel, lines] of Object.entries({ "tsconfig.json": [TSCONFIG], ...files })) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, [...lines, ""].join("\n"));
    }
    const scanned = scanProject(dir);
    const measurements = scanned.files.map((f) => measureFile(f.relativePath, readSource(f.absolutePath)));
    const ctx = createAnalysisContext(scanned, measurements);
    const result = collectDeclaredLines(ctx);
    ctx.dispose();
    for (const m of measurements) {
      const code = result.filter((d) => d.relativePath === m.relativePath).reduce((n, d) => n + d.lines.code, 0);
      assert.ok(code <= m.outside.code, m.relativePath);
      if (m.units.length > 0) assert.equal(code, 0, "単位のあるファイルは対象にしない");
    }
    return Object.fromEntries(result.map((d) => [`${path.basename(d.relativePath)}#${d.name}`, [d.lines.code, [...d.usedBy].map((s) => s.split("#")[1]!).sort()]]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("型と定数は宣言ごとに、名前を書いた単位を集める（別の宣言を通した使い方と、名前を変えた取り込みを含む）", () => {
  const got = declared({
    "src/types.ts": [
      "export interface Order {",
      "  customer: Customer;",
      "}",
      "export type Customer = { name: string };",
      "export enum Status { Open, Closed }",
      "export interface Unused { x: string }",
      "export type OnlyUnused = Unused;",
    ],
    "src/limits.ts": ["const MAX = 10;", "export default { max: MAX };"],
    "src/barrel.ts": ['export { Status as State } from "./types";'],
    "src/a.ts": [
      'import type { Order } from "./types";',
      'import limits from "./limits";',
      "interface Props { order: Order }",
      "export function useProps(p: Props) { return p; }",
      "export function useLimits() { return limits.max; }",
    ],
    "src/b.ts": [
      'import { State } from "./barrel";',
      'import * as types from "./types";',
      "export function useState() { return State.Open; }",
      "export function useNamespace(c: types.Customer) { return c.name; }",
      "export function shadow() { const Order = 1; return Order; }",
    ],
  });
  assert.deepEqual(got, {
    "limits.ts#MAX": [1, ["useLimits"]],
    "limits.ts#default": [1, ["useLimits"]],
    "types.ts#Order": [3, ["useProps"]],
    "types.ts#Customer": [1, ["useNamespace", "useProps"]],
    "types.ts#Status": [1, ["useState"]],
    "types.ts#Unused": [1, []],
    "types.ts#OnlyUnused": [1, []],
  });
});

test("起動の処理のように機能の決まらないところも使う宣言は、使う単位を決めない", () => {
  const got = declared({
    "src/config.ts": ["export const ROOT = '#root';", "export const TITLE = 'title';", "export const all = { TITLE };", "export const NAME = 'name';", "export const lang = { ja: 1 };"],
    "src/main.ts": ['import { ROOT, all } from "./config";', 'import * as config2 from "./config2";', "document.querySelector(ROOT);", "console.log(all);", "register(config2);", "declare function register(x: unknown): void;"],
    "src/config2.ts": ["export const words = { ok: 'OK' };"],
    "src/a.ts": ['import { ROOT, TITLE, NAME } from "./config";', 'import { words } from "./config2";', "export function f() { return [ROOT, TITLE, NAME, words]; }"],
  });
  assert.deepEqual(got["config.ts#ROOT"], [1, []]);
  // 別の宣言（all）を通して起動の処理が使うもの
  assert.deepEqual(got["config.ts#TITLE"], [1, []]);
  assert.deepEqual(got["config.ts#NAME"], [1, ["f"]]);
  // モジュール全体を渡したもの
  assert.deepEqual(got["config2.ts#words"], [1, []]);
});

test("文言の辞書は 1 件ごとに、鍵の文字列を書いた単位を集める（全体を起動の処理で登録していてもよい）", () => {
  const got = declared({
    "src/ja.ts": [
      "export const ja = {",
      "  orders: {",
      "    title: '受注',",
      "    long:",
      "      '長い' +",
      "      '文言',",
      "    count_one: '1 件',",
      "    count_other: '{{count}} 件',",
      "    unused: 'orders.title',",
      "  },",
      "  status: { open: '受付', closed: '終了' },",
      "  menu: { home: 'ホーム' },",
      "  plain: '点のない鍵',",
      "} as const;",
    ],
    "src/flat.ts": ["const en: Record<string, string> = {", "  'orders.title': 'Orders',", "  'orders.other': 'Other',", "};", "export const messages = { en };"],
    "src/main.ts": ['import { ja } from "./ja";', 'import { messages } from "./flat";', "init(ja, messages);", "declare function init(...x: unknown[]): void;"],
    "src/a.tsx": [
      "declare function t(key: string, o?: object): string;",
      "const MENU = [{ label: 'menu.home' }];",
      "export function Orders() { return <p title={t('orders.title')}>{t('orders.long')}{t('orders.count', { count: 2 })}</p>; }",
      "export function Badge(p: { s: string }) { return <b>{t(`status.${p.s}`)}</b>; }",
      "export function Menu() { return MENU.map((m) => t(m.label)); }",
      "export function Plain() { return t('plain'); }",
    ],
  });
  assert.deepEqual(got, {
    "ja.ts#ja.orders.title": [1, ["Orders"]],
    "ja.ts#ja.orders.long": [3, ["Orders"]],
    "ja.ts#ja.orders.count_one": [1, ["Orders"]],
    "ja.ts#ja.orders.count_other": [1, ["Orders"]],
    "ja.ts#ja.orders.unused": [1, []],
    "ja.ts#ja.status.open": [1, ["Badge"]],
    "ja.ts#ja.status.closed": [0, ["Badge"]],
    "ja.ts#ja.menu.home": [1, ["Menu"]],
    "ja.ts#ja.plain": [1, []],
    "flat.ts#en.orders.title": [1, ["Orders"]],
    "flat.ts#en.orders.other": [1, []],
    "flat.ts#messages": [1, []],
    "main.ts#init": [1, []],
  });
});

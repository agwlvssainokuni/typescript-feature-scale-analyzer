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
import { allocate, reconcile } from "../src/allocation/allocate.ts";
import type { AllocationInput } from "../src/allocation/allocate.ts";
import { Fraction, addTriple } from "../src/core/fraction.ts";
import type { FractionTriple } from "../src/core/fraction.ts";
import { displayValue } from "../src/core/display.ts";

const c = (code: number, comment: number, blank: number) => ({ code, comment, blank });
const s = (t: FractionTriple): string[] => [t.code.toString(), t.comment.toString(), t.blank.toString()];

function reachMap(entries: Record<string, string[]>): Map<string, Set<string>> {
  return new Map(Object.entries(entries).map(([k, v]) => [k, new Set(v)]));
}

test("10 行を 3 機能で分けると正確な値の合計は 10、表示は 3.33 が 3 つで差 0.01 の注記（FR6.3〜FR6.5）", () => {
  const input: AllocationInput = {
    featureIds: ["C", "A", "B"],
    files: [{ relativePath: "src/s.ts", parseStatus: "PARSED", totals: c(10, 0, 0), outside: c(0, 0, 0), unattributed: c(0, 0, 0) }],
    units: [{ signature: "src/s.ts#shared", relativePath: "src/s.ts", inUnit: c(10, 0, 0) }],
    featuresByUnit: reachMap({ "src/s.ts#shared": ["A", "B", "C"] }),
    reachedCountByFeature: new Map([["A", 1], ["B", 1], ["C", 1]]),
  };
  const result = allocate(input);
  assert.deepEqual(result.features.map((f) => f.featureId), ["A", "B", "C"]);
  for (const f of result.features) {
    assert.equal(f.total.code.toString(), "10/3");
    assert.equal(f.allocated.code.toString(), "10/3");
    assert.ok(f.direct.code.isZero() && f.implicit.code.isZero());
    assert.equal(displayValue(f.total.code), "3.33");
  }
  const rec = reconcile(result);
  assert.equal(rec.status, "OK");
  assert.equal(rec.targetsTotal.code.toString(), "10");
  assert.deepEqual(rec.displayRoundingNotes, [{ lineClass: "CODE", displayedSumHundredths: 999n, total: 10, diffHundredths: 1n }]);
});

test("単位の外の行は単位の行の比率で分ける（Java 版 11.6 の Calc.java の例を TypeScript の単位に置き換えたもの）（FR6.1・FR6.2）", () => {
  const input: AllocationInput = {
    featureIds: ["A", "B", "X"],
    files: [
      { relativePath: "src/calc.ts", parseStatus: "PARSED", totals: c(16, 4, 4), outside: c(6, 1, 2), unattributed: c(0, 1, 0) },
      { relativePath: "src/only.ts", parseStatus: "PARSED", totals: c(2, 0, 1), outside: c(2, 0, 1), unattributed: c(0, 0, 0) },
      { relativePath: "src/x.ts", parseStatus: "PARSED", totals: c(3, 1, 0), outside: c(1, 1, 0), unattributed: c(0, 0, 0) },
      { relativePath: "src/bad.ts", parseStatus: "UNPARSED", totals: c(5, 2, 1), outside: c(5, 2, 1), unattributed: c(0, 0, 0) },
    ],
    units: [
      { signature: "src/calc.ts#Calc.add", relativePath: "src/calc.ts", inUnit: c(3, 1, 1) },
      { signature: "src/calc.ts#Calc.legacySum", relativePath: "src/calc.ts", inUnit: c(7, 1, 1) },
      { signature: "src/x.ts#onlyX", relativePath: "src/x.ts", inUnit: c(2, 0, 0) },
    ],
    featuresByUnit: reachMap({ "src/calc.ts#Calc.add": ["A", "B"], "src/x.ts#onlyX": ["X"] }),
    reachedCountByFeature: new Map([["A", 1], ["B", 1], ["X", 1]]),
  };
  const result = allocate(input);
  const [a, b, x] = result.features;
  assert.deepEqual(s(a!.total), ["12/5", "3/4", "1"]);
  assert.deepEqual(s(b!.total), ["12/5", "3/4", "1"]);
  assert.deepEqual(s(a!.allocated), ["12/5", "3/4", "1"]);
  // x.ts：単位の行は X だけ（DIRECT）、単位の外の comment 1 行は code の比率で X へ（ALLOCATED）
  assert.deepEqual(s(x!.direct), ["2", "0", "0"]);
  assert.deepEqual(s(x!.allocated), ["1", "1", "0"]);
  // UNREACHED：calc.ts の 56/5・3/2・2。単位のない only.ts の 2・0・1 は、到達の有無を決められないので NO_UNIT に分ける
  assert.deepEqual(s(result.buckets.UNREACHED), ["56/5", "3/2", "2"]);
  // 一覧に出すのは未到達の行があるファイルだけ（単位のない only.ts と、解析できない bad.ts は入らない）
  assert.deepEqual(result.unreachedFiles.map((f) => [f.relativePath, s(f.unreached), f.fileCode, f.unreachedUnits, f.unitCount]), [["src/calc.ts", ["56/5", "3/2", "2"], 16, ["Calc.legacySum"], 2]]);
  assert.deepEqual(s(result.buckets.NO_UNIT), ["2", "0", "1"]);
  assert.deepEqual(s(result.buckets.UNATTRIBUTED), ["0", "1", "0"]);
  assert.deepEqual(s(result.buckets.UNPARSED), ["5", "2", "1"]);
  const rec = reconcile(result);
  assert.equal(rec.status, "OK");
  assert.deepEqual(rec.grandTotals, c(26, 7, 6));
  assert.deepEqual(s(rec.diff), ["0", "0", "0"]);
  assert.deepEqual(rec.sumOfTargets.filter((t) => t.target === "BUCKET").map((t) => t.bucket), ["UNREACHED", "NO_UNIT", "UNATTRIBUTED", "UNPARSED"]);
});

test("単位なしの枠に入るのは、単位が 1 つもないファイルの行だけ（末尾のコメントは未帰属、使われない単位のあるファイルは未到達）", () => {
  const result = allocate({
    featureIds: ["A"],
    files: [
      { relativePath: "src/messages.ts", parseStatus: "PARSED", totals: c(8, 3, 1), outside: c(8, 2, 1), unattributed: c(0, 1, 0) },
      { relativePath: "src/unused.ts", parseStatus: "PARSED", totals: c(5, 1, 0), outside: c(1, 1, 0), unattributed: c(0, 0, 0) },
    ],
    units: [{ signature: "src/unused.ts#f", relativePath: "src/unused.ts", inUnit: c(4, 0, 0) }],
    featuresByUnit: reachMap({}),
    reachedCountByFeature: new Map(),
  });
  assert.deepEqual(s(result.buckets.NO_UNIT), ["8", "2", "1"]);
  assert.deepEqual(s(result.buckets.UNREACHED), ["5", "1", "0"]);
  assert.deepEqual(s(result.buckets.UNATTRIBUTED), ["0", "1", "0"]);
  assert.equal(reconcile(result).status, "OK");
});

test("単位のないファイルの行は、宣言を使う単位に到達した機能へ暗黙の紐づけで分け、決まらない分は単位なしに残す", () => {
  const result = allocate({
    featureIds: ["A", "B"],
    files: [
      { relativePath: "types.ts", parseStatus: "PARSED", totals: c(12, 3, 1), outside: c(12, 2, 1), unattributed: c(0, 1, 0) },
      { relativePath: "u.ts", parseStatus: "PARSED", totals: c(6, 0, 0), outside: c(0, 0, 0), unattributed: c(0, 0, 0) },
    ],
    units: [
      { signature: "u.ts#a", relativePath: "u.ts", inUnit: c(2, 0, 0) },
      { signature: "u.ts#ab", relativePath: "u.ts", inUnit: c(2, 0, 0) },
      { signature: "u.ts#dead", relativePath: "u.ts", inUnit: c(2, 0, 0) },
    ],
    declaredLines: [
      { relativePath: "types.ts", name: "OnlyA", lines: c(4, 1, 0), usedBy: new Set(["u.ts#a", "u.ts#dead"]) },
      { relativePath: "types.ts", name: "Both", lines: c(4, 0, 0), usedBy: new Set(["u.ts#a", "u.ts#ab"]) },
      { relativePath: "types.ts", name: "Dead", lines: c(2, 0, 0), usedBy: new Set(["u.ts#dead"]) },
    ],
    featuresByUnit: reachMap({ "u.ts#a": ["A"], "u.ts#ab": ["A", "B"] }),
    reachedCountByFeature: new Map([["A", 2], ["B", 1]]),
  });
  const [a, b] = result.features;
  // 宣言の 10 行は A 4 + 2、B 2、残り 2。宣言の外の 2 行（取り込みなど）は、その比率で分ける
  assert.deepEqual(s(a!.implicit), ["36/5", "2", "3/5"]);
  assert.deepEqual(s(b!.implicit), ["12/5", "0", "1/5"]);
  assert.deepEqual(s(result.buckets.NO_UNIT), ["12/5", "0", "1/5"]);
  assert.deepEqual(s(a!.direct), ["2", "0", "0"]);
  assert.deepEqual(s(a!.allocated), ["1", "0", "0"]);
  assert.deepEqual(result.unreachedFiles.map((f) => f.relativePath), ["u.ts"]);
  assert.equal(reconcile(result).status, "OK");
});

test("未到達のファイルは未到達の code の多い順（同じなら comment・blank・相対パスの順）に並び、合計は未到達の枠と一致する", () => {
  const file = (name: string, code: number, comment: number) => ({ relativePath: name, parseStatus: "PARSED" as const, totals: c(code, comment, 0), outside: c(0, 0, 0), unattributed: c(0, 0, 0) });
  const unit = (file: string, name: string, code: number, comment = 0) => ({ signature: `${file}#${name}`, relativePath: file, inUnit: c(code, comment, 0) });
  const result = allocate({
    featureIds: ["A"],
    files: [file("a.ts", 9, 0), file("b.ts", 10, 0), file("c.ts", 9, 1), file("d.ts", 9, 0), file("used.ts", 50, 0), file("e.ts", 100, 0)],
    units: [unit("a.ts", "f", 9), unit("b.ts", "g", 4), unit("b.ts", "f", 6), unit("c.ts", "f", 9, 1), unit("d.ts", "f", 9), unit("used.ts", "f", 50), unit("e.ts", "dead", 2), unit("e.ts", "live", 98)],
    featuresByUnit: reachMap({ "used.ts#f": ["A"], "e.ts#live": ["A"] }),
    reachedCountByFeature: new Map([["A", 2]]),
  });
  assert.deepEqual(result.unreachedFiles.map((f) => f.relativePath), ["b.ts", "c.ts", "a.ts", "d.ts", "e.ts"]);
  assert.deepEqual(result.unreachedFiles.map((f) => f.unreachedUnits), [["f", "g"], ["f"], ["f"], ["f"], ["dead"]]);
  assert.deepEqual(s(result.unreachedFiles.map((f) => f.unreached).reduce(addTriple)), s(result.buckets.UNREACHED));
});

test("按分の結果から 1 行を落とすと NG（FR6.4）", () => {
  const input: AllocationInput = {
    featureIds: ["A"],
    files: [{ relativePath: "src/a.ts", parseStatus: "PARSED", totals: c(3, 1, 0), outside: c(1, 0, 0), unattributed: c(0, 1, 0) }],
    units: [{ signature: "src/a.ts#f", relativePath: "src/a.ts", inUnit: c(2, 0, 0) }],
    featuresByUnit: reachMap({ "src/a.ts#f": ["A"] }),
    reachedCountByFeature: new Map([["A", 1]]),
  };
  const result = allocate(input);
  assert.equal(reconcile(result).status, "OK");
  const a = result.features[0]!;
  a.total = { ...a.total, code: a.total.code.sub(Fraction.ONE) };
  const rec = reconcile(result);
  assert.equal(rec.status, "NG");
  assert.deepEqual(s(rec.diff), ["1", "0", "0"]);
});

test("知らない機能を指す到達は内部エラー", () => {
  assert.throws(() =>
    allocate({
      featureIds: [],
      files: [{ relativePath: "a.ts", parseStatus: "PARSED", totals: c(1, 0, 0), outside: c(0, 0, 0), unattributed: c(0, 0, 0) }],
      units: [{ signature: "a.ts#f", relativePath: "a.ts", inUnit: c(1, 0, 0) }],
      featuresByUnit: reachMap({ "a.ts#f": ["Z"] }),
      reachedCountByFeature: new Map(),
    }),
  );
});

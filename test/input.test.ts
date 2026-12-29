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
import { parseEntrypoints } from "../src/input/entrypoints.ts";
import { InputError } from "../src/core/errors.ts";
import type { InputIssue } from "../src/core/errors.ts";

function issuesOf(text: string): InputIssue[] {
  try {
    parseEntrypoints(text, "entrypoints.yaml");
  } catch (e) {
    assert.ok(e instanceof InputError);
    return [...e.issues];
  }
  assert.fail("InputError が投げられませんでした");
}

test("正しい定義を読める（FR1.2）", () => {
  const def = parseEntrypoints(
    [
      'schemaVersion: "1.0"',
      "features:",
      "  - featureId: ORDERS",
      "    description: 受注一覧",
      "    routes:",
      "      - path: /orders",
      "      - path: /orders/:id",
      "  - featureId: CUSTOMERS",
      "    routes:",
      "      - path: /customers",
      "",
    ].join("\n"),
    "entrypoints.yaml",
  );
  assert.equal(def.schemaVersion, "1.0");
  assert.deepEqual(
    def.features.map((f) => [f.featureId, f.description, f.routes.map((r) => r.path)]),
    [
      ["ORDERS", "受注一覧", ["/orders", "/orders/:id"]],
      ["CUSTOMERS", undefined, ["/customers"]],
    ],
  );
});

test("featureId の欠けと重複・知らないキー・空の routes を、止めずに行の順で集める（FR1.2）", () => {
  const issues = issuesOf(
    [
      "features:",
      "  - description: x",
      "    routes:",
      "      - path: /a",
      "  - featureId: A",
      "    routes: []",
      "  - featureId: A",
      "    colour: red",
      "    routes:",
      "      - path: /b",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    issues.map((i) => [i.line, i.item]),
    [
      [2, "features[0].featureId"],
      [6, "features[1].routes"],
      [7, "features[2].featureId"],
      [8, "features[2].colour"],
    ],
  );
  assert.ok(issues.every((i) => i.file === "entrypoints.yaml" && i.fix.length > 0));
});

test("空の features と featureId の形の誤り（FR1.2）", () => {
  assert.deepEqual(issuesOf("features: []\n").map((i) => i.item), ["features"]);
  assert.deepEqual(
    issuesOf("features:\n  - featureId: 'a b'\n    routes:\n      - path: /x\n").map((i) => i.item),
    ["features[0].featureId"],
  );
});

test("units だけ・routes だけ・両方の機能を読める（実アプリ FR1.1・FR1.3）", () => {
  const def = parseEntrypoints(
    [
      "features:",
      "  - featureId: ONLY_UNITS",
      "    units:",
      "      - src/features/a/APage.tsx#APage",
      "      - src/features/a/BPage.tsx#BPage",
      "  - featureId: ONLY_ROUTES",
      "    routes:",
      "      - path: /r",
      "  - featureId: BOTH",
      "    routes:",
      "      - path: /b",
      "    units:",
      "      - src/b.ts#b",
      "",
    ].join("\n"),
    "entrypoints.yaml",
  );
  assert.deepEqual(
    def.features.map((f) => [f.featureId, f.routes.map((r) => r.path), (f.units ?? []).map((u) => [u.signature, u.line])]),
    [
      ["ONLY_UNITS", [], [["src/features/a/APage.tsx#APage", 4], ["src/features/a/BPage.tsx#BPage", 5]]],
      ["ONLY_ROUTES", ["/r"], []],
      ["BOTH", ["/b"], [["src/b.ts#b", 13]]],
    ],
  );
});

test("routes と units のどちらもない機能・# のない値・空白・空・重複は、行と項目つきの誤り（実アプリ FR1.1）", () => {
  const issues = issuesOf(
    [
      "features:",
      "  - featureId: NONE",
      "    description: x",
      "  - featureId: BAD",
      "    units:",
      "      - src/a.ts",
      "      - src/a.ts#a b",
      '      - ""',
      "      - src/a.ts#a",
      "      - src/a.ts#a",
      "  - featureId: EMPTY",
      "    units: []",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    issues.map((i) => [i.line, i.item]),
    [
      [2, "features[0].routes"],
      [6, "features[1].units[0]"],
      [7, "features[1].units[1]"],
      [8, "features[1].units[2]"],
      [10, "features[1].units[4]"],
      [12, "features[2].units"],
    ],
  );
  assert.match(issues[0]!.reason, /routes と units のどちらもありません/);
  assert.match(issues[1]!.reason, /<相対パス>#<名前> の形ではありません/);
  assert.match(issues[2]!.reason, /空白を含んでいます/);
  assert.match(issues[4]!.reason, /重なっています/);
  assert.ok(issues.every((i) => i.file === "entrypoints.yaml" && i.fix.length > 0));
});

test("同じシグネチャでも別の機能なら重複にしない（実アプリ FR1.1）", () => {
  const def = parseEntrypoints(
    ["features:", "  - featureId: A", "    units: [src/x.ts#x]", "  - featureId: B", "    units: [src/x.ts#x]", ""].join("\n"),
    "entrypoints.yaml",
  );
  assert.deepEqual(def.features.map((f) => (f.units ?? []).map((u) => u.signature)), [["src/x.ts#x"], ["src/x.ts#x"]]);
});

test("アンカー・別名・タグ・2 つめの文書は行つきの誤り（FR1.3）", () => {
  const anchor = issuesOf(
    ["features:", "  - &f featureId: A", "    routes:", "      - path: /a", "  - *f", ""].join("\n"),
  );
  assert.deepEqual(
    anchor.map((i) => [i.line, i.reason]),
    [
      [2, "アンカー（&）は使えません"],
      [5, "別名（*）は使えません"],
    ],
  );
  const tag = issuesOf("features: !!seq\n  - featureId: A\n    routes:\n      - path: /a\n");
  assert.deepEqual(tag.map((i) => [i.line, i.reason]), [[1, "タグ（!）は使えません"]]);
  const docs = issuesOf("features:\n  - featureId: A\n    routes:\n      - path: /a\n---\nfeatures: []\n");
  assert.deepEqual(docs.map((i) => [i.line, i.reason]), [[5, "2 つめ以降の文書は使えません"]]);
});

test("ignoredRoutes（わざと機能に割り当てないルート）を読み、書き方の誤りは routes と同じように集める", () => {
  const features = ["features:", "  - featureId: A", "    routes:", "      - path: /a"];
  const def = parseEntrypoints([...features, "ignoredRoutes:", "  - path: /admin", '  - path: "*"', ""].join("\n"), "entrypoints.yaml");
  assert.deepEqual(def.ignoredRoutes, [{ path: "/admin", line: 6 }, { path: "*", line: 7 }]);
  assert.deepEqual(parseEntrypoints([...features, ""].join("\n"), "entrypoints.yaml").ignoredRoutes, []);

  const issues = issuesOf([...features, "ignoredRoutes:", "  - /admin", "  - path: ''", "  - path: /b", "    why: x", ""].join("\n"));
  assert.deepEqual(issues.map((i) => [i.line, i.item]), [[6, "ignoredRoutes[0]"], [7, "ignoredRoutes[1].path"], [9, "ignoredRoutes[2].why"]]);
  assert.deepEqual(issuesOf([...features, "ignoredRoutes: []", ""].join("\n")).map((i) => i.item), ["ignoredRoutes"]);
});

test("excludes（除外のパターン）を読み、書き方の誤りは行と項目つきで集める", () => {
  const features = ["features:", "  - featureId: A", "    routes:", "      - path: /a"];
  const parse = (lines: string[]) => parseEntrypoints([...features, ...lines, ""].join("\n"), "entrypoints.yaml").excludes.map((p) => [p.text, p.source]);
  assert.deepEqual(parse(["excludes:", "  - e2e/**", '  - "**/*.gen.ts"']), [["e2e/**", "DEFINITION"], ["**/*.gen.ts", "DEFINITION"]]);
  assert.deepEqual(parse([]), []);

  const issues = issuesOf([...features, "excludes:", "  - /src/**", "  - ''", "  - a/b.ts", "  - 3", "  - a/b.ts", ""].join("\n"));
  assert.deepEqual(
    issues.map((i) => [i.line, i.item, i.reason]),
    [
      [6, "excludes[0]", "除外のパターンが / で始まっています（対象ルートからの相対パスで書きます）：/src/**"],
      [7, "excludes[1]", "除外のパターンが空です"],
      [9, "excludes[3]", "excludes の値が文字列ではありません"],
      [10, "excludes[4]", "excludes の値 a/b.ts が重なっています"],
    ],
  );
  assert.ok(issues.every((i) => i.file === "entrypoints.yaml"));
  assert.deepEqual(issuesOf([...features, "excludes: e2e/**", ""].join("\n")).map((i) => i.item), ["excludes"]);
  // 引用符のない * は YAML の別名と読まれるので、直し方で引用符を示す
  const [alias] = issuesOf([...features, "excludes:", "  - **/*.gen.ts", ""].join("\n"));
  assert.equal(alias!.line, 6);
  assert.match(alias!.fix, /引用符で囲んで/);
});

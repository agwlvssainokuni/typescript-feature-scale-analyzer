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
import { checkRouteCoverage, computeReach } from "../src/reach/reach.ts";
import type { RouteEntry } from "../src/graph/routes.ts";
import type { CallSite } from "../src/graph/callGraph.ts";
import type { Unit } from "../src/measure/units.ts";
import type { FeatureSpec } from "../src/input/entrypoints.ts";

function unit(signature: string): Unit {
  return {
    signature,
    relativePath: signature.split("#")[0]!,
    name: signature.split("#")[1]!,
    startPos: 0,
    endPos: 1,
    startLine: 1,
    endLine: 1,
    declarationKeys: [],
    inUnit: { code: 0, comment: 0, blank: 0 },
  };
}

function route(path: string, elementSig: string | undefined): RouteEntry {
  return { path, relativePath: "src/router.tsx", line: 1, elementTag: elementSig, elementUnits: elementSig ? [unit(elementSig)] : [], elementWrappers: [], elementNonUnitTags: [] };
}

function call(caller: string, callee: string): CallSite {
  return { callerSignature: caller, calleeSignature: callee, relativePath: caller.split("#")[0]!, line: 1, column: 1, kind: "CALL" };
}

test("起点から幅優先でたどり、循環でも 1 回だけ到達する（FR5.2・FR5.4・FR5.5）", () => {
  const result = computeReach(
    [
      { featureId: "ORDERS", description: undefined, routes: [{ path: "/orders/", line: 1 }] },
      { featureId: "CUSTOMERS", description: undefined, routes: [{ path: "customers", line: 2 }] },
    ],
    [route("/orders", "p#Orders"), route("/customers", "p#Customers")],
    [
      call("p#Orders", "l#a"),
      call("l#a", "l#b"),
      call("l#b", "l#a"), // 循環
      call("l#b", "l#b"), // 再帰
      call("p#Customers", "l#b"),
      call("l#unused", "l#a"),
    ],
  );
  assert.deepEqual(
    result.reaches.map((r) => [r.featureId, r.signature, r.reachKind, r.distance]),
    [
      ["CUSTOMERS", "l#a", "DIRECT", 2],
      ["CUSTOMERS", "l#b", "DIRECT", 1],
      ["CUSTOMERS", "p#Customers", "ENTRY_POINT", 0],
      ["ORDERS", "l#a", "DIRECT", 1],
      ["ORDERS", "l#b", "DIRECT", 2],
      ["ORDERS", "p#Orders", "ENTRY_POINT", 0],
    ],
  );
  assert.deepEqual([...result.featuresByUnit.get("l#a")!].sort(), ["CUSTOMERS", "ORDERS"]);
  assert.equal(result.featuresByUnit.has("l#unused"), false);
  assert.equal(result.reachedCountByFeature.get("ORDERS"), 3);
  assert.deepEqual(result.warnings, []);
});

test("起点が見つからない機能は警告を集めて続ける（FR5.3）", () => {
  const result = computeReach(
    [
      { featureId: "A", description: undefined, routes: [{ path: "/missing", line: 1 }, { path: "/a", line: 2 }] },
      { featureId: "B", description: undefined, routes: [{ path: "/div", line: 3 }] },
    ],
    [route("/a", "p#A"), route("/div", undefined)],
    [],
  );
  assert.deepEqual(result.warnings, [
    { featureId: "A", path: "/missing", reason: "NO_ROUTE" },
    { featureId: "B", path: "/div", reason: "ELEMENT_NOT_UNIT" },
  ]);
  assert.deepEqual(result.reaches.map((r) => r.signature), ["p#A"]);
  assert.equal(result.reachedCountByFeature.get("B"), 0);
});

test("units のシグネチャに完全に一致する単位が起点になり、一致しないものは警告にして続ける（実アプリ FR1.2）", () => {
  const result = computeReach(
    [
      {
        featureId: "U",
        description: undefined,
        routes: [],
        units: [
          { signature: "src/p.tsx#Page", line: 1 },
          { signature: "src/p.tsx#page", line: 2 }, // 大文字と小文字が違うので一致しない
        ],
      },
      { featureId: "V", description: undefined, routes: [], units: [{ signature: "src/missing.tsx#Gone", line: 3 }] },
      { featureId: "W", description: undefined, routes: [{ path: "/w", line: 4 }], units: [{ signature: "l#b", line: 5 }] },
    ],
    [route("/w", "p#W")],
    [call("src/p.tsx#Page", "l#a"), call("l#a", "l#b")],
    new Set(["src/p.tsx#Page", "l#a", "l#b", "p#W"]),
  );
  assert.deepEqual(
    result.reaches.map((r) => [r.featureId, r.signature, r.reachKind, r.distance]),
    [
      ["U", "l#a", "DIRECT", 1],
      ["U", "l#b", "DIRECT", 2],
      ["U", "src/p.tsx#Page", "ENTRY_POINT", 0],
      ["W", "l#b", "ENTRY_POINT", 0],
      ["W", "p#W", "ENTRY_POINT", 0],
    ],
  );
  assert.deepEqual(result.warnings, [
    { featureId: "U", path: "src/p.tsx#page", reason: "UNIT_NOT_FOUND" },
    { featureId: "V", path: "src/missing.tsx#Gone", reason: "UNIT_NOT_FOUND" },
  ]);
  assert.equal(result.reachedCountByFeature.get("V"), 0);
});

/** 流れてきた関数の値への辺（passedBy は、「値を書いた単位」か「値を書いた単位>直接受け取った単位」）。 */
function passed(caller: string, callee: string, passedBy: string[]): CallSite {
  return { ...call(caller, callee), passedBy: passedBy.map((p) => p.split(">")).map(([by, to]) => (to ? { by: by!, to } : { by: by! })) };
}

function unitFeature(featureId: string, ...signatures: string[]): FeatureSpec {
  return { featureId, description: undefined, routes: [], units: signatures.map((signature, i) => ({ signature, line: i + 1 })) };
}

function reachedBy(features: FeatureSpec[], callSites: CallSite[]): Record<string, string[]> {
  const units = new Set(callSites.flatMap((c) => [c.callerSignature, c.calleeSignature]));
  const { reaches } = computeReach(features, [], callSites, units);
  return Object.fromEntries(features.map((f) => [f.featureId, reaches.filter((r) => r.featureId === f.featureId).map((r) => r.signature)]));
}

test("流れてきた関数への辺は、その値を渡した単位に到達した機能だけがたどる", () => {
  const sites = [
    call("p#A", "c#Dialog"),
    call("p#B", "c#Dialog"),
    passed("c#Dialog", "p#A", ["p#A>c#Dialog"]),
    passed("c#Dialog", "p#B", ["p#B>c#Dialog"]),
    passed("c#Dialog", "l#renderA", ["p#A"]),
    passed("c#Dialog", "l#renderBoth", ["p#A", "p#B"]),
  ];
  assert.deepEqual(reachedBy([unitFeature("A", "p#A"), unitFeature("B", "p#B")], sites), {
    A: ["c#Dialog", "l#renderA", "l#renderBoth", "p#A"],
    B: ["c#Dialog", "l#renderBoth", "p#B"],
  });
});

test("渡した単位に、辺の呼び出し元より後で到達しても、辺をたどる。距離は両方に到達した後の段になる", () => {
  const sites = [call("p#A", "c#Dialog"), call("p#A", "l#x"), call("l#x", "l#passer"), passed("c#Dialog", "l#target", ["l#passer"])];
  const { reaches } = computeReach([unitFeature("A", "p#A")], [], sites, new Set(["p#A"]));
  assert.deepEqual(
    reaches.map((r) => [r.signature, r.distance]),
    [["c#Dialog", 1], ["l#passer", 2], ["l#target", 3], ["l#x", 1], ["p#A", 0]],
  );
});

test("渡した単位にどの機能も到達しなければ（画面の枠など）、辺を今までどおりたどり、その先へも進む", () => {
  const sites = [
    call("p#A", "l#useWorkspace"),
    passed("p#A", "app#Shell", ["app#Shell"]),
    call("app#Shell", "l#read"),
    call("p#B", "l#useWorkspace"),
  ];
  assert.deepEqual(reachedBy([unitFeature("A", "p#A"), unitFeature("B", "p#B")], sites), {
    A: ["app#Shell", "l#read", "l#useWorkspace", "p#A"],
    B: ["l#useWorkspace", "p#B"],
  });
});

test("どの機能も到達しない単位が渡した関数は、受け取った単位に機能が到達していればたどらず、到達していなければたどる", () => {
  const sites = [
    // 使われていない関数が、機能の使う共通の関数 mapAll へ直接渡している
    call("p#A", "l#mapAll"),
    call("l#unused", "l#mapAll"),
    passed("l#mapAll", "l#toRow", ["l#unused>l#mapAll"]),
    // 起動のときに、機能の使わない登録の関数へ渡している
    call("p#A", "l#send"),
    call("app#install", "l#setLanguage"),
    passed("l#send", "app#currentLanguage", ["app#install>l#setLanguage"]),
  ];
  assert.deepEqual(reachedBy([unitFeature("A", "p#A")], sites), { A: ["app#currentLanguage", "l#mapAll", "l#send", "p#A"] });
});

test("どの機能にも割り当てていないルートを集める：転送だけ・除外した画面・units に書いた画面・ignoredRoutes は除く", () => {
  const guard = unit("g#Guard");
  const wrapped = (path: string, page: string): RouteEntry => ({ ...route(path, undefined), elementUnits: [guard, unit(page)], elementWrappers: [guard] });
  const routes: RouteEntry[] = [
    route("/orders", "p#Orders"),
    route("/orders/:id", "p#Order"),
    route("/moved", undefined), // <Navigate> だけ、または path だけのルート
    { ...route("/hoc", undefined), elementNonUnitTags: ["Hoc"] },
    { ...route("/excluded", undefined), elementNonUnitTags: ["Ex"], elementExcludedFile: "src/Ex.tsx" },
    wrapped("/users", "p#Users"),
    wrapped("/groups", "p#Groups"),
    route("/admin", "p#Admin"),
    route("/*", "p#NotFound"),
  ];
  const features: FeatureSpec[] = [
    { featureId: "ORDERS", description: undefined, routes: [{ path: "orders/", line: 1 }] },
    // 包む部品だけが合っても、中の画面（Groups）を割り当てたことにはしない
    { featureId: "USERS", description: undefined, routes: [], units: [{ signature: "g#Guard", line: 2 }, { signature: "p#Users", line: 3 }] },
  ];
  const coverage = checkRouteCoverage(features, routes, [{ path: "*", line: 5 }, { path: "/admin/", line: 6 }, { path: "/old", line: 7 }]);
  assert.deepEqual(coverage.unassigned.map((r) => r.path), ["/orders/:id", "/hoc", "/groups"]);
  assert.deepEqual(coverage.ignored, [{ path: "*", matched: true }, { path: "/admin/", matched: true }, { path: "/old", matched: false }]);
  assert.equal(coverage.routeCount, 9);
});

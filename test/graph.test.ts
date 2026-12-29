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
import { buildCallGraph, createAnalysisContext } from "../src/graph/callGraph.ts";
import { closeCompilerApi, openProgram } from "../src/compiler/compiler.ts";
import { joinRoutePath, normalizeRoutePath, readRoutes } from "../src/graph/routes.ts";
import { computeReach } from "../src/reach/reach.ts";

const TSCONFIG = JSON.stringify({
  compilerOptions: { jsx: "preserve", strict: true, target: "es2022", module: "esnext", moduleResolution: "bundler" },
  include: ["src"],
});

function analyze(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fsa-"));
  try {
    for (const [rel, content] of Object.entries({ "tsconfig.json": TSCONFIG, ...files })) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    const scanned = scanProject(dir);
    const measurements = scanned.files.map((f) => measureFile(f.relativePath, readSource(f.absolutePath)));
    const ctx = createAnalysisContext(scanned, measurements);
    const routes = readRoutes(ctx);
    const graph = buildCallGraph(ctx, routes.excludedNodeKeys);
    return { routes, graph };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const LIB = [
  "export function formatItem(x: number): string { return String(x); }",
  "export function submitOrder(): void {}",
  "export interface Api { save(): void }",
  "export class Store {",
  "  constructor() {}",
  "  load(): void {}",
  "}",
  "export class Plain {}",
  "",
].join("\n");

const PAGE = [
  'import { useState } from "react";',
  'import { formatItem, submitOrder, Store, Plain } from "./lib";',
  'import type { Api } from "./lib";',
  "function Child() { return <span />; }",
  "export function Page(props: { api: Api; any: any; obj: Record<string, () => void>; key: string }) {",
  "  const [v] = useState(0);",
  "  const items = [1, 2].map(formatItem);",
  "  const assigned = submitOrder;",
  "  const s = new Store();",
  "  s.load();",
  "  new Plain();",
  "  props.api.save();",
  "  props.any.run();",
  "  props.obj[props.key]();",
  "  return (",
  "    <div onClick={submitOrder}>",
  "      <Child />",
  "      <button onClick={() => submitOrder()} />",
  "    </div>",
  "  );",
  "}",
  "",
].join("\n");

test("呼び出し・new・JSX の子・ハンドラーの中の呼び出し・引数と属性の参照を数え、代入の参照は数えない（FR4.1〜FR4.3）", () => {
  const { graph } = analyze({ "src/lib.ts": LIB, "src/Page.tsx": PAGE });
  assert.deepEqual(
    graph.callSites.map((c) => [c.callerSignature, c.calleeSignature, c.line, c.kind]),
    [
      ["src/Page.tsx#Page", "src/lib.ts#formatItem", 7, "REFERENCE"],
      ["src/Page.tsx#Page", "src/lib.ts#Store.constructor", 9, "NEW"],
      ["src/Page.tsx#Page", "src/lib.ts#Store.load", 10, "CALL"],
      ["src/Page.tsx#Page", "src/lib.ts#submitOrder", 16, "REFERENCE"],
      ["src/Page.tsx#Page", "src/Page.tsx#Child", 17, "JSX"],
      ["src/Page.tsx#Page", "src/lib.ts#submitOrder", 18, "CALL"],
    ],
  );
});

test("react からの呼び出しとコンストラクタのないクラスの new は外部、決まらない呼び出しは理由つき（FR4.4・FR4.5）", () => {
  const { graph } = analyze({ "src/lib.ts": LIB, "src/Page.tsx": PAGE });
  // useState・map・new Plain()・String（lib の formatItem の中）が外部
  assert.equal(graph.externalCallCount, 4);
  assert.deepEqual(
    graph.unresolved.map((u) => [u.reason, u.line, u.expression, u.callerSignature]),
    [
      ["NO_IMPLEMENTATION", 12, "props.api.save()", "src/Page.tsx#Page"],
      ["RECEIVER_UNKNOWN", 13, "props.any.run()", "src/Page.tsx#Page"],
      ["DYNAMIC", 14, "props.obj[props.key]()", "src/Page.tsx#Page"],
    ],
  );
});

test("単位の外の呼び出しは数えない（FR4.6）", () => {
  const { graph } = analyze({
    "src/a.ts": "export function f() {}\nf();\nexport const x = [1].map(f);\nexport function g() { f(); }\n",
  });
  assert.deepEqual(graph.callSites.map((c) => [c.callerSignature, c.calleeSignature]), [["src/a.ts#g", "src/a.ts#f"]]);
  assert.equal(graph.externalCallCount, 0);
});

test("2 つの書き方のルートからパスと element の単位を読み、element の JSX は呼び出し箇所にしない（FR5.1・FR4.6）", () => {
  const { routes, graph } = analyze({
    "src/lib.ts": LIB,
    "src/Page.tsx": PAGE,
    "src/router.tsx": [
      'import { createBrowserRouter } from "react-router-dom";',
      'import { Page } from "./Page";',
      "function Layout() { return <div />; }",
      "export const router = createBrowserRouter([",
      "  {",
      "    element: <Layout />,",
      "    children: [",
      '      { path: "/orders/", element: <Page />, children: [{ index: true, element: (<Page />) }, { path: "new" }] },',
      "    ],",
      "  },",
      "]);",
      "",
    ].join("\n"),
    "src/App.tsx": [
      'import { Routes, Route } from "react-router-dom";',
      'import { Page } from "./Page";',
      "function Shell() { return <main />; }",
      "export function App() {",
      "  return (",
      "    <Routes>",
      '      <Route path="/" element={<Shell />}>',
      '        <Route path="customers" element={<Page />} />',
      "        <Route index element={<Page />} />",
      "      </Route>",
      "    </Routes>",
      "  );",
      "}",
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    routes.routes.map((r) => [r.path, r.relativePath, r.elementUnit?.signature]),
    [
      ["/", "src/App.tsx", "src/App.tsx#Shell"],
      ["/", "src/App.tsx", "src/Page.tsx#Page"],
      ["/customers", "src/App.tsx", "src/Page.tsx#Page"],
      ["/orders", "src/router.tsx", "src/Page.tsx#Page"],
      ["/orders", "src/router.tsx", "src/Page.tsx#Page"],
      ["/orders/new", "src/router.tsx", undefined],
    ],
  );
  // App の中の <Routes>・<Route> は外部の呼び出しで、element の <Page /> と <Shell /> は呼び出し箇所にならない
  assert.equal(graph.callSites.filter((c) => c.callerSignature === "src/App.tsx#App").length, 0);
});

test("根の index ルートと、根の path のないレイアウトの直下の index ルートは / になり、path: / の機能の起点になる（FR5.1・FR5.2、指摘 R-01）", () => {
  const { routes, graph } = analyze({
    "src/pages.tsx": [
      "export function Home() { return <div />; }",
      "export function Layout() { return <main />; }",
      "export function Dashboard() { return <section />; }",
      "export function Top() { return <p />; }",
      "export function Shell() { return <nav />; }",
      "",
    ].join("\n"),
    // オブジェクトの配列：根の index と、根の path のないレイアウトの直下の index
    "src/router.tsx": [
      'import { createBrowserRouter, createHashRouter } from "react-router-dom";',
      'import { Home, Layout, Dashboard } from "./pages";',
      "export const a = createBrowserRouter([{ index: true, element: <Home /> }]);",
      "export const b = createHashRouter([{ element: <Layout />, children: [{ index: true, element: <Dashboard /> }] }]);",
      "",
    ].join("\n"),
    // JSX：根の index と、根の path のないレイアウトの直下の index
    "src/App.tsx": [
      'import { Routes, Route } from "react-router-dom";',
      'import { Top, Shell, Layout } from "./pages";',
      "export function App() {",
      "  return (",
      "    <>",
      "      <Routes>",
      "        <Route index element={<Top />} />",
      "      </Routes>",
      "      <Routes>",
      "        <Route element={<Layout />}>",
      "          <Route index element={<Shell />} />",
      "        </Route>",
      "      </Routes>",
      "    </>",
      "  );",
      "}",
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    routes.routes.map((r) => [r.path, r.relativePath, r.elementUnit?.signature]),
    [
      ["/", "src/App.tsx", "src/pages.tsx#Top"],
      ["/", "src/App.tsx", "src/pages.tsx#Shell"],
      ["/", "src/router.tsx", "src/pages.tsx#Home"],
      ["/", "src/router.tsx", "src/pages.tsx#Dashboard"],
    ],
  );
  // エントリポイント定義の path: / が 4 つのルートに一致し、その element の単位が起点になる（NO_ROUTE の警告は出ない）
  const reach = computeReach([{ featureId: "HOME", description: undefined, routes: [{ path: "/", line: 1 }] }], routes.routes, graph.callSites);
  assert.deepEqual(reach.warnings, []);
  assert.deepEqual(
    reach.reaches.filter((r) => r.reachKind === "ENTRY_POINT").map((r) => r.signature),
    ["src/pages.tsx#Dashboard", "src/pages.tsx#Home", "src/pages.tsx#Shell", "src/pages.tsx#Top"],
  );
});

/** ディレクトリの配下のすべてのファイルの相対パス（`/` 区切り、辞書順）。 */
function listFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const d of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix === "" ? d.name : `${prefix}/${d.name}`;
    if (d.isDirectory()) out.push(...listFiles(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}

test("tsconfig.json の plugins を読み込まず、出力のファイルを作らず、コンパイラの書き込みは内部エラーになる（NFR4、指摘 R-03）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fsa-"));
  try {
    const marker = path.join(dir, "PLUGIN_LOADED");
    const files: Record<string, string> = {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          jsx: "preserve",
          strict: true,
          target: "es2022",
          module: "esnext",
          moduleResolution: "bundler",
          outDir: "dist",
          declaration: true,
          plugins: [{ name: "fsa-test-plugin" }],
        },
        include: ["src"],
      }),
      // 読み込まれたら目印のファイルを書くプラグイン。読み込まれなければ目印はできない。
      "node_modules/fsa-test-plugin/package.json": JSON.stringify({ name: "fsa-test-plugin", main: "index.js" }),
      "node_modules/fsa-test-plugin/index.js": `require("fs").writeFileSync(${JSON.stringify(marker)}, "loaded");\nmodule.exports = () => ({ create: (info) => info.languageService });\n`,
      "src/a.ts": "export function f(): number { return 1; }\nexport function g(): number { return f(); }\n",
    };
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    const before = listFiles(dir);

    const scanned = scanProject(dir);
    assert.equal(scanned.compilerOptions.plugins, undefined);
    const measurements = scanned.files.map((f) => measureFile(f.relativePath, readSource(f.absolutePath)));
    const ctx = createAnalysisContext(scanned, measurements);
    assert.equal(ctx.program.getCompilerOptions().plugins, undefined);
    assert.equal(ctx.program.getCompilerOptions().noEmit, true);
    const routes = readRoutes(ctx);
    const graph = buildCallGraph(ctx, routes.excludedNodeKeys);
    assert.deepEqual(graph.callSites.map((c) => [c.callerSignature, c.calleeSignature]), [["src/a.ts#g", "src/a.ts#f"]]);

    // プラグインは読み込まれず、dist などの出力のファイルもできない
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual(listFiles(dir), before);

    // noEmit を外して出力させても、書き込みは内部エラーになり、ファイルはできない
    ctx.dispose();
    const emitting = openProgram(scanned.programFiles, { ...scanned.compilerOptions, noEmit: false }, []);
    assert.equal(emitting.program.getCompilerOptions().noEmit, false);
    assert.throws(() => emitting.program.emit(), /emit is not allowed/);
    assert.deepEqual(listFiles(dir), before);
  } finally {
    closeCompilerApi();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tsconfig.json の baseUrl だけに頼る取り込みも、paths との組み合わせも、これまでどおり解決する", () => {
  const files = {
    "src/lib/util.ts": "export const util = () => 1;\n",
    "src/@/shadow.ts": "export const shadow = () => 1;\n",
    "src/a.ts": [
      'import { util } from "lib/util";',
      'import { util as viaPaths } from "@/lib/util";',
      'import { shadow } from "@/shadow";',
      "export const a = () => util();",
      "export const b = () => viaPaths();",
      "export const c = () => shadow();",
      "",
    ].join("\n"),
  };
  const edges = (compilerOptions: Record<string, unknown>): string[][] => {
    const config = { compilerOptions: { module: "esnext", moduleResolution: "bundler", ...compilerOptions }, include: ["src"] };
    const { graph } = analyze({ ...files, "tsconfig.json": JSON.stringify(config) });
    return graph.callSites.map((c) => [c.callerSignature, c.calleeSignature]);
  };
  const util = "src/lib/util.ts#util";
  const shadow = "src/@/shadow.ts#shadow";
  assert.deepEqual(edges({ baseUrl: "./src" }), [["src/a.ts#a", util], ["src/a.ts#c", shadow]]);
  // paths の置き換え先は baseUrl からの相対。paths に当たった取り込みは、見つからなくても baseUrl の下を探さない。
  assert.deepEqual(edges({ baseUrl: "./src", paths: { "@/*": ["./*"] } }), [["src/a.ts#a", util], ["src/a.ts#b", util]]);
  // baseUrl がなければ、paths に当たらない取り込みは解決しない。
  assert.deepEqual(edges({ paths: { "@/*": ["./src/*"] } }), [["src/a.ts#b", util]]);
});

test("パスの正規化と結合（FR5.1・FR5.2）", () => {
  assert.equal(normalizeRoutePath("orders/"), "/orders");
  assert.equal(normalizeRoutePath("//"), "/");
  assert.equal(joinRoutePath("/", "customers"), "/customers");
  assert.equal(joinRoutePath("/orders", ":id"), "/orders/:id");
});

test("変数で渡したルートの定義を読む：取り込んだ配列・children と展開の変数・1 件ずつの変数・定数のパス", () => {
  const { routes } = analyze({
    "src/pages.tsx": [
      "export function Shell() { return null; }",
      "export function Login() { return null; }",
      "export function Home() { return null; }",
      "export function Users() { return null; }",
      "export function Groups() { return null; }",
      "export function Help() { return null; }",
    ].join("\n"),
    "src/paths.ts": 'export const PATHS = { login: "/login", admin: { root: "admin" } } as const;\nexport const HELP = "/help";\n',
    "src/adminRoutes.tsx": [
      'import { Groups, Users } from "./pages";',
      'const groups = { path: "groups", element: <Groups /> };',
      'export default [{ path: "users", element: <Users /> }, groups];',
    ].join("\n"),
    "src/routes.tsx": [
      'import adminRoutes from "./adminRoutes";',
      'import { Help, Home, Login, Shell } from "./pages";',
      'import { HELP, PATHS as P } from "./paths";',
      "const extra = [{ path: HELP, element: <Help /> }];",
      "const home = <Home />;",
      "export const routes = [",
      "  { path: P.login, element: <Login /> },",
      "  { element: <Shell />, children: [{ index: true, element: home }, { path: P.admin.root, children: adminRoutes }] },",
      "  ...extra,",
      "] satisfies object[];",
    ].join("\n"),
    "src/App.tsx": [
      'import { createBrowserRouter } from "react-router";',
      'import { routes as appRoutes } from "./routes";',
      "export function App() { return createBrowserRouter(appRoutes); }",
      // 同じ配列を 2 回渡しても、ルートは 1 度だけ読む
      "export function Preview() { return createBrowserRouter(appRoutes); }",
    ].join("\n"),
  });
  // 相対パスと行は、ルータを作るところではなく、そのルートを書いたところ
  assert.deepEqual(
    routes.routes.map((r) => [r.path, r.relativePath, r.line, r.elementUnit?.signature]),
    [
      ["/", "src/routes.tsx", 8, "src/pages.tsx#Home"],
      ["/admin", "src/routes.tsx", 8, undefined],
      ["/admin/groups", "src/adminRoutes.tsx", 2, "src/pages.tsx#Groups"],
      ["/admin/users", "src/adminRoutes.tsx", 3, "src/pages.tsx#Users"],
      ["/help", "src/routes.tsx", 4, "src/pages.tsx#Help"],
      ["/login", "src/routes.tsx", 7, "src/pages.tsx#Login"],
    ],
  );
});

test("変数で渡したルートのうち、値が決まらないもの（引数・let・関数の戻り値）は読まず、互いを含む配列でも止まる", () => {
  const { routes } = analyze({
    "src/pages.tsx": "export function A() { return null; }\nexport function B() { return null; }\n",
    "src/router.tsx": [
      'import { createBrowserRouter } from "react-router";',
      'import { A, B } from "./pages";',
      'let changing = [{ path: "/let", element: <A /> }];',
      "changing = [];",
      'const build = () => [{ path: "/built", element: <A /> }];',
      'const outer: any[] = [{ path: "outer", element: <A />, children: inner }];',
      'const inner: any[] = [{ path: "inner", element: <B />, children: outer }];',
      "export function make(given: any[]) {",
      "  return [createBrowserRouter(given), createBrowserRouter(changing), createBrowserRouter(build()), createBrowserRouter(outer)];",
      "}",
    ].join("\n"),
  });
  assert.deepEqual(routes.routes.map((r) => r.path), ["/outer", "/outer/inner"]);
});

test("<Route> の path に書いた定数も読み、変数に入れた element の JSX は呼び出し箇所に数えない", () => {
  const { routes, graph } = analyze({
    "src/pages.tsx": "export function A() { return null; }\nexport function B() { return null; }\n",
    "src/App.tsx": [
      'import { Routes, Route, createBrowserRouter } from "react-router";',
      'import { A, B } from "./pages";',
      'const LIST = "/list";',
      "export function App() {",
      '  const routes = [{ path: "/b", element: <B /> }];',
      "  createBrowserRouter(routes);",
      "  return <Routes><Route path={LIST} element={<A />} /></Routes>;",
      "}",
    ].join("\n"),
  });
  assert.deepEqual(routes.routes.map((r) => [r.path, r.elementUnit?.signature]), [["/b", "src/pages.tsx#B"], ["/list", "src/pages.tsx#A"]]);
  // 画面を起点でなく App の呼び出しに数えると、App に届いた機能へ画面が混ざる
  assert.deepEqual(graph.callSites.filter((c) => c.kind === "JSX").map((c) => c.calleeSignature), []);
});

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
import * as ts from "../compiler/compiler.ts";
import { compareStrings } from "../scan/project.ts";
import { lineOfPosition } from "../measure/lines.ts";
import { nodeKey } from "../measure/units.ts";
import type { Unit } from "../measure/units.ts";
import { Resolver, expressionText, isIntrinsicTag, ownerOf } from "./callGraph.ts";
import type { AnalysisContext } from "./callGraph.ts";
import { stripExpression } from "./flowIndex.ts";

/** 読み取ったルート（path のないレイアウトのルートは含めない）。 */
export interface RouteEntry {
  /** 親のパスとつないで正規化したパス。 */
  path: string;
  relativePath: string;
  line: number;
  /** element のいちばん外側の要素のタグの文（表示用）。 */
  elementTag: string | undefined;
  /** element の式が使う単位（書いた順）と、lazy で読む部品の単位。画面を包む部品（ProtectedRoute など）と中の画面の両方を含む。当たらなければ空。 */
  elementUnits: Unit[];
  /** elementUnits のうち、中に別の要素を書いて包む部品（ProtectedRoute など）。 */
  elementWrappers: Unit[];
  /** element の要素のうち、対象のファイルに宣言があるのに単位に当たらない部品のタグの文（別の関数で作った部品など）。 */
  elementNonUnitTags: string[];
  /** element の要素のタグの宣言が --exclude で外したファイルにあれば、その相対パス（起点の誤りに使う。BR2.5）。 */
  elementExcludedFile?: string;
}

export interface RouteTable {
  /** パス・相対パス・行の順。 */
  routes: RouteEntry[];
  /** ルートの定義の element の JSX の節の鍵。呼び出し箇所に数えない（FR4.6）。 */
  excludedNodeKeys: Set<string>;
}

/** 定義に書いた 1 件のルート。path は、このルートを書いたまとまりの中でのパス。 */
interface WrittenRoute {
  /** path のないレイアウトのルートは undefined。 */
  path: string | undefined;
  at: ts.Node;
  element: ts.Expression | undefined;
  /** ルートの lazy（`() => import("./Users")`）。 */
  lazy: ts.Expression | undefined;
}

const ROUTER_FACTORIES = new Set(["createBrowserRouter", "createHashRouter", "createMemoryRouter"]);

/** 先頭の `/` を 1 つにし、末尾の `/` を除く（ルートは `/`）。続いた `/` も 1 つにする。 */
export function normalizeRoutePath(p: string): string {
  const collapsed = ("/" + p).replace(/\/+/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

export function joinRoutePath(parent: string, child: string): string {
  return normalizeRoutePath(`${parent}/${child}`);
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function calleeName(e: ts.Expression): string | undefined {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return undefined;
}

function jsxTagName(e: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxTagNameExpression {
  return ts.isJsxElement(e) ? e.openingElement.tagName : e.tagName;
}

/** 入れ子の <Routes> を置けるルート（末尾が *）の、中の <Routes> の基準になるパス。それ以外は undefined。 */
function nestedBaseOf(routePath: string): string | undefined {
  return routePath.endsWith("/*") ? routePath.slice(0, -2) : undefined;
}

function isComponentTag(node: ts.Node): node is ts.JsxOpeningElement | ts.JsxSelfClosingElement {
  return (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && !isIntrinsicTag(node.tagName);
}

function isRoutesElement(node: ts.Node): node is ts.JsxElement {
  return ts.isJsxElement(node) && tagText(node.openingElement.tagName) === "Routes";
}

function isJsx(node: ts.Node): boolean {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
}

function tagText(tag: ts.JsxTagNameExpression): string | undefined {
  if (ts.isIdentifier(tag)) return tag.text;
  if (ts.isPropertyAccessExpression(tag)) return tag.name.text;
  return undefined;
}

/** 識別子・プロパティのアクセスが指す、const の変数の初期値かオブジェクトのプロパティの値。1 つに決まらなければ undefined。 */
function initializerOf(checker: ts.Checker, e: ts.Identifier | ts.PropertyAccessExpression): ts.Expression | undefined {
  const name = ts.isIdentifier(e) ? e : e.name;
  let s = ts.isShorthandPropertyAssignment(name.parent) ? checker.getShorthandAssignmentValueSymbol(name.parent) : checker.getSymbolAtLocation(name);
  if (s && (s.flags & ts.SymbolFlags.Alias) !== 0) s = checker.getAliasedSymbol(s);
  const [d, ...rest] = ts.declarationsOf(s);
  if (!d || rest.length > 0) return undefined;
  if (ts.isVariableDeclaration(d)) return ts.isIdentifier(d.name) && (d.parent.flags & ts.NodeFlags.Const) !== 0 ? d.initializer : undefined;
  if (ts.isPropertyAssignment(d)) return d.initializer;
  if (ts.isShorthandPropertyAssignment(d)) return d.name as ts.Identifier;
  if (ts.isExportAssignment(d)) return d.expression;
  return undefined;
}

/**
 * 対象のファイルから React Router のルート定義を読み取る（FR5.1）。
 * 配列・ルートのオブジェクト・パス・element は、その場に書いたもののほか、const の変数とオブジェクトのプロパティを
 * 通したもの（別のファイルから取り込んだものを含む）も読む。引数・let・関数の戻り値のように、値が 1 つに決まらないものは読まない。
 * 入れ子の <Routes> のパスは、それを描く側のルート（`/admin/*` のように末尾が * のもの）のパスとつなぐ。
 */
export function readRoutes(ctx: AnalysisContext): RouteTable {
  const resolver = new Resolver(ctx);
  const routes: RouteEntry[] = [];
  const excludedNodeKeys = new Set<string>();
  const fileOf = new Map(ctx.sourceFiles.map((f) => [f.sourceFile, f]));
  /** 読んだルート（節の鍵とパス）。同じ配列を 2 か所で使っても、1 度だけ数える。 */
  const seen = new Set<string>();

  /** 式の値を書いた式。変数・プロパティの参照を、その値までたどる。たどれないところで止め、そこの式を返す。 */
  const valueOf = (expression: ts.Expression): ts.Expression => {
    const visited = new Set<ts.Node>();
    let e = stripExpression(expression);
    while (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      if (visited.has(e)) break;
      visited.add(e);
      let next: ts.Expression | undefined;
      try {
        next = initializerOf(ctx.checker, e);
      } catch {
        // 型チェッカーの例外は、値が決まらないものとして扱う（推測でルートを作らない）。
      }
      // 除外したファイルと外部の依存の中は読まない。
      if (!next || !fileOf.has(next.getSourceFile())) break;
      e = stripExpression(next);
    }
    return e;
  };

  const addRoute = (routePath: string, { at, element, lazy }: WrittenRoute): void => {
    const { relativePath, measurement } = fileOf.get(at.getSourceFile())!;
    const { lines } = measurement.profile;
    const sf = at.getSourceFile();
    const key = `${routePath}\n${nodeKey(relativePath, at)}`;
    if (seen.has(key)) return;
    seen.add(key);
    let elementTag: string | undefined;
    if (element && (ts.isJsxElement(element) || ts.isJsxSelfClosingElement(element))) {
      const tag = jsxTagName(element);
      elementTag = expressionText(tag, tag.getSourceFile());
    }
    const { units, wrappers, nonUnitTags, excludedFile: excludedElement } = readElement(element);
    const loaded = lazy ? resolver.resolveRouteLazy(lazy) : {};
    if (loaded.unit) units.push(loaded.unit);
    const excludedFile = excludedElement ?? loaded.excludedFile;
    const entry: RouteEntry = { path: routePath, relativePath, line: lineOfPosition(lines, at.getStart(sf)), elementTag, elementUnits: units, elementWrappers: wrappers, elementNonUnitTags: nonUnitTags };
    if (excludedFile !== undefined) entry.elementExcludedFile = excludedFile;
    routes.push(entry);
  };

  const exclude = (node: ts.Node): void => {
    excludedNodeKeys.add(nodeKey(fileOf.get(node.getSourceFile())!.relativePath, node));
  };
  const excludeElement = (element: ts.Expression): ts.Expression => {
    const e = valueOf(element);
    exclude(e);
    // 中に変数で置いた JSX（`<ProtectedRoute>{page}</ProtectedRoute>` の page）も、element の一部として数える。
    walkElement(e, (node) => {
      if (isJsx(node)) exclude(node);
    });
    return e;
  };

  /** 節そのもの（子孫は含まない）が使う単位。 */
  const usedUnitsOf = (node: ts.Node): Unit[] => {
    const out: (Unit | undefined)[] = [];
    if (isComponentTag(node)) {
      const r = resolver.resolveCallee(node.tagName, "JSX");
      if (r.kind === "UNIT") out.push(r.unit);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const r = resolver.resolveCallee(node.expression, ts.isNewExpression(node) ? "NEW" : "CALL");
      if (r.kind === "UNIT") out.push(r.unit);
      for (const a of node.arguments ?? []) out.push(resolver.resolveReference(a));
    } else if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
      out.push(resolver.resolveReference(node.initializer.expression));
    }
    return out.filter((u) => u !== undefined);
  };

  /**
   * element の式が使う単位を集める。式全体をそのルートの画面を描くコードとみなし、呼び出しのグラフと同じ規則で読む
   * （JSX の要素・呼び出し・new・引数と属性の値にある単位の参照）。包む部品だけでなく、中の画面も起点になる。
   */
  const readElement = (element: ts.Expression | undefined): { units: Unit[]; wrappers: Unit[]; nonUnitTags: string[]; excludedFile: string | undefined } => {
    const units = new Set<Unit>();
    const wrappers = new Set<Unit>();
    const nonUnitTags = new Set<string>();
    let excludedFile: string | undefined;
    if (element) {
      walkElement(element, (node, inAttribute) => {
        const used = usedUnitsOf(node);
        for (const u of used) units.add(u);
        if (ts.isJsxOpeningElement(node)) for (const u of used) wrappers.add(u);
        // 属性に書いた部品（読み込み中の表示など）は画面そのものではないので、当たらなくても誤りや警告にしない。
        if (used.length > 0 || inAttribute || !isComponentTag(node)) return;
        excludedFile ??= resolver.excludedFileOf(node.tagName);
        if (resolver.isDeclaredInTarget(node.tagName)) nonUnitTags.add(expressionText(node.tagName, node.getSourceFile()));
      });
    }
    return { units: [...units], wrappers: [...wrappers], nonUnitTags: [...nonUnitTags], excludedFile };
  };

  /**
   * element の式とその子孫を、書いた順にたどる。`{page}` のように変数で置いた JSX は、その値の中もたどる。
   * 中に直に書いた <Routes> の画面は入れ子のルートのものなので、<Routes> の節で止める。
   */
  const walkElement = (element: ts.Expression, visit: (node: ts.Node, inAttribute: boolean) => void): void => {
    const visited = new Set<ts.Node>();
    const walk = (node: ts.Node, inAttribute: boolean): void => {
      if (visited.has(node)) return;
      visited.add(node);
      visit(node, inAttribute);
      if (isRoutesElement(node)) return;
      const inside = inAttribute || ts.isJsxAttributes(node);
      if (ts.isJsxExpression(node) && node.expression) {
        const value = valueOf(node.expression);
        if (isJsx(value)) return walk(value, inside);
      }
      node.forEachChild((child) => walk(child, inside));
    };
    walk(element, false);
  };

  // オブジェクトの配列の書き方。outer は読んでいる途中の配列（互いを含む配列で止まるため）。
  const readObjectRoutes = (out: WrittenRoute[], routesExpression: ts.Expression, parent: string, outer: readonly ts.Node[] = []): void => {
    const array = valueOf(routesExpression);
    if (!ts.isArrayLiteralExpression(array) || outer.includes(array)) return;
    const inside = [...outer, array];
    for (const item of array.elements) {
      if (ts.isSpreadElement(item)) {
        readObjectRoutes(out, item.expression, parent, inside);
        continue;
      }
      const obj = valueOf(item);
      if (!ts.isObjectLiteralExpression(obj)) continue;
      let routePath: string | undefined;
      let index = false;
      let element: ts.Expression | undefined;
      let children: ts.Expression | undefined;
      let lazy: ts.Expression | undefined;
      for (const prop of obj.properties) {
        // 省略記法（`{ path, children }`）は、名前の識別子をそのまま値の参照として読む。
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
        const name = propertyName(prop.name);
        const initializer = ts.isPropertyAssignment(prop) ? prop.initializer : (prop.name as ts.Identifier);
        const value = valueOf(initializer);
        if (name === "path" && ts.isStringLiteralLikeNode(value)) routePath = value.text;
        else if (name === "index" && value.kind === ts.SyntaxKind.TrueKeyword) index = true;
        else if (name === "element") element = excludeElement(initializer);
        else if (name === "children") children = value;
        else if (name === "lazy") lazy = value;
      }
      // index のルートは親のパスを受け継ぐ。根（親が ""）でも "/" になるよう正規化する（指摘 R-01）。
      const own = index ? normalizeRoutePath(parent) : routePath !== undefined ? joinRoutePath(parent, routePath) : undefined;
      out.push({ path: own, at: obj, element, lazy });
      if (children) readObjectRoutes(out, children, own ?? parent, inside);
    }
  };

  // JSX の書き方：<Routes> の中の <Route>。
  const attr = (e: ts.JsxElement | ts.JsxSelfClosingElement, name: string): ts.JsxAttribute | undefined => {
    const attrs = ts.isJsxElement(e) ? e.openingElement.attributes : e.attributes;
    for (const a of attrs.properties) {
      if (ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === name) return a;
    }
    return undefined;
  };
  /** <Routes>・<Route> の子に書いた要素。<>…</> の中と、`{DEV ? <Route/> : null}`・`{DEV && <Route/>}`・変数で置いたものを含む。 */
  const routeElementsIn = (node: ts.Node): (ts.JsxElement | ts.JsxSelfClosingElement)[] => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) return [node];
    if (ts.isJsxFragment(node)) return node.children.flatMap(routeElementsIn);
    if (ts.isJsxExpression(node)) return node.expression ? routeElementsIn(valueOf(node.expression)) : [];
    if (ts.isParenthesizedExpression(node)) return routeElementsIn(node.expression);
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(routeElementsIn);
    if (ts.isBinaryExpression(node)) return [node.left, node.right].flatMap(routeElementsIn);
    return [];
  };
  const readJsxRoutes = (out: WrittenRoute[], children: ts.NodeArray<ts.JsxChild>, parent: string): void => {
    for (const child of children.flatMap(routeElementsIn)) {
      if (tagText(jsxTagName(child)) !== "Route") continue;
      let routePath: string | undefined;
      const pathAttr = attr(child, "path");
      const init = pathAttr?.initializer;
      if (init && ts.isStringLiteral(init)) routePath = init.text;
      else if (init && ts.isJsxExpression(init) && init.expression) {
        const value = valueOf(init.expression);
        if (ts.isStringLiteralLikeNode(value)) routePath = value.text;
      }
      const indexAttr = attr(child, "index");
      const index =
        indexAttr !== undefined &&
        (indexAttr.initializer === undefined ||
          (ts.isJsxExpression(indexAttr.initializer) && indexAttr.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword));
      const elInit = attr(child, "element")?.initializer;
      const element = elInit && ts.isJsxExpression(elInit) && elInit.expression ? excludeElement(elInit.expression) : undefined;
      const lazyInit = attr(child, "lazy")?.initializer;
      const lazy = lazyInit && ts.isJsxExpression(lazyInit) && lazyInit.expression ? valueOf(lazyInit.expression) : undefined;
      // index のルートは親のパスを受け継ぐ。根（親が ""）でも "/" になるよう正規化する（指摘 R-01）。
      const own = index ? normalizeRoutePath(parent) : routePath !== undefined ? joinRoutePath(parent, routePath) : undefined;
      out.push({ path: own, at: child, element, lazy });
      if (ts.isJsxElement(child)) readJsxRoutes(out, child.children, own ?? parent);
    }
  };

  /** ルートのまとまり。鍵は、ルータを作る呼び出しか <Routes> の節。 */
  const groups = new Map<ts.Node, WrittenRoute[]>();
  const visit = (node: ts.Node): void => {
    const written: WrittenRoute[] = [];
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      const first = node.arguments[0];
      if (name && ROUTER_FACTORIES.has(name) && first) readObjectRoutes(written, first, "");
    } else if (isRoutesElement(node)) {
      readJsxRoutes(written, node.children, "");
    }
    if (written.length > 0) groups.set(node, written);
    node.forEachChild(visit);
  };
  for (const { sourceFile } of ctx.sourceFiles) sourceFile.forEachChild(visit);

  /** 単位ごとの、部品や関数を使う節と <Routes> の節。ルートの element の中は、そのルートのものなので含まない。 */
  const nodesByUnit = new Map<Unit, ts.Node[]>();
  const indexed = new Set<string>();
  const nodesOf = (unit: Unit): readonly ts.Node[] => {
    if (!indexed.has(unit.relativePath)) {
      indexed.add(unit.relativePath);
      const file = ctx.sourceFiles.find((f) => f.relativePath === unit.relativePath);
      const collect = (node: ts.Node): void => {
        if (excludedNodeKeys.has(nodeKey(unit.relativePath, node))) return;
        if (groups.has(node) || isComponentTag(node) || ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isJsxAttribute(node)) {
          const owner = ownerOf(file!.measurement.units, node.getStart(file!.sourceFile));
          const nodes = owner && nodesByUnit.get(owner);
          if (nodes) nodes.push(node);
          else if (owner) nodesByUnit.set(owner, [node]);
        }
        node.forEachChild(collect);
      };
      file?.sourceFile.forEachChild(collect);
    }
    return nodesByUnit.get(unit) ?? [];
  };

  /** ルートが描く部品をたどって見つかる <Routes>。 */
  const nestedRoutesOf = ({ element, lazy }: WrittenRoute): Set<ts.Node> => {
    const found = new Set<ts.Node>();
    const units = new Set<Unit>();
    const use = (node: ts.Node): void => {
      if (isRoutesElement(node)) found.add(node);
      for (const u of usedUnitsOf(node)) units.add(u);
    };
    if (element) walkElement(element, use);
    const loaded = lazy && resolver.resolveRouteLazy(lazy).unit;
    if (loaded) units.add(loaded);
    // 集合に足しながら回すので、部品が描く部品もたどる。
    for (const u of units) nodesOf(u).forEach(use);
    return found;
  };

  /** 末尾が * のルートから、その中で描く別のまとまりへ。まとまりが 1 つだけなら、つなぐ先はない。 */
  const nested = new Map<WrittenRoute, ts.Node[]>();
  const inner = new Set<ts.Node>();
  if (groups.size > 1) {
    for (const [group, written] of groups) {
      for (const r of written) {
        if (r.path === undefined || nestedBaseOf(r.path) === undefined) continue;
        const found = [...nestedRoutesOf(r)].filter((g) => g !== group && groups.has(g));
        nested.set(r, found);
        for (const g of found) inner.add(g);
      }
    }
  }
  const placed = new Set<ts.Node>();
  const place = (group: ts.Node, base: string, outer: readonly ts.Node[]): void => {
    placed.add(group);
    for (const r of groups.get(group)!) {
      if (r.path === undefined) continue;
      const full = joinRoutePath(base, r.path);
      addRoute(full, r);
      // 互いを描くまとまりでは、読んでいる途中のものに戻らない。
      for (const g of nested.get(r) ?? []) if (g !== group && !outer.includes(g)) place(g, nestedBaseOf(full)!, [...outer, group]);
    }
  };
  for (const group of groups.keys()) if (!inner.has(group)) place(group, "", []);
  // 互いを描くまとまりだけで輪になっていて、根が決まらないもの。落とさずに根から読む。
  for (const group of groups.keys()) if (!placed.has(group)) place(group, "", []);

  routes.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.relativePath, b.relativePath) || a.line - b.line);
  return { routes, excludedNodeKeys };
}

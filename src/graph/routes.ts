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
import { Resolver, expressionText, isIntrinsicTag } from "./callGraph.ts";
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
  /** element の式が使う単位（書いた順）。画面を包む部品（ProtectedRoute など）と中の画面の両方を含む。当たらなければ空。 */
  elementUnits: Unit[];
  /** element の要素のうち、対象のファイルに宣言があるのに単位に当たらない部品のタグの文（lazy で読む画面など）。 */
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

  const addRoute = (routePath: string, at: ts.Node, element: ts.Expression | undefined): void => {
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
    const { units, nonUnitTags, excludedFile } = readElement(element);
    const entry: RouteEntry = { path: routePath, relativePath, line: lineOfPosition(lines, at.getStart(sf)), elementTag, elementUnits: units, elementNonUnitTags: nonUnitTags };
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

  /**
   * element の式が使う単位を集める。式全体をそのルートの画面を描くコードとみなし、呼び出しのグラフと同じ規則で読む
   * （JSX の要素・呼び出し・new・引数と属性の値にある単位の参照）。包む部品だけでなく、中の画面も起点になる。
   */
  const readElement = (element: ts.Expression | undefined): { units: Unit[]; nonUnitTags: string[]; excludedFile: string | undefined } => {
    const units = new Set<Unit>();
    const nonUnitTags = new Set<string>();
    let excludedFile: string | undefined;
    const reference = (e: ts.Expression): void => {
      const unit = resolver.resolveReference(e);
      if (unit) units.add(unit);
    };
    if (element) {
      walkElement(element, (node, inAttribute) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const tag = node.tagName;
          if (isIntrinsicTag(tag)) return;
          const r = resolver.resolveCallee(tag, "JSX");
          if (r.kind === "UNIT") units.add(r.unit);
          else if (!inAttribute) {
            // 属性に書いた部品（読み込み中の表示など）は画面そのものではないので、当たらなくても誤りや警告にしない。
            excludedFile ??= resolver.excludedFileOf(tag);
            if (resolver.isDeclaredInTarget(tag)) nonUnitTags.add(expressionText(tag, tag.getSourceFile()));
          }
        } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const r = resolver.resolveCallee(node.expression, ts.isNewExpression(node) ? "NEW" : "CALL");
          if (r.kind === "UNIT") units.add(r.unit);
          node.arguments?.forEach(reference);
        } else if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          reference(node.initializer.expression);
        }
      });
    }
    return { units: [...units], nonUnitTags: [...nonUnitTags], excludedFile };
  };

  /** element の式とその子孫を、書いた順にたどる。`{page}` のように変数で置いた JSX は、その値の中もたどる。 */
  const walkElement = (element: ts.Expression, visit: (node: ts.Node, inAttribute: boolean) => void): void => {
    const visited = new Set<ts.Node>();
    const walk = (node: ts.Node, inAttribute: boolean): void => {
      if (visited.has(node)) return;
      visited.add(node);
      visit(node, inAttribute);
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
  const readObjectRoutes = (routesExpression: ts.Expression, parent: string, outer: readonly ts.Node[] = []): void => {
    const array = valueOf(routesExpression);
    if (!ts.isArrayLiteralExpression(array) || outer.includes(array)) return;
    const inside = [...outer, array];
    for (const item of array.elements) {
      if (ts.isSpreadElement(item)) {
        readObjectRoutes(item.expression, parent, inside);
        continue;
      }
      const obj = valueOf(item);
      if (!ts.isObjectLiteralExpression(obj)) continue;
      let routePath: string | undefined;
      let index = false;
      let element: ts.Expression | undefined;
      let children: ts.Expression | undefined;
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
      }
      // index のルートは親のパスを受け継ぐ。根（親が ""）でも "/" になるよう正規化する（指摘 R-01）。
      const own = index ? normalizeRoutePath(parent) : routePath !== undefined ? joinRoutePath(parent, routePath) : undefined;
      if (own !== undefined) addRoute(own, obj, element);
      if (children) readObjectRoutes(children, own ?? parent, inside);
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
  const readJsxRoutes = (children: ts.NodeArray<ts.JsxChild>, parent: string): void => {
    for (const child of children) {
      if (!ts.isJsxElement(child) && !ts.isJsxSelfClosingElement(child)) continue;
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
      // index のルートは親のパスを受け継ぐ。根（親が ""）でも "/" になるよう正規化する（指摘 R-01）。
      const own = index ? normalizeRoutePath(parent) : routePath !== undefined ? joinRoutePath(parent, routePath) : undefined;
      if (own !== undefined) addRoute(own, child, element);
      if (ts.isJsxElement(child)) readJsxRoutes(child.children, own ?? parent);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      const first = node.arguments[0];
      if (name && ROUTER_FACTORIES.has(name) && first) readObjectRoutes(first, "");
    } else if (ts.isJsxElement(node) && tagText(node.openingElement.tagName) === "Routes") {
      readJsxRoutes(node.children, "");
    }
    node.forEachChild(visit);
  };
  for (const { sourceFile } of ctx.sourceFiles) sourceFile.forEachChild(visit);

  routes.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.relativePath, b.relativePath) || a.line - b.line);
  return { routes, excludedNodeKeys };
}

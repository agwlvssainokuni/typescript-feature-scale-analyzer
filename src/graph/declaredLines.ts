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
import { attributeLines, nodeKey } from "../measure/units.ts";
import type { LineOwner } from "../measure/units.ts";
import { lineOfPosition, zeroCounts } from "../measure/lines.ts";
import type { LineCounts } from "../measure/lines.ts";
import { ownerOf } from "./callGraph.ts";
import type { AnalysisContext } from "./callGraph.ts";
import { stripExpression } from "./flowIndex.ts";
import { collectIdentifiers } from "./moduleReferences.ts";

/**
 * 単位が 1 つもないファイルの、行のまとまり。最上位の宣言（型・定数など）1 つか、文言の辞書の 1 件。
 * 呼び出しでは到達を決められないので、どの単位が使うかで行き先を決める。
 */
export interface DeclaredLines {
  relativePath: string;
  /** 宣言の名前。辞書の 1 件は `<変数>.<鍵>`。 */
  name: string;
  lines: LineCounts;
  /** 使う単位のシグネチャ。使うところがないか、機能の決まらないところも使っていれば空。 */
  usedBy: ReadonlySet<string>;
}

/** 起動の処理など、単位にも宣言にも属さない文。どの機能のものかを決められない。 */
const UNDECIDED = Symbol("undecided");
/** 使うところ：単位のシグネチャ、最上位の宣言の文、決められないところ。 */
type User = string | ts.Statement | typeof UNDECIDED;

/** 辞書の 1 件。鍵は、オブジェクトの最上位からの名前を「.」でつないだもの。 */
interface TextEntry {
  key: string;
  property: ts.PropertyAssignment;
}

/** i18next の、数で使い分ける文言の鍵の末尾（`count_one`・`count_other`）。使うところは末尾のない鍵を書く。 */
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((e) => (ts.isBindingElement(e) && e.name ? bindingNames(e.name) : []));
}

/** 最上位の文が宣言する名前。宣言でない文（起動の処理など）と、名前で参照しない宣言（declare global など）は undefined。 */
function declaredNames(st: ts.Statement): string[] | undefined {
  if (ts.isVariableStatement(st)) return st.declarationList.declarations.flatMap((d) => bindingNames(d.name));
  if (ts.isExportAssignment(st)) return ["default"];
  if (ts.isModuleDeclaration(st)) return ts.isIdentifier(st.name) && st.name.text !== "global" ? [st.name.text] : undefined;
  if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) {
    const isDefault = (st.getModifiers() ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    return [...(st.name ? [st.name.text] : []), ...(isDefault ? ["default"] : [])];
  }
  return undefined;
}

function topStatementOf(node: ts.Node): ts.Statement | undefined {
  let n = node;
  while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
  return n.parent ? (n as ts.Statement) : undefined;
}

/** 最上位の名前の宣言なら、その文。関数の中の変数や、型のメンバーなど、内側の宣言は undefined。 */
function topDeclarationOf(decl: ts.Node): ts.Statement | undefined {
  let n = decl;
  while (ts.isBindingElement(n) || ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) n = n.parent;
  if (ts.isVariableDeclaration(n)) n = n.parent.parent;
  return n.parent && ts.isSourceFile(n.parent) ? (n as ts.Statement) : undefined;
}

function isText(expression: ts.Expression): boolean {
  const e = stripExpression(expression);
  if (ts.isBinaryExpression(e)) return e.operatorToken.kind === ts.SyntaxKind.PlusToken && isText(e.left) && isText(e.right);
  return ts.isStringLiteralLikeNode(e) || ts.isTemplateExpression(e);
}

/** オブジェクトに書いた文言。入れ子のオブジェクトの中も含む。 */
function textEntriesOf(object: ts.ObjectLiteralExpression, prefix = ""): TextEntry[] {
  return object.properties.flatMap((p) => {
    if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return [];
    const key = prefix + p.name.text;
    const value = stripExpression(p.initializer);
    if (ts.isObjectLiteralExpression(value)) return textEntriesOf(value, `${key}.`);
    return isText(value) ? [{ key, property: p }] : [];
  });
}

/** 名前の参照。どの宣言を、どこが使うかを、要る宣言の分だけ調べる。 */
class DeclarationUsers {
  private readonly ctx: AnalysisContext;
  private readonly names: ReturnType<typeof collectIdentifiers>;
  private readonly users = new Map<ts.Statement, Set<User>>();
  private readonly resolvedNames = new Set<string>();
  private readonly known = new Set<ts.Statement>();
  private readonly fileOf: Map<ts.SourceFile, AnalysisContext["sourceFiles"][number]>;

  constructor(ctx: AnalysisContext) {
    this.ctx = ctx;
    this.names = collectIdentifiers(ctx, { types: true });
    this.fileOf = new Map(ctx.sourceFiles.map((f) => [f.sourceFile, f]));
  }

  /** 節を書いたところ。 */
  userAt(node: ts.Node): User {
    const unit = ownerOf(this.fileOf.get(node.getSourceFile())!.measurement.units, node.getStart());
    if (unit) return unit.signature;
    const st = topStatementOf(node);
    return st && declaredNames(st) ? st : UNDECIDED;
  }

  /** 使うところから、宣言を通した先まで含めて、使う単位を集める。決められないところが 1 つでもあれば空。 */
  unitsAmong(direct: Iterable<User>): Set<string> {
    const units = new Set<string>();
    const reached = new Set<User>(direct);
    this.prepare([...reached].filter(isStatement));
    // 集合に足しながら回すので、宣言を使う宣言もたどる。
    for (const user of reached) {
      if (user === UNDECIDED) return new Set();
      if (typeof user === "string") units.add(user);
      else for (const next of this.users.get(user) ?? []) reached.add(next);
    }
    return units;
  }

  /** 宣言を使うところ。 */
  usersOf(st: ts.Statement): ReadonlySet<User> {
    this.prepare([st]);
    return this.users.get(st) ?? new Set();
  }

  /** 宣言を使うところと、それが宣言ならそれを使うところまでを調べておく。名前の合う識別子だけを、まとめて問い合わせる。 */
  prepare(statements: readonly ts.Statement[]): void {
    let pending = statements.filter((st) => !this.known.has(st));
    while (pending.length > 0) {
      const names = new Set<string>(this.names.namespaces);
      for (const st of pending) {
        this.known.add(st);
        for (const n of declaredNames(st) ?? []) names.add(n);
        // クラスのメンバーの単位は、そのクラスの宣言も使う。
        if (ts.isClassDeclaration(st)) {
          for (const u of this.fileOf.get(st.getSourceFile())!.measurement.units) if (st.getStart() <= u.startPos && u.endPos <= st.end) this.addUser(st, u.signature);
        }
      }
      for (const n of names) for (const to of this.names.renamed.get(n) ?? []) names.add(to);
      const fresh = [...names].filter((n) => !this.resolvedNames.has(n));
      for (const n of fresh) this.resolvedNames.add(n);
      this.resolve(fresh.flatMap((n) => (this.names.identifiers.get(n) ?? []).map((r) => r.node)));
      pending = [...new Set(pending.flatMap((st) => [...(this.users.get(st) ?? [])]))].filter(isStatement).filter((st) => !this.known.has(st));
    }
  }

  private addUser(target: ts.Statement, user: User): void {
    if (user === target) return;
    const set = this.users.get(target);
    if (set) set.add(user);
    else this.users.set(target, new Set([user]));
  }

  /** 識別子の指す記号（取り込みは、もとの記号）。型チェッカーの例外は、指すものが決まらないとみなす。 */
  private symbolsOf(ids: readonly ts.Identifier[]): (ts.Symbol | undefined)[] {
    const { checker } = this.ctx;
    const attempt = <T>(f: () => T): T | undefined => {
      try {
        return f();
      } catch {
        return undefined;
      }
    };
    // 1 件ずつの問い合わせは遅いので、まとめて聞く。まとめて聞けなければ 1 件ずつにする。
    const symbols = (ids.length > 0 ? attempt(() => checker.getSymbolAtLocation(ids)) : []) ?? ids.map((id) => attempt(() => checker.getSymbolAtLocation(id)));
    return ids.map((id, i) => {
      // 省略記法（`{ ja }`）の識別子は、プロパティではなく値の記号を見る。
      const s = ts.isShorthandPropertyAssignment(id.parent) ? attempt(() => checker.getShorthandAssignmentValueSymbol(id.parent)) : symbols[i];
      return s && (s.flags & ts.SymbolFlags.Alias) !== 0 ? attempt(() => checker.getAliasedSymbol(s)) : s;
    });
  }

  private resolve(ids: readonly ts.Identifier[]): void {
    // 宣言の名前そのものは、使うところではない。
    const used = ids.filter((id) => (id.parent as ts.Node & { name?: ts.Node }).name !== id || ts.isPropertyAccessExpression(id.parent) || ts.isShorthandPropertyAssignment(id.parent));
    const symbols = this.symbolsOf(used);
    for (const [i, id] of used.entries()) {
      for (const d of ts.declarationsOf(symbols[i])) {
        if (!this.fileOf.has(d.getSourceFile())) continue;
        if (ts.isSourceFile(d)) {
          // `types.Order` の types は、右の名前だけを使う。モジュールをそのまま渡していれば、すべての宣言を使う。
          const p = id.parent;
          if ((ts.isPropertyAccessExpression(p) && p.expression === id) || (ts.isQualifiedName(p) && p.left === id)) continue;
          for (const st of d.statements) if (declaredNames(st)) this.addUser(st, this.userAt(id));
          continue;
        }
        const st = topDeclarationOf(d);
        if (st) this.addUser(st, this.userAt(id));
      }
    }
  }
}

function isStatement(user: User): user is ts.Statement {
  return typeof user === "object";
}

/** 鍵になりうる文字列（「.」を含むもの）と、それを書いたところ。 */
interface KeyTexts {
  exact: Map<string, User[]>;
  /** 式を埋め込んだテンプレートの、先頭の決まっている部分（`` `status.${s}` `` の `status.`）。 */
  prefixes: Map<string, User[]>;
}

function collectKeyTexts(ctx: AnalysisContext, users: DeclarationUsers, entries: ReadonlySet<ts.Node>): KeyTexts {
  const exact = new Map<string, User[]>();
  const prefixes = new Map<string, User[]>();
  const push = (map: Map<string, User[]>, text: string, at: ts.Node): void => {
    if (!text.includes(".")) return;
    const list = map.get(text);
    if (list) list.push(users.userAt(at));
    else map.set(text, [users.userAt(at)]);
  };
  const visit = (n: ts.Node): void => {
    // 文言そのものと、取り込みの文は、鍵を使うところではない。
    if (entries.has(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isStringLiteralLikeNode(n)) {
      if (!(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) push(exact, n.text, n);
    } else if (ts.isTemplateExpression(n)) push(prefixes, n.head.text, n);
    n.forEachChild(visit);
  };
  for (const { sourceFile } of ctx.sourceFiles) sourceFile.forEachChild(visit);
  return { exact, prefixes };
}

/**
 * 単位が 1 つもないファイルの行を、最上位の宣言と文言の辞書の 1 件ごとに分け、それぞれを使う単位を求める。
 * - 宣言（型・定数など）：その名前を書いた単位。別の宣言が使っていれば、その宣言を使う単位。
 * - 文言の辞書：鍵の文字列を書いた単位。1 件でも鍵で使っていれば辞書とみなし、鍵の見つからない件は変数の使い方で決める。
 * 起動の処理のように、どの機能のものか決められないところも使っていれば、使う単位を決めない（推測で割り振らない）。
 * 結果は、ファイルの順、書いた順。宣言に入らない行（取り込みなど）は含まない。
 */
export function collectDeclaredLines(ctx: AnalysisContext): DeclaredLines[] {
  const files = ctx.sourceFiles.filter((f) => f.measurement.units.length === 0);
  if (files.length === 0) return [];
  const users = new DeclarationUsers(ctx);
  const statements = files.map((file) => ({ file, declared: file.sourceFile.statements.filter((st) => declaredNames(st) !== undefined) }));
  users.prepare(statements.flatMap((s) => s.declared));

  const texts = new Map<ts.Statement, { variable: string; entries: TextEntry[] }[]>();
  for (const st of statements.flatMap((s) => s.declared)) {
    if (!ts.isVariableStatement(st)) continue;
    const dictionaries = st.declarationList.declarations.flatMap((d) => {
      const value = d.initializer && stripExpression(d.initializer);
      if (!value || !ts.isIdentifier(d.name) || !ts.isObjectLiteralExpression(value)) return [];
      return [{ variable: d.name.text, entries: textEntriesOf(value) }];
    });
    if (dictionaries.some((d) => d.entries.length > 0)) texts.set(st, dictionaries);
  }
  const keys = collectKeyTexts(ctx, users, new Set([...texts.values()].flat().flatMap((d) => d.entries.map((e) => e.property))));
  const usersOfKey = (key: string): User[] => [
    ...(keys.exact.get(key) ?? []),
    ...(PLURAL_SUFFIX.test(key) ? (keys.exact.get(key.replace(PLURAL_SUFFIX, "")) ?? []) : []),
    ...[...keys.prefixes].flatMap(([prefix, at]) => (key.startsWith(prefix) ? at : [])),
  ];

  const out: DeclaredLines[] = [];
  for (const { file, declared } of statements) {
    const { profile } = file.measurement;
    const parts: { owner: LineOwner; name: string; usedBy: ReadonlySet<string> }[] = [];
    const add = (node: ts.Node, name: string, usedBy: ReadonlySet<string>): void => {
      const startPos = node.getStart(file.sourceFile);
      const owner: LineOwner = {
        signature: nodeKey(file.relativePath, node),
        startPos,
        startLine: lineOfPosition(profile.lines, startPos),
        endLine: lineOfPosition(profile.lines, Math.max(startPos, node.end - 1)),
        inUnit: zeroCounts(),
      };
      parts.push({ owner, name, usedBy });
    };
    for (const st of declared) {
      const byName = users.unitsAmong(users.usersOf(st));
      const entries = (texts.get(st) ?? []).flatMap((d) => d.entries.map((e) => ({ property: e.property, name: `${d.variable}.${e.key}`, users: usersOfKey(e.key) })));
      if (entries.some((e) => e.users.length > 0)) for (const e of entries) add(e.property, e.name, e.users.length > 0 ? users.unitsAmong(e.users) : byName);
      else add(st, declaredNames(st)!.join("、"), byName);
    }
    attributeLines(profile, parts.map((p) => p.owner));
    for (const { owner, name, usedBy } of parts) out.push({ relativePath: file.relativePath, name, lines: owner.inUnit, usedBy });
  }
  return out;
}

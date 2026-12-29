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
import type { AnalysisContext } from "./callGraph.ts";

/** モジュールの直下で値を持つ宣言。名前のある変数か、既定のエクスポート。 */
export type ModuleValue = ts.VariableDeclaration | ts.ExportAssignment;

/** モジュールの直下の値を参照する、式の中の識別子。 */
export interface ModuleReference {
  node: ts.Identifier;
  relativePath: string;
}

/** 節を含む、モジュールの直下の値の宣言。文として直に書いた呼び出しなど、値として残らないものは undefined。 */
export function moduleValueOf(node: ts.Node): ModuleValue | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isExportAssignment(n)) return n;
    if (ts.isVariableDeclaration(n) && ts.isVariableStatement(n.parent.parent) && ts.isSourceFile(n.parent.parent.parent)) {
      return ts.isIdentifier(n.name) ? n : undefined;
    }
  }
  return undefined;
}

/**
 * モジュールの直下の値（設定のオブジェクトなど）を、どこで使っているかの索引。
 * 型チェッカーに問い合わせるのは、名前（取り込みで変えた名前を含む）の合う識別子だけにする。
 */
export class ModuleReferences {
  private readonly ctx: AnalysisContext;
  private identifiers: Map<string, ModuleReference[]> | undefined;
  /** もとの名前 → 取り込み・エクスポートで変えた名前（既定のエクスポートは default）。 */
  private readonly renamed = new Map<string, string[]>();
  private readonly cache = new Map<ts.Node, ModuleReference[]>();

  constructor(ctx: AnalysisContext) {
    this.ctx = ctx;
  }

  /** 値の参照。取り込みとエクスポートの文、型の中の参照は数えない。 */
  referencesOf(value: ModuleValue): ModuleReference[] {
    const cached = this.cache.get(value);
    if (cached) return cached;
    const identifiers = (this.identifiers ??= this.collect());
    // 集合に足しながら回すので、付け替えた名前をさらに付け替えたものもたどる。
    const names = new Set([ts.isExportAssignment(value) ? "default" : (value.name as ts.Identifier).text]);
    for (const n of names) for (const to of this.renamed.get(n) ?? []) names.add(to);
    const out: ModuleReference[] = [];
    for (const name of names) for (const r of identifiers.get(name) ?? []) if (this.pointsTo(r.node, value)) out.push(r);
    this.cache.set(value, out);
    return out;
  }

  private pointsTo(id: ts.Identifier, value: ModuleValue): boolean {
    if (id.parent === value && !ts.isExportAssignment(value) && id === value.name) return false;
    const checker = this.ctx.checker;
    try {
      let s = ts.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
      if (s && (s.flags & ts.SymbolFlags.Alias) !== 0) s = checker.getAliasedSymbol(s);
      return ts.declarationsOf(s).includes(value);
    } catch {
      return false;
    }
  }

  /** すべてのファイルの、式の中の識別子を名前ごとに集める。あわせて、取り込みとエクスポートでの名前の付け替えを覚える。 */
  private collect(): Map<string, ModuleReference[]> {
    const out = new Map<string, ModuleReference[]>();
    const push = <T>(map: Map<string, T[]>, key: string, v: T): void => {
      const list = map.get(key);
      if (list) list.push(v);
      else map.set(key, [v]);
    };
    const renames = (n: ts.Node): void => {
      if (ts.isImportClause(n) && n.name) push(this.renamed, "default", n.name.text);
      if ((ts.isImportSpecifier(n) || ts.isExportSpecifier(n)) && n.propertyName) push(this.renamed, n.propertyName.text, n.name.text);
      n.forEachChild(renames);
    };
    for (const { relativePath, sourceFile } of this.ctx.sourceFiles) {
      const visit = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) renames(n);
        else if (ts.isExportAssignment(n) && ts.isIdentifier(n.expression)) push(this.renamed, n.expression.text, "default");
        else if (ts.isIdentifier(n)) push(out, n.text, { node: n, relativePath });
        else if (!ts.isTypeNode(n) && !ts.isInterfaceDeclaration(n) && !ts.isTypeAliasDeclaration(n)) n.forEachChild(visit);
      };
      sourceFile.forEachChild(visit);
    }
    return out;
  }
}

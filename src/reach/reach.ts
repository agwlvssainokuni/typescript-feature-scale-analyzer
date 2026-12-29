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
import { InputError } from "../core/errors.ts";
import type { InputIssue } from "../core/errors.ts";
import { EXCLUDE_PATTERNS_LABEL } from "../scan/exclude.ts";
import { compareStrings } from "../scan/project.ts";
import type { FeatureSpec, RouteSpec } from "../input/entrypoints.ts";
import type { CallSite, Passing } from "../graph/callGraph.ts";
import { normalizeRoutePath } from "../graph/routes.ts";
import type { RouteEntry } from "../graph/routes.ts";

export type ReachKind = "ENTRY_POINT" | "DIRECT";

export interface ReachRecord {
  featureId: string;
  signature: string;
  reachKind: ReachKind;
  distance: number;
}

export type EntryPointWarningReason = "NO_ROUTE" | "ELEMENT_NOT_UNIT" | "ELEMENT_PART_NOT_UNIT" | "UNIT_NOT_FOUND";

/** 起点が見つからなかった機能とパス（FR5.3）。誤りにせず解析を続ける。 */
export interface EntryPointWarning {
  featureId: string;
  /** ルートのパス。reason が UNIT_NOT_FOUND のときは units に書いたシグネチャ。 */
  path: string;
  reason: EntryPointWarningReason;
  /** reason が ELEMENT_PART_NOT_UNIT のときの、単位に当たらない部品のタグの文。 */
  tag?: string;
}

/** 警告の理由の説明（標準エラーと report.md で同じ文を使う）。 */
export function describeWarning(warning: EntryPointWarning): string {
  switch (warning.reason) {
    case "NO_ROUTE":
      return "パスに一致するルートがありません";
    case "ELEMENT_NOT_UNIT":
      return "ルートの element が単位に当たりません";
    case "ELEMENT_PART_NOT_UNIT":
      return `ルートの element の中の部品 ${warning.tag ?? ""} が単位に当たりません`;
    case "UNIT_NOT_FOUND":
      return "シグネチャに一致する単位がありません";
  }
}

const FIX_EXCLUDED_ENTRY =
  `${EXCLUDE_PATTERNS_LABEL}を見直して起点のファイルを外さないようにするか、エントリポイント定義からその起点を外してください。`;

/**
 * 起点（units のシグネチャのファイル、ルートの element の宣言のファイル）が除外したファイルにあれば、
 * すべて集めて入力の誤り（終了コード 1）を投げる（BR2.5）。routes を空で渡せば units だけを確かめる。
 */
export function checkExcludedEntryPoints(
  features: readonly FeatureSpec[],
  routes: readonly RouteEntry[],
  excludedFiles: ReadonlySet<string>,
): void {
  const issues = excludedEntryPointIssues(features, routes, excludedFiles);
  if (issues.length > 0) throw new InputError(issues);
}

/** 起点が除外したファイルにある機能を、機能・定義の順に集める（BR2.5）。 */
function excludedEntryPointIssues(
  features: readonly FeatureSpec[],
  routes: readonly RouteEntry[],
  excludedFiles: ReadonlySet<string>,
): InputIssue[] {
  if (excludedFiles.size === 0) return [];
  const issues: InputIssue[] = [];
  for (const feature of features) {
    for (const r of feature.routes) {
      const p = normalizeRoutePath(r.path);
      for (const m of routes) {
        if (m.path !== p || m.elementExcludedFile === undefined) continue;
        issues.push({
          reason: `機能 ${feature.featureId} の起点のパス ${r.path} のルートの element が、除外したファイル ${m.elementExcludedFile} にあります`,
          line: r.line,
          item: `${feature.featureId}.routes`,
          fix: FIX_EXCLUDED_ENTRY,
        });
      }
    }
    for (const u of feature.units ?? []) {
      const file = u.signature.split("#")[0]!;
      if (!excludedFiles.has(file)) continue;
      issues.push({
        reason: `機能 ${feature.featureId} の起点のシグネチャ ${u.signature} が、除外したファイル ${file} にあります`,
        line: u.line,
        item: `${feature.featureId}.units`,
        fix: FIX_EXCLUDED_ENTRY,
      });
    }
  }
  return issues;
}

/** 読み取ったルートが、機能にもれなく割り当ててあるか。 */
export interface RouteCoverage {
  /** 読み取ったルートの数。0 なら、割り当て忘れを確かめられない。 */
  routeCount: number;
  /** どの機能にも割り当てていないルート（パス・相対パス・行の順）。 */
  unassigned: RouteEntry[];
  /** 定義の ignoredRoutes（書いた順）と、一致するルートがあるか。 */
  ignored: { path: string; matched: boolean }[];
}

/**
 * どの機能にも割り当てていないルートを探す。割り当て忘れた画面だけが使うコードは、黙って未到達に入るため。
 * 機能の routes にパスがあるか、画面の単位が機能の units にあれば割り当て済みとする（包む部品だけでは割り当てとしない）。
 * 転送だけのルートのように自前の部品を描かないものと、画面を除外したものは、計測に関わらないので数えない。
 */
export function checkRouteCoverage(features: readonly FeatureSpec[], routes: readonly RouteEntry[], ignoredRoutes: readonly RouteSpec[]): RouteCoverage {
  const paths = new Set(routes.map((r) => r.path));
  const handled = new Set([...features.flatMap((f) => f.routes), ...ignoredRoutes].map((r) => normalizeRoutePath(r.path)));
  const units = new Set(features.flatMap((f) => f.units ?? []).map((u) => u.signature));
  const unassigned = routes.filter((r) => {
    if (handled.has(r.path) || r.elementExcludedFile !== undefined) return false;
    if (r.elementUnits.length === 0) return r.elementNonUnitTags.length > 0;
    const screens = r.elementUnits.filter((u) => !r.elementWrappers.includes(u));
    return !(screens.length > 0 ? screens : r.elementUnits).some((u) => units.has(u.signature));
  });
  return { routeCount: routes.length, unassigned, ignored: ignoredRoutes.map((r) => ({ path: r.path, matched: paths.has(normalizeRoutePath(r.path)) })) };
}

/** ルートの element が描く部品の名前（表示用）。 */
export function routeComponentNames(route: RouteEntry): string {
  return [...route.elementUnits.map((u) => u.name), ...route.elementNonUnitTags].join("、");
}

export interface ReachResult {
  /** featureId・シグネチャの順。 */
  reaches: ReachRecord[];
  warnings: EntryPointWarning[];
  /** シグネチャから、到達した機能の集合へ。 */
  featuresByUnit: Map<string, Set<string>>;
  /** 機能ごとの到達した単位の数。 */
  reachedCountByFeature: Map<string, number>;
}

/**
 * 機能ごとに起点を決め、呼び出し箇所を幅優先でたどる（FR5.2〜FR5.5）。
 * 距離が同じものはシグネチャの辞書順に処理し、1 つの単位は 1 回だけ到達として数える。
 * 流れてきた関数の値への辺（passedBy のある辺）は、その値を渡した単位に到達した機能だけがたどる。共通部品が
 * 渡された関数を呼ぶとき、その部品を使うほかの画面へ到達が広がらないようにするため。ただし、機能の外で渡された
 * とき（画面の枠がコンテキストで配る関数、起動のときに登録する関数など。渡した単位にも、直接受け取った単位にも、
 * どの機能も到達しない）は、機能の側から渡した側をたどれないので、条件なしでたどる。
 * 機能の units は、unitSignatures（計測したすべての単位のシグネチャ）に完全に一致するものだけを起点にし、
 * 一致しないものは UNIT_NOT_FOUND の警告にして続ける。
 * 起点（units のシグネチャのファイル、ルートの element の宣言のファイル）が excludedFiles（除外したファイル）に
 * あれば、すべて集めて入力の誤り（終了コード 1）にする（BR2.5）。
 */
export function computeReach(
  features: readonly FeatureSpec[],
  routes: readonly RouteEntry[],
  callSites: readonly CallSite[],
  unitSignatures: ReadonlySet<string> = new Set(),
  excludedFiles: ReadonlySet<string> = new Set(),
): ReachResult {
  // CLI は ① の出力の前に確かめるが、部品として呼ばれたときのためにここでも確かめる。
  checkExcludedEntryPoints(features, routes, excludedFiles);

  const edges = groupEdges(callSites);

  const reaches: ReachRecord[] = [];
  const warnings: EntryPointWarning[] = [];
  const featuresByUnit = new Map<string, Set<string>>();
  const reachedCountByFeature = new Map<string, number>();
  const entriesByFeature = new Map<FeatureSpec, Set<string>>();
  const sortedFeatures = [...features].sort((a, b) => compareStrings(a.featureId, b.featureId));

  for (const feature of sortedFeatures) {
    const entries = new Set<string>();
    for (const r of feature.routes) {
      const p = normalizeRoutePath(r.path);
      const matched = routes.filter((x) => x.path === p);
      if (matched.length === 0) {
        warnings.push({ featureId: feature.featureId, path: r.path, reason: "NO_ROUTE" });
        continue;
      }
      const units = matched.flatMap((m) => m.elementUnits);
      for (const u of units) entries.add(u.signature);
      if (units.length === 0) {
        warnings.push({ featureId: feature.featureId, path: r.path, reason: "ELEMENT_NOT_UNIT" });
        continue;
      }
      // 包む部品だけが当たって中の画面が落ちたことに気づけるように、当たらない部品を知らせる。
      for (const tag of new Set(matched.flatMap((m) => m.elementNonUnitTags))) {
        warnings.push({ featureId: feature.featureId, path: r.path, reason: "ELEMENT_PART_NOT_UNIT", tag });
      }
    }
    for (const u of feature.units ?? []) {
      if (unitSignatures.has(u.signature)) entries.add(u.signature);
      else warnings.push({ featureId: feature.featureId, path: u.signature, reason: "UNIT_NOT_FOUND" });
    }
    entriesByFeature.set(feature, entries);
  }

  // まず、渡した側に到達したときだけ辺をたどり、どの機能からも届かない単位を知る。その単位どうしで渡した辺は、次に条件なしでたどる。
  // 受け取った単位に機能が到達していれば、それは機能の側からの呼び出しなので、届かない単位が渡した関数は来ない。
  const reachable = new Set<string>();
  // 単位でない関数は途中の節としてだけ通り、到達した単位には数えない。
  const inline = new Set(callSites.filter((c) => c.inline).map((c) => c.calleeSignature));
  for (const entries of entriesByFeature.values()) for (const sig of walk(entries, edges, () => false).keys()) reachable.add(sig);

  for (const feature of sortedFeatures) {
    const distances = walk(entriesByFeature.get(feature)!, edges, (p) => !reachable.has(p.by) && (p.to === undefined || !reachable.has(p.to)));
    const records = [...distances]
      .filter(([signature]) => !inline.has(signature))
      .map(([signature, distance]): ReachRecord => ({ featureId: feature.featureId, signature, reachKind: distance === 0 ? "ENTRY_POINT" : "DIRECT", distance }))
      .sort((a, b) => compareStrings(a.signature, b.signature));
    reaches.push(...records);
    reachedCountByFeature.set(feature.featureId, records.length);
    for (const r of records) {
      let s = featuresByUnit.get(r.signature);
      if (!s) featuresByUnit.set(r.signature, (s = new Set()));
      s.add(feature.featureId);
    }
  }
  return { reaches, warnings, featuresByUnit, reachedCountByFeature };
}

/** 1 つの単位から出る辺。passedBy が undefined なら条件のない辺。 */
interface Edge {
  callee: string;
  passedBy: readonly Passing[] | undefined;
}

/** 呼び出し元ごとに辺をまとめる。同じ呼び出し先への条件のない辺は 1 つにする。 */
function groupEdges(callSites: readonly CallSite[]): Map<string, Edge[]> {
  const byCaller = new Map<string, Map<string, Edge>>();
  for (const c of callSites) {
    let edges = byCaller.get(c.callerSignature);
    if (!edges) byCaller.set(c.callerSignature, (edges = new Map()));
    edges.set(JSON.stringify([c.calleeSignature, c.passedBy]), { callee: c.calleeSignature, passedBy: c.passedBy });
  }
  return new Map([...byCaller].map(([caller, edges]) => [caller, [...edges.values()]]));
}

/**
 * 起点から幅優先でたどり、到達した単位と距離を返す。条件のある辺は、渡した単位のどれかに到達するか、
 * 渡され方が passedOutside に当たれば使える。まだ使えない辺は残しておき、渡した単位に到達した段で使う。
 */
function walk(entries: ReadonlySet<string>, edges: ReadonlyMap<string, readonly Edge[]>, passedOutside: (p: Passing) => boolean): Map<string, number> {
  const visited = new Map<string, number>();
  for (const sig of entries) visited.set(sig, 0);
  let frontier = [...entries];
  let waiting: Edge[] = [];
  for (let distance = 1; frontier.length > 0; distance++) {
    // 同じ段で到達した単位どうしは順によらず扱うので、この段の辺をすべて集めてから、使えるかどうかを決める。
    const candidates = [...waiting, ...frontier.flatMap((sig) => edges.get(sig) ?? [])];
    const usable = (e: Edge): boolean => e.passedBy === undefined || e.passedBy.some((p) => visited.has(p.by) || passedOutside(p));
    const ready = candidates.filter(usable);
    waiting = candidates.filter((e) => !visited.has(e.callee) && !usable(e));
    frontier = [];
    for (const { callee } of ready) {
      if (visited.has(callee)) continue;
      visited.set(callee, distance);
      frontier.push(callee);
    }
  }
  return visited;
}

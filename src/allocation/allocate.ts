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
import { Fraction, addTriple, isZeroTriple, zeroTriple } from "../core/fraction.ts";
import type { FractionTriple } from "../core/fraction.ts";
import { roundHalfUpHundredths } from "../core/display.ts";
import { InternalError } from "../core/errors.ts";
import { compareStrings } from "../scan/project.ts";
import type { DeclaredLines } from "../graph/declaredLines.ts";
import type { LineCounts } from "../measure/lines.ts";
import type { ParseStatus } from "../measure/units.ts";

/**
 * 機能に入らない行の枠。NO_UNIT は、単位が 1 つもないファイル（文言・型・定数だけのファイルなど）の行。
 * 呼び出しをたどって到達を決められないので、どの機能も到達しなかった単位の行（UNREACHED）とは分ける。
 */
export type Bucket = "UNREACHED" | "NO_UNIT" | "UNATTRIBUTED" | "UNPARSED";
export const BUCKETS: readonly Bucket[] = ["UNREACHED", "NO_UNIT", "UNATTRIBUTED", "UNPARSED"];
export const ALLOCATION_MODE = "EQUAL_REACH";

/** 按分の入力。計測と到達の結果を値として受け取り、構文木などは使わない。 */
export interface AllocationInput {
  featureIds: readonly string[];
  files: readonly {
    relativePath: string;
    parseStatus: ParseStatus;
    totals: LineCounts;
    outside: LineCounts;
    unattributed: LineCounts;
  }[];
  units: readonly { signature: string; relativePath: string; inUnit: LineCounts }[];
  /** 単位が 1 つもないファイルの宣言・文言ごとの行と、それを使う単位のシグネチャ。 */
  declaredLines?: readonly DeclaredLines[];
  /** シグネチャから、到達した機能の集合へ。 */
  featuresByUnit: ReadonlyMap<string, ReadonlySet<string>>;
  reachedCountByFeature: ReadonlyMap<string, number>;
}

export interface FeatureTotals {
  featureId: string;
  total: FractionTriple;
  direct: FractionTriple;
  allocated: FractionTriple;
  /** 暗黙の紐づけ。単位が 1 つもないファイルの行のうち、使う単位から機能を決めた分（呼び出しで到達したものではない）。 */
  implicit: FractionTriple;
  reachedUnitCount: number;
}

/** 未到達の行があるファイル。 */
export interface UnreachedFile {
  relativePath: string;
  /** このファイルから未到達の枠に入った行。 */
  unreached: FractionTriple;
  /** ファイル全体の code の行数。 */
  fileCode: number;
  /** どの機能も到達しない単位の名前（辞書順）。 */
  unreachedUnits: string[];
  /** ファイルの単位の数。 */
  unitCount: number;
}

export interface AllocationResult {
  /** featureId の辞書順。 */
  features: FeatureTotals[];
  buckets: Record<Bucket, FractionTriple>;
  /** 未到達の code の多い順（同じなら comment・blank の多い順、相対パスの順）。unreached の合計は未到達の枠と一致する。 */
  unreachedFiles: UnreachedFile[];
  grandTotals: LineCounts;
}

const LINE_KEYS = ["code", "comment", "blank"] as const;
type LineKey = (typeof LINE_KEYS)[number];
const LINE_CLASS: Record<LineKey, "CODE" | "COMMENT" | "BLANK"> = { code: "CODE", comment: "COMMENT", blank: "BLANK" };

function tripleOf(c: LineCounts): FractionTriple {
  return { code: Fraction.of(c.code), comment: Fraction.of(c.comment), blank: Fraction.of(c.blank) };
}

function scale(t: FractionTriple, f: Fraction): FractionTriple {
  return { code: t.code.mul(f), comment: t.comment.mul(f), blank: t.blank.mul(f) };
}

function single(key: LineKey, v: Fraction): FractionTriple {
  const t = zeroTriple();
  t[key] = v;
  return t;
}

/**
 * EQUAL_REACH の按分（FR6.1〜FR6.3）。ファイルを相対パスの辞書順に、
 * 解析不可 → 未帰属 → 単位（単位がなければ宣言） → 単位の外の比率 の順で行き先を決め、正確な分数で足す。
 */
export function allocate(input: AllocationInput): AllocationResult {
  const featureIds = [...input.featureIds].sort(compareStrings);
  const features = new Map<string, FeatureTotals>();
  for (const id of featureIds) {
    features.set(id, {
      featureId: id,
      total: zeroTriple(),
      direct: zeroTriple(),
      allocated: zeroTriple(),
      implicit: zeroTriple(),
      reachedUnitCount: input.reachedCountByFeature.get(id) ?? 0,
    });
  }
  const buckets: Record<Bucket, FractionTriple> = { UNREACHED: zeroTriple(), NO_UNIT: zeroTriple(), UNATTRIBUTED: zeroTriple(), UNPARSED: zeroTriple() };
  const grandTotals: LineCounts = { code: 0, comment: 0, blank: 0 };

  const featureOf = (id: string): FeatureTotals => {
    const f = features.get(id);
    if (!f) throw new InternalError(`reach refers to unknown feature: ${id}`);
    return f;
  };
  const toFeature = (id: string, t: FractionTriple, kind: "DIRECT" | "ALLOCATED" | "IMPLICIT"): void => {
    const f = featureOf(id);
    f.total = addTriple(f.total, t);
    if (kind === "DIRECT") f.direct = addTriple(f.direct, t);
    else if (kind === "ALLOCATED") f.allocated = addTriple(f.allocated, t);
    else f.implicit = addTriple(f.implicit, t);
  };

  const unitsByFile = new Map<string, AllocationInput["units"][number][]>();
  for (const u of input.units) {
    let list = unitsByFile.get(u.relativePath);
    if (!list) unitsByFile.set(u.relativePath, (list = []));
    list.push(u);
  }

  const declaredByFile = new Map<string, DeclaredLines[]>();
  for (const d of input.declaredLines ?? []) {
    const list = declaredByFile.get(d.relativePath);
    if (list) list.push(d);
    else declaredByFile.set(d.relativePath, [d]);
  }
  /** 単位のどれかに到達した機能（辞書順）。 */
  const featuresReaching = (signatures: Iterable<string>): string[] =>
    [...new Set([...signatures].flatMap((sig) => [...(input.featuresByUnit.get(sig) ?? [])]))].sort(compareStrings);

  const unreachedFiles: UnreachedFile[] = [];
  const files = [...input.files].sort((a, b) => compareStrings(a.relativePath, b.relativePath));
  for (const file of files) {
    for (const k of LINE_KEYS) grandTotals[k] += file.totals[k];
    if (file.parseStatus === "UNPARSED") {
      buckets.UNPARSED = addTriple(buckets.UNPARSED, tripleOf(file.totals));
      continue;
    }
    buckets.UNATTRIBUTED = addTriple(buckets.UNATTRIBUTED, tripleOf(file.unattributed));

    const units = [...(unitsByFile.get(file.relativePath) ?? [])].sort((a, b) => compareStrings(a.signature, b.signature));
    // 単位が 1 つもなければ、宣言と文言を単位の代わりにする。呼び出しで到達したものではないので、内訳は暗黙の紐づけにする。
    const unitless = units.length === 0;
    const parts = unitless
      ? (declaredByFile.get(file.relativePath) ?? []).map((d) => ({ name: d.name, lines: d.lines, reached: featuresReaching(d.usedBy) }))
      : units.map((u) => ({ name: u.signature.slice(u.relativePath.length + 1), lines: u.inUnit, reached: featuresReaching([u.signature]) }));

    // どの機能のものでもない行。単位があれば未到達、なければ単位なしの枠に入る。
    let left = zeroTriple();
    const leftNames: string[] = [];
    // 単位の行。行き先ごとの合計 S_k を単位の外の比率の元として覚える（鍵は "F:<featureId>" か "LEFT"）。
    const s = new Map<string, FractionTriple>();
    const addS = (k: string, t: FractionTriple): void => {
      s.set(k, addTriple(s.get(k) ?? zeroTriple(), t));
    };
    const m = { code: 0, comment: 0, blank: 0 };
    for (const { name, lines, reached } of parts) {
      for (const k of LINE_KEYS) m[k] += lines[k];
      const inPart = tripleOf(lines);
      if (reached.length === 0) {
        left = addTriple(left, inPart);
        leftNames.push(name);
        addS("LEFT", inPart);
        continue;
      }
      const share = scale(inPart, Fraction.of(1, reached.length));
      for (const id of reached) {
        toFeature(id, share, unitless ? "IMPLICIT" : reached.length === 1 ? "DIRECT" : "ALLOCATED");
        addS(`F:${id}`, share);
      }
    }

    // 単位の外の行：行の種類ごとに、単位の行が各行き先に入った比率で分ける。
    for (const key of LINE_KEYS) {
      // 単位が 1 つもないファイルの outside は、宣言の行も含んでいる。
      const n = file.outside[key] - (unitless ? m[key] : 0);
      if (n < 0) throw new InternalError(`declared lines exceed file: ${file.relativePath}`);
      if (n === 0) continue;
      const base: LineKey | undefined = m[key] > 0 ? key : m.code > 0 ? "code" : undefined;
      if (base === undefined) {
        left = addTriple(left, single(key, Fraction.of(n)));
        continue;
      }
      const mb = Fraction.of(m[base]);
      for (const [target, sk] of [...s.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
        const skb = sk[base];
        if (skb.isZero()) continue;
        const part = single(key, Fraction.of(n).mul(skb).div(mb));
        if (target === "LEFT") left = addTriple(left, part);
        else toFeature(target.slice(2), part, unitless ? "IMPLICIT" : "ALLOCATED");
      }
    }
    if (unitless) {
      buckets.NO_UNIT = addTriple(buckets.NO_UNIT, left);
      continue;
    }
    buckets.UNREACHED = addTriple(buckets.UNREACHED, left);
    if (!isZeroTriple(left)) unreachedFiles.push({ relativePath: file.relativePath, unreached: left, fileCode: file.totals.code, unreachedUnits: leftNames, unitCount: units.length });
  }
  // files は相対パスの順なので、行の数がすべて同じものは相対パスの順のまま残る（安定な並べ替え）。
  unreachedFiles.sort(({ unreached: a }, { unreached: b }) => b.code.compare(a.code) || b.comment.compare(a.comment) || b.blank.compare(a.blank));

  for (const f of features.values()) {
    const sum = addTriple(addTriple(f.direct, f.allocated), f.implicit);
    for (const k of LINE_KEYS) {
      if (!sum[k].equals(f.total[k])) throw new InternalError(`breakdown mismatch: ${f.featureId}`);
    }
  }
  return { features: featureIds.map((id) => features.get(id)!), buckets, unreachedFiles, grandTotals };
}

export interface TargetSum {
  target: "FEATURE" | "BUCKET";
  featureId: string | null;
  bucket: Bucket | null;
  total: FractionTriple;
}

export interface DisplayRoundingNote {
  lineClass: "CODE" | "COMMENT" | "BLANK";
  /** 表示上の合計（100 倍した整数）。 */
  displayedSumHundredths: bigint;
  total: number;
  /** 全体総量 − 表示上の合計（100 倍した整数、符号つき）。 */
  diffHundredths: bigint;
}

export interface Reconciliation {
  status: "OK" | "NG";
  grandTotals: LineCounts;
  /** 機能（featureId の順）、続いて枠（BUCKETS の順）。 */
  sumOfTargets: TargetSum[];
  /** 行き先の合計（すべての行き先の和）。 */
  targetsTotal: FractionTriple;
  /** 全体総量 − 行き先の合計。 */
  diff: FractionTriple;
  displayRoundingNotes: DisplayRoundingNote[];
}

/** 総量の整合（FR6.4）と表示の丸めの注記（FR6.5）。許容誤差は設けない。 */
export function reconcile(result: AllocationResult): Reconciliation {
  const sumOfTargets: TargetSum[] = [
    ...result.features.map((f) => ({ target: "FEATURE" as const, featureId: f.featureId, bucket: null, total: f.total })),
    ...BUCKETS.map((b) => ({ target: "BUCKET" as const, featureId: null, bucket: b, total: result.buckets[b] })),
  ];
  let targetsTotal = zeroTriple();
  for (const t of sumOfTargets) targetsTotal = addTriple(targetsTotal, t.total);
  const g = result.grandTotals;
  const diff: FractionTriple = {
    code: Fraction.of(g.code).sub(targetsTotal.code),
    comment: Fraction.of(g.comment).sub(targetsTotal.comment),
    blank: Fraction.of(g.blank).sub(targetsTotal.blank),
  };
  const status = diff.code.isZero() && diff.comment.isZero() && diff.blank.isZero() ? "OK" : "NG";

  const displayRoundingNotes: DisplayRoundingNote[] = [];
  for (const key of LINE_KEYS) {
    let displayed = 0n;
    for (const t of sumOfTargets) displayed += roundHalfUpHundredths(t.total[key]);
    const totalH = BigInt(g[key]) * 100n;
    if (displayed !== totalH) {
      displayRoundingNotes.push({ lineClass: LINE_CLASS[key], displayedSumHundredths: displayed, total: g[key], diffHundredths: totalH - displayed });
    }
  }
  return { status, grandTotals: { ...g }, sumOfTargets, targetsTotal, diff, displayRoundingNotes };
}

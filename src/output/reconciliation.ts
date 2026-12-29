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
import type { Reconciliation } from "../allocation/allocate.ts";
import { writeNewFile } from "./runDirectory.ts";

/** 100 倍した整数を JSON の数（小数）にする。 */
function hundredthsToNumber(h: bigint): number {
  return Number(h) / 100;
}

/** `result/reconciliation.json` の中身（キーの順は固定、2 つの空白の字下げ、LF、末尾に改行）。 */
export function renderReconciliationJson(runId: string, rec: Reconciliation): string {
  const doc = {
    runId,
    status: rec.status,
    grandTotals: { code: rec.grandTotals.code, comment: rec.grandTotals.comment, blank: rec.grandTotals.blank },
    sumOfTargets: rec.sumOfTargets.map((t) => ({
      target: t.target,
      featureId: t.featureId,
      bucket: t.bucket,
      code: t.total.code.toString(),
      comment: t.total.comment.toString(),
      blank: t.total.blank.toString(),
    })),
    diff: { code: rec.diff.code.toString(), comment: rec.diff.comment.toString(), blank: rec.diff.blank.toString() },
    displayRoundingNotes: rec.displayRoundingNotes.map((n) => ({
      lineClass: n.lineClass,
      displayedSum: hundredthsToNumber(n.displayedSumHundredths),
      total: n.total,
      diff: hundredthsToNumber(n.diffHundredths),
    })),
  };
  return JSON.stringify(doc, null, 2) + "\n";
}

export function writeReconciliation(runDir: string, runId: string, rec: Reconciliation): void {
  writeNewFile(runDir, "result/reconciliation.json", renderReconciliationJson(runId, rec));
}

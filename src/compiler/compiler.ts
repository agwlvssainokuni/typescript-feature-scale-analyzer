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
/**
 * TypeScript 7 のコンパイラとの接点。
 *
 * TypeScript 7 のコンパイラは別のプロセス（`tsc --api`）で動き、`typescript/sync` の API が同期の通信で結ぶ。
 * 構文木（`typescript/ast`）は受け取った内容をこちらのプロセスで読み、位置はどれも UTF-16 の位置になる。
 * ほかの部品はこのファイルを `ts` として取り込み、API のプロセスの用意と後始末をここだけで受け持つ。
 */
import path from "node:path";
import { API, JsxEmit, ModuleDetectionKind } from "typescript/sync";
import type { Checker, CompilerOptions, Program, Symbol } from "typescript/sync";
import { createFileSystem, createFileSystemLayer, serverFS } from "typescript/fs";
import type { FileSystemCallbacks } from "typescript/fs";
import type { Declaration, SourceFile } from "typescript/ast";
import { InternalError } from "../core/errors.ts";

export * from "typescript/ast";
export { SymbolFlags, TypeFlags, flattenDiagnosticMessage, isUnionType } from "typescript/sync";
export type { Checker, CompilerOptions, Diagnostic, Program, Symbol, Type } from "typescript/sync";

function rejectWrite(): never {
  throw new InternalError("emit is not allowed");
}

/** 対象のプロジェクトは読むだけ。コンパイラからの書き込みと削除は、どの設定でもすべて内部エラーにする（NFR4）。 */
const READ_ONLY_FILE_SYSTEM: FileSystemCallbacks = {
  directoryExists: serverFS.useOS,
  fileExists: serverFS.useOS,
  getAccessibleEntries: serverFS.useOS,
  readFile: serverFS.useOS,
  realpath: serverFS.useOS,
  stat: serverFS.useOS,
  writeFile: rejectWrite,
  removeFile: rejectWrite,
};

let shared: API | undefined;

/** コンパイラの API。最初に使うときに 1 つだけ起動し、使い回す。プロセスが終わればコンパイラも終わる。 */
export function compilerApi(): API {
  shared ??= new API({ fs: READ_ONLY_FILE_SYSTEM });
  return shared;
}

/** コンパイラを終わらせる。次に使うときは新しく起動する（書き込みを拒んだ後の API はもう使えないため）。 */
export function closeCompilerApi(): void {
  const api = shared;
  shared = undefined;
  try {
    api?.close();
  } catch {
    // 書き込みを拒んだ API は通信が切れていて、閉じるときにも同じ誤りを投げる。プロセスはもう終わっている。
  }
}

/**
 * `baseUrl` を、同じ意味の `paths` に書き換える。
 * TypeScript 7 は `baseUrl` を使わないので、そのままでは `import "lib/util"` のような取り込みが解決されず、
 * 誤りも出ないまま呼び出しの辺が減る。TypeScript 6 までの探し方にそろえる：paths に当たればその置き換え先（baseUrl からの相対）、
 * 当たらなければ baseUrl の下、どちらも見つからなければ node_modules。
 */
export function replaceBaseUrl(options: CompilerOptions): CompilerOptions {
  // 型からは消えているが、tsconfig.json に書かれていれば値は絶対パスで渡ってくる。
  const { baseUrl, ...rest } = options as CompilerOptions & { baseUrl?: string };
  if (baseUrl === undefined) return options;
  const paths: Record<string, string[]> = {};
  for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
    paths[pattern] = targets.map((t) => path.resolve(baseUrl, t));
  }
  paths["*"] ??= [path.resolve(baseUrl, "*")];
  return { ...rest, paths };
}

/** 記号の宣言の節。API は節の手がかり（NodeHandle）を返すので、構文木の節に直す（同じ宣言はいつも同じ節になる）。 */
export function declarationsOf(symbol: Symbol | undefined): Declaration[] {
  const out: Declaration[] = [];
  for (const handle of symbol?.declarations ?? []) {
    const node = handle.resolve();
    if (node) out.push(node);
  }
  return out;
}

export interface ParsedSource {
  sourceFile: SourceFile;
  /** 最初の構文解析の誤りの文。なければ undefined。 */
  parseError: string | undefined;
}

/** 1 つのファイルだけを構文解析するときの、本文を置く仮のディレクトリ（ディスクには作らない）。 */
const PARSE_ROOT = "/__fsa_parse__";
const PARSE_OPTIONS: CompilerOptions = {
  noLib: true,
  noResolve: true,
  noEmit: true,
  types: [],
  jsx: JsxEmit.Preserve,
  moduleDetection: ModuleDetectionKind.Legacy,
};

/** 本文を 1 つのファイルとして構文解析する。ディスクは読まない。 */
export function parseSource(relativePath: string, text: string): ParsedSource {
  const fileName = `${PARSE_ROOT}/${relativePath}`;
  const snapshot = compilerApi().createSnapshot({
    fileSystem: createFileSystem([[fileName, text]]),
    createPrograms: [{ rootFiles: [fileName], compilerOptions: PARSE_OPTIONS }],
  });
  try {
    const program = snapshot.operation.createdPrograms[0];
    const sourceFile = program.getSourceFile(fileName);
    if (!sourceFile) throw new InternalError(`cannot parse: ${relativePath}`);
    return { sourceFile, parseError: program.getSyntacticDiagnostics(fileName)[0]?.text };
  } finally {
    snapshot.dispose();
  }
}

export interface OpenedProgram {
  program: Program;
  checker: Checker;
  /** コンパイラの側のプログラムを手放す。この後は checker を使えない。 */
  dispose: () => void;
}

/** プログラムを組み立てる。overlay のファイルは、ディスクの内容の代わりに渡した本文で構文解析する。 */
export function openProgram(rootFiles: readonly string[], options: CompilerOptions, overlay: readonly (readonly [fileName: string, text: string])[]): OpenedProgram {
  const snapshot = compilerApi().createSnapshot({
    fileSystem: createFileSystemLayer(overlay),
    createPrograms: [{ rootFiles, compilerOptions: options }],
  });
  const program = snapshot.operation.createdPrograms[0];
  const project = snapshot.getProject(program.id);
  if (!project) throw new InternalError("program was not created");
  return { program, checker: project.checker, dispose: () => snapshot.dispose() };
}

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
import fs from "node:fs";
import path from "node:path";
import * as ts from "../compiler/compiler.ts";
import { InputError } from "../core/errors.ts";
import type { InputIssue } from "../core/errors.ts";
import { EXCLUDE_PATTERNS_LABEL, applyExcludes } from "./exclude.ts";
import type { ExcludeMatch, ExcludePattern } from "./exclude.ts";

export interface SourceFileEntry {
  /** 対象ルートからの相対パス（`/` 区切り）。 */
  relativePath: string;
  absolutePath: string;
}

/** tsconfig.json の references をたどって読んだ設定。 */
export interface ReferencedConfig {
  /** 対象ルートからの相対パス（`/` 区切り）。 */
  relativePath: string;
  /** この設定が含む、計測の対象のファイルの数（除外の前）。 */
  targetFileCount: number;
}

export interface ScannedProject {
  /** 対象ルートの絶対パス（実体のパス）。 */
  rootDir: string;
  /** 相対パスの辞書順。 */
  files: SourceFileEntry[];
  /** プログラムを組み立てるための、tsconfig.json（references をたどったときは referencedConfigs の先頭）のコンパイラの設定。 */
  compilerOptions: ts.CompilerOptions;
  /** プログラムの根になるファイル（tsconfig.json が含むすべて。型の宣言のファイルも含む。除外したファイルも残す）。 */
  programFiles: string[];
  /** 除外のパターンに当たって files から外したファイル（相対パスの辞書順）。型の解決にだけ使う（BR2.3）。 */
  excludedFiles: SourceFileEntry[];
  /** パターンごとの当たったファイルの数（書いた順。BR2.4・BR2.6）。 */
  excludeMatches: ExcludeMatch[];
  /** references をたどったときに読んだ、対象のファイルを持つ設定（対象の多い順、同じなら書いた順）。たどらなければ空。 */
  referencedConfigs: ReferencedConfig[];
  /** 設定を 1 つにまとめられなかったところの警告の文（標準エラーと report.md で同じ文を使う）。 */
  configWarnings: string[];
}

const TEST_FILE_SUFFIXES = [".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx"];

/** 相対パス（`/` 区切り）が計測の対象か。`.d.ts`・`node_modules`・テストのファイルを除く。 */
export function isTargetRelativePath(relativePath: string): boolean {
  if (!(relativePath.endsWith(".ts") || relativePath.endsWith(".tsx"))) return false;
  if (relativePath.endsWith(".d.ts")) return false;
  const segments = relativePath.split("/");
  if (segments.includes("node_modules") || segments.includes("__tests__")) return false;
  const name = segments[segments.length - 1]!;
  if (TEST_FILE_SUFFIXES.some((s) => name.endsWith(s))) return false;
  return true;
}

/** 文字列の辞書順（UTF-16 の符号の単位の順。ロケールによらない）。 */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 読み取った設定のファイル 1 つ。 */
interface ConfigFile {
  relativePath: string;
  /** 設定が含むすべてのファイル（絶対パス）。 */
  fileNames: readonly string[];
  /** そのうち計測の対象のファイル。 */
  targets: SourceFileEntry[];
  options: ts.CompilerOptions;
  /** references の先の設定のファイル（絶対パス）。 */
  references: string[];
}

function toRelative(rootDir: string, absolutePath: string): string {
  return path.relative(rootDir, absolutePath).split(path.sep).join("/");
}

function readConfig(rootDir: string, configPath: string): ConfigFile {
  const relativePath = toRelative(rootDir, configPath);
  const api = ts.compilerApi();
  const read = api.readConfigFile(configPath);
  if (read.error) throw new InputError([diagnosticToIssue(read.error, relativePath)]);
  const parsed = api.parseJsonConfigFileContent(read.config, { configFileName: configPath });
  // 18003：対象のファイルが 1 つもない。すべての設定を読んでから、合わせて 0 件かを確かめる。
  const errors = parsed.errors.filter((d) => d.code !== 18003);
  if (errors.length > 0) throw new InputError(errors.map((d) => diagnosticToIssue(d, relativePath)));

  const targets: SourceFileEntry[] = [];
  const fileNames = parsed.fileNames.map((f) => path.resolve(f));
  for (const absolutePath of fileNames) {
    const rel = toRelative(rootDir, absolutePath);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    if (isTargetRelativePath(rel)) targets.push({ relativePath: rel, absolutePath });
  }
  // 参照先がディレクトリなら、その直下の tsconfig.json を指す（tsc -b と同じ）。
  const references = (parsed.projectReferences ?? []).map((r) => (r.path.endsWith(".json") ? r.path : path.join(r.path, "tsconfig.json")));
  return { relativePath, fileNames, targets, options: ts.replaceBaseUrl(parsed.options), references };
}

/** references の先の設定を、入れ子も含めて書いた順に読む。互いに参照していても 1 度だけ読む。誤りは止めずに集める。 */
function readReferencedConfigs(rootDir: string, root: ConfigFile): ConfigFile[] {
  const configs: ConfigFile[] = [];
  const issues: InputIssue[] = [];
  const seen = new Set<string>([path.join(rootDir, root.relativePath)]);
  const visit = (from: ConfigFile): void => {
    for (const configPath of from.references) {
      if (seen.has(configPath)) continue;
      seen.add(configPath);
      if (!fs.existsSync(configPath)) {
        issues.push({
          reason: `${from.relativePath} の references の先の設定がありません`,
          file: toRelative(rootDir, configPath),
          fix: `${from.relativePath} の references の path を直してください。`,
        });
        continue;
      }
      try {
        const config = readConfig(rootDir, configPath);
        configs.push(config);
        visit(config);
      } catch (e) {
        if (!(e instanceof InputError)) throw e;
        issues.push(...e.issues);
      }
    }
  };
  visit(root);
  if (issues.length > 0) throw new InputError(issues);
  return configs;
}

/** 設定の paths の行き先を絶対パスにしたもの。相対の行き先は、paths を書いた設定の場所を基準にする。 */
function absolutePaths(config: ConfigFile): [pattern: string, targets: string[]][] {
  const { pathsBasePath, configFilePath } = config.options as { pathsBasePath?: string; configFilePath?: string };
  const base = pathsBasePath ?? path.dirname(configFilePath ?? "");
  return Object.entries(config.options.paths ?? {}).map(([pattern, targets]) => [pattern, targets.map((t) => path.resolve(base, t))]);
}

/**
 * 複数の設定を、1 つのプログラムのコンパイラの設定にまとめる。先頭の設定のものを使い、ほかの設定からは paths だけを足す。
 * 足せない paths（同じ名前で行き先が違う）は、取り込みがたどれず呼び出しの辺が減るもとになるので、警告にする。
 */
function mergeOptions(configs: readonly ConfigFile[]): { options: ts.CompilerOptions; warnings: string[] } {
  const [main, ...others] = configs as [ConfigFile, ...ConfigFile[]];
  const known = new Map(absolutePaths(main).map(([pattern, targets]) => [pattern, { targets, from: main }]));
  const added: Record<string, string[]> = {};
  const warnings: string[] = [];
  for (const other of others) {
    for (const [pattern, targets] of absolutePaths(other)) {
      const used = known.get(pattern);
      if (!used) {
        known.set(pattern, { targets, from: other });
        added[pattern] = targets;
      } else if (used.targets.join("\n") !== targets.join("\n")) {
        const [a, b] = [used.from.relativePath, other.relativePath];
        warnings.push(`paths の ${pattern} の行き先が ${a} と ${b} で違います（${a} のものを使うので、${b} のファイルの取り込みを正しくたどれないことがあります）`);
      }
    }
  }
  if (Object.keys(added).length === 0) return { options: main.options, warnings };
  return { options: { ...main.options, paths: { ...main.options.paths, ...added } }, warnings };
}

/**
 * 対象ルート直下の tsconfig.json を読み、対象ルートの配下の `.ts`・`.tsx` を列挙する。
 * tsconfig.json 自身に対象のファイルがなければ（Vite のひな形のように references だけの構成）、references の先の対象を合わせる。
 * 言語サービスのプラグインは読み込まない（設定の値として読むだけ）。
 * excludes に当たったファイルは files から外して excludedFiles に置く。プログラムの根（programFiles）には残す（BR2.3）。
 */
export function scanProject(projectRoot: string, excludes: readonly ExcludePattern[] = []): ScannedProject {
  let rootDir: string;
  try {
    rootDir = fs.realpathSync(path.resolve(projectRoot));
    if (!fs.statSync(rootDir).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new InputError([
      {
        reason: "対象ルートがないか、ディレクトリではありません",
        item: "--project-root",
        file: projectRoot,
        fix: "tsconfig.json のあるディレクトリを --project-root に指定してください。",
      },
    ]);
  }

  const configPath = path.join(rootDir, "tsconfig.json");
  if (!fs.existsSync(configPath)) {
    throw new InputError([
      {
        reason: "対象ルートの直下に tsconfig.json がありません",
        file: "tsconfig.json",
        item: "--project-root",
        fix: "tsconfig.json のあるディレクトリを --project-root に指定してください。",
      },
    ]);
  }

  const root = readConfig(rootDir, configPath);
  const followed = root.targets.length > 0 ? [] : readReferencedConfigs(rootDir, root);
  const referenced = followed.filter((c) => c.targets.length > 0).sort((a, b) => b.targets.length - a.targets.length);
  const { options, warnings: configWarnings } = mergeOptions(referenced.length > 0 ? referenced : [root]);

  // 型の宣言だけの設定も、型の解決のためにプログラムへ入れる。
  const configs = [root, ...followed];
  const files = [...new Map(configs.flatMap((c) => c.targets).map((f) => [f.relativePath, f])).values()];
  if (files.length === 0) {
    throw new InputError([
      {
        reason: "計測の対象のファイルが 1 つもありません",
        file: root.relativePath,
        fix: "tsconfig.json の include・files・references が .ts・.tsx のファイル（.d.ts とテストを除く）を含むか、--project-root が正しいかを確かめてください。",
      },
    ]);
  }
  files.sort((a, b) => compareStrings(a.relativePath, b.relativePath));

  // 除外を当てる（BR2.2）。当たったファイルは計測の対象から外すが、型の解決のためプログラムの根には残す（BR2.3）。
  const { excluded, matches } = applyExcludes(
    files.map((f) => f.relativePath),
    excludes,
  );
  const excludedFiles = files.filter((f) => excluded.has(f.relativePath));
  const keptFiles = files.filter((f) => !excluded.has(f.relativePath));
  if (keptFiles.length === 0) {
    throw new InputError([
      {
        reason: `すべての対象のファイル（${files.length} 件）が除外のパターンに当たり、計測するものがありません`,
        item: "excludes・--exclude",
        fix: `${EXCLUDE_PATTERNS_LABEL}を見直してください。`,
      },
    ]);
  }

  // 出力（emit）はしないので、出力に関わる設定はプログラムを組み立てる前に消しておく。
  const compilerOptions: ts.CompilerOptions = { ...options, noEmit: true };
  delete compilerOptions.plugins;
  return {
    rootDir,
    files: keptFiles,
    compilerOptions,
    programFiles: [...new Set(configs.flatMap((c) => c.fileNames))],
    excludedFiles,
    excludeMatches: matches,
    referencedConfigs: referenced.map((c) => ({ relativePath: c.relativePath, targetFileCount: c.targets.length })),
    configWarnings,
  };
}

function diagnosticToIssue(d: ts.Diagnostic, file: string): InputIssue {
  const issue: InputIssue = {
    reason: `${file} を読めません：${ts.flattenDiagnosticMessage(d, " ")}`,
    file,
    fix: `${file} の書き方を直してください。`,
  };
  if (d.startPosition) issue.line = d.startPosition.line + 1;
  return issue;
}

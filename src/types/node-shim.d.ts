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
// このツールが使う Node.js の API だけの最小の型の宣言。
// 計画の依存は typescript と yaml の 2 つだけで @types/node を入れないため、
// 型の確かめ（tsc --noEmit）に要る分をここに置く。実行には影響しない（型だけ）。

declare class TextDecoder {
  constructor(label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean });
  decode(input?: Uint8Array): string;
}

declare class TextEncoder {
  encode(input?: string): Uint8Array;
}

interface ImportMeta {
  readonly url: string;
  readonly dirname: string;
  readonly filename: string;
  readonly main: boolean;
}

declare namespace NodeJS {
  interface WriteStream {
    write(chunk: string): boolean;
  }
  interface Process {
    argv: string[];
    exitCode: number | undefined;
    readonly stdout: WriteStream;
    readonly stderr: WriteStream;
    cwd(): string;
  }
}

declare var process: NodeJS.Process;

declare module "node:fs" {
  interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    size: number;
    mtimeMs: number;
  }
  interface Dirent {
    name: string;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }
  function readFileSync(path: string): Uint8Array;
  function readFileSync(path: string, encoding: "utf8"): string;
  function writeFileSync(
    path: string,
    data: string | Uint8Array,
    options?: { encoding?: "utf8"; flag?: string },
  ): void;
  function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  function existsSync(path: string): boolean;
  function statSync(path: string): Stats;
  function lstatSync(path: string): Stats;
  function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
  function readdirSync(path: string): string[];
  function mkdtempSync(prefix: string): string;
  function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  function realpathSync(path: string): string;
  function cpSync(source: string, destination: string, options?: { recursive?: boolean }): void;
  function renameSync(oldPath: string, newPath: string): void;
  const _default: {
    readFileSync: typeof readFileSync;
    writeFileSync: typeof writeFileSync;
    mkdirSync: typeof mkdirSync;
    existsSync: typeof existsSync;
    statSync: typeof statSync;
    lstatSync: typeof lstatSync;
    readdirSync: typeof readdirSync;
    mkdtempSync: typeof mkdtempSync;
    rmSync: typeof rmSync;
    realpathSync: typeof realpathSync;
    cpSync: typeof cpSync;
    renameSync: typeof renameSync;
  };
  export default _default;
  export {
    readFileSync,
    writeFileSync,
    mkdirSync,
    existsSync,
    statSync,
    lstatSync,
    readdirSync,
    mkdtempSync,
    rmSync,
    realpathSync,
    cpSync,
    renameSync,
  };
}

declare module "node:path" {
  interface PathApi {
    join(...parts: string[]): string;
    resolve(...parts: string[]): string;
    relative(from: string, to: string): string;
    dirname(p: string): string;
    basename(p: string, ext?: string): string;
    extname(p: string): string;
    isAbsolute(p: string): boolean;
    normalize(p: string): string;
    readonly sep: string;
    readonly posix: PathApi;
  }
  const path: PathApi;
  export default path;
}

declare module "node:os" {
  function tmpdir(): string;
  const _default: { tmpdir: typeof tmpdir };
  export default _default;
  export { tmpdir };
}

declare module "node:crypto" {
  function randomBytes(size: number): Uint8Array;
  // テストで辺の集合を前の版の値と比べるために使う。
  interface Hash {
    update(data: string): Hash;
    digest(encoding: "hex"): string;
  }
  function createHash(algorithm: string): Hash;
  export { randomBytes, createHash };
}

declare module "node:url" {
  function fileURLToPath(url: string): string;
  function pathToFileURL(path: string): { href: string };
  export { fileURLToPath, pathToFileURL };
}

declare module "node:test" {
  type TestFn = (t: unknown) => void | Promise<void>;
  function test(name: string, fn: TestFn): Promise<void>;
  function describe(name: string, fn: () => void): Promise<void>;
  export { test, describe };
  export default test;
}

declare module "node:assert/strict" {
  interface Assert {
    (value: unknown, message?: string): asserts value;
    ok(value: unknown, message?: string): asserts value;
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notDeepEqual(actual: unknown, expected: unknown, message?: string): void;
    throws(fn: () => unknown, expected?: RegExp | Function | object, message?: string): void;
    match(value: string, pattern: RegExp, message?: string): void;
    doesNotMatch(value: string, pattern: RegExp, message?: string): void;
    fail(message?: string): never;
  }
  const assert: Assert;
  export default assert;
}

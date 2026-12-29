// 型の宣言のファイル（計測の対象にしない）。依存を入れずに JSX の型を表す。
declare namespace JSX {
  interface Element {}
  interface IntrinsicElements {
    [name: string]: any;
  }
}

// 渡した関数を後で呼ぶ、外部の関数。
declare function startLater(task: () => void): void;

declare function unknownFunction(): any;

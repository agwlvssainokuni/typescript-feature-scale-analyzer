// 型の宣言のファイル（計測の対象にしない）。依存を入れずに JSX の型を表す。
declare namespace JSX {
  interface Element {}
  interface IntrinsicElements {
    [name: string]: any;
  }
}

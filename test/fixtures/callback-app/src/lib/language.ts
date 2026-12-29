let current: (() => string) | undefined;

/** 起動のときに、言語を決める関数を登録する。 */
export function setLanguage(resolve: () => string): void {
  current = resolve;
}

export function send(): string {
  return current ? current() : "ja";
}

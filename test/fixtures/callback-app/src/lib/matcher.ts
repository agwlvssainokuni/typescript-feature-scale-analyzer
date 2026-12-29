/** 関数を作って返す関数。モジュールの直下で呼ばれる。 */
export function matcher(code: string): (value: string) => boolean {
  return (value) => value === code;
}

export const isKnown = matcher("known");

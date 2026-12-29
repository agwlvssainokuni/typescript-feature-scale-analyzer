export function listOrders(): string {
  return toOrders("a");
}

function toOrders(text: string): string {
  return text;
}

export function removeOrder(): void {}

export function purgeOrders(): void {}

export function refreshOrders(): void {}

/** 画面が使う API の関数の集まり（省略記法・名前を変えたプロパティ・入れ子）。 */
export const orderApi = {
  listOrders,
  remove: removeOrder,
  refreshOrders,
  admin: { purgeOrders },
};

export type OrderApi = typeof orderApi;

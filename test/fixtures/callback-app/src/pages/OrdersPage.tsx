import { orderApi } from "../lib/orderApi";
import type { OrderApi } from "../lib/orderApi";

export function useOrders(options: { api: OrderApi }) {
  const { api } = options;
  const load = () => api.listOrders();
  api.remove();
  api.admin.purgeOrders();
  return { load };
}

export function OrdersPage() {
  const orders = useOrders({ api: orderApi });
  startLater(orderApi.refreshOrders);
  return <p>{orders.load()}</p>;
}

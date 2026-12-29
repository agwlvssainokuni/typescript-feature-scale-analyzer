import { roleApi } from "../lib/adminApi";
import { useAdminList } from "../lib/adminList";
import { runLater } from "../lib/later";
import settings from "../lib/roleSettings";

export function RolesPage() {
  runLater(() => {});
  return <p>{useAdminList({ api: roleApi, config: settings.list })}</p>;
}

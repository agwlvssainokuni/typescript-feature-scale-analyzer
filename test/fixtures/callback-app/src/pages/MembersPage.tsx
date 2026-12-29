import { afterMembers, memberApi, memberTitle } from "../lib/adminApi";
import { useAdminList } from "../lib/adminList";
import type { AdminListConfig } from "../lib/adminList";
import { runLater } from "../lib/later";
import tools from "../lib/memberTools";

const MEMBER_LIST: AdminListConfig<typeof memberApi> = {
  list: (api) => api.listMembers(),
  title: memberTitle,
  after() {
    runLater(() => afterMembers());
  },
};

export function MembersPage() {
  tools.refresh();
  startLater(tools.flush);
  return <p>{useAdminList({ api: memberApi, config: MEMBER_LIST })}</p>;
}

import { afterRoles, roleTitle } from "./adminApi";
import type { roleApi } from "./adminApi";
import type { AdminListConfig } from "./adminList";

export const ROLE_LIST: AdminListConfig<typeof roleApi> = {
  list: (api) => api.listRoles(),
  title: roleTitle,
  after: () => afterRoles(),
};

/** どこからも呼ばれない無名の関数。中の呼び出しは数えない。 */
export const UNUSED = { run: () => unknownFunction() };

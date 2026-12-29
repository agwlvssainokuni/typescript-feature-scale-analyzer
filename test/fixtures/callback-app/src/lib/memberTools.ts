import { flushMembers, refreshMembers } from "./adminApi";

export default {
  refresh() {
    refreshMembers();
  },
  flush: () => flushMembers(),
};

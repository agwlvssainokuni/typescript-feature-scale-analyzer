import { ConfirmDialog } from "../components/ConfirmDialog";
import { deleteGroup, renderGroup } from "../lib/api";

export function GroupsPage() {
  return <ConfirmDialog onConfirm={() => deleteGroup()} column={{ render: renderGroup }} />;
}

import { useWorkspace } from "../app/workspace";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { deleteUser, renderUser } from "../lib/api";
import { send } from "../lib/language";
import { isKnown } from "../lib/matcher";

export function UsersPage() {
  const workspace = useWorkspace();
  if (isKnown(send())) workspace.reload();
  return <ConfirmDialog onConfirm={() => deleteUser()} column={{ render: renderUser }} />;
}

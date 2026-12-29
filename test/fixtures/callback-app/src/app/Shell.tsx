import { ConfirmDialog } from "../components/ConfirmDialog";
import { readWorkspace, renderNotice, screenLanguage } from "../lib/api";
import { setLanguage } from "../lib/language";
import type { Workspace } from "./workspace";

/** 画面の枠。どの機能の起点でもない。コンテキストの値として関数を配る。 */
export function Shell(props: { provide: (w: Workspace) => null }) {
  const reload = () => readWorkspace();
  const workspace: Workspace = { reload };
  return props.provide(workspace);
}

/** 起点の外で動く。機能の使わない関数へ渡す（登録）と、機能も使う部品へ渡すの両方がある。 */
export function Startup() {
  setLanguage(screenLanguage);
  return <ConfirmDialog onConfirm={() => {}} column={{ render: renderNotice }} />;
}

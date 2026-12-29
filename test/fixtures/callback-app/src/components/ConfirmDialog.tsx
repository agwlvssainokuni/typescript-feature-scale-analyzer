// 複数の画面が使う共通部品。渡された関数を呼ぶ。
type ConfirmDialogProps = { onConfirm: () => void; column: { render: () => string } };

export function ConfirmDialog(props: ConfirmDialogProps) {
  props.onConfirm();
  return <p>{props.column.render()}</p>;
}

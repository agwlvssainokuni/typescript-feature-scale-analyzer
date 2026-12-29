export function runLater(task: () => void): void {
  task();
}

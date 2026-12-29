export interface Workspace {
  reload: () => void;
}

declare function useContextValue(): Workspace;

export function useWorkspace(): Workspace {
  return useContextValue();
}

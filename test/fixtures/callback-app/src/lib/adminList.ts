export interface AdminListConfig<A> {
  list: (api: A) => string;
  title: () => string;
  after(): void;
}

/** 2 つの画面が、設定だけを変えて使う共通の関数。 */
export function useAdminList<A>(options: { api: A; config: AdminListConfig<A> }): string {
  const { api, config } = options;
  config.after();
  return config.list(api) + config.title();
}

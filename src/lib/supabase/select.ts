/**
 * A `select` string built from a list of columns, typed as the literal it is
 * ("id, client_name, …") rather than as any string — so supabase-js still
 * types the rows it returns, and the list stays one checked array.
 */
export type JoinColumns<
  T extends readonly string[],
  Joined extends string = "",
> = T extends readonly [infer Head extends string, ...infer Rest extends readonly string[]]
  ? JoinColumns<Rest, Joined extends "" ? Head : `${Joined}, ${Head}`>
  : Joined;

export function selectColumns<const T extends readonly string[]>(columns: T): JoinColumns<T> {
  return columns.join(", ") as JoinColumns<T>;
}

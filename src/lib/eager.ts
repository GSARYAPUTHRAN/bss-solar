/**
 * Start a read now, to be awaited after something that does not depend on it —
 * a page's rows beside its role guard, so the two round trips overlap instead
 * of queueing. Only for reads the database scopes to the caller by itself
 * (RLS): the guard still decides whether the page is shown, and a read begun
 * for someone it turns away is simply never used.
 *
 * The promise comes back as it is, so awaiting it still throws a failed read.
 * A rejection nobody awaits — the guard redirected first — is marked handled,
 * so it cannot surface as an unhandled rejection.
 */
export function eager<T>(read: Promise<T>): Promise<T> {
  read.catch(() => {});
  return read;
}

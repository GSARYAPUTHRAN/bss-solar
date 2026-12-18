import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { Account } from "./accounts";

/**
 * A read-only look at the LOCAL database as a signed-in staff member (the anon
 * key and their password: RLS applies exactly as in the app), for specs that
 * check a figure on screen against the rows behind it. Never the service role,
 * and never anything but this machine's stack.
 *
 * The URL and key come from the environment CI sets after `supabase start`
 * (NEXT_PUBLIC_SUPABASE_*), else from `.env.local` (what `next start` reads),
 * else from `npx supabase status`.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function fromEnvFile(key: string): string {
  try {
    const text = readFileSync(".env.local", "utf8");
    const m = text.match(new RegExp(`^${key}=["']?([^"'\\r\\n]+)`, "m"));
    return m ? m[1].trim() : "";
  } catch {
    return "";
  }
}

let status: string | null = null;
function fromStatus(key: string): string {
  status ??= execSync("npx supabase status --output env", { encoding: "utf8" });
  const m = status.match(new RegExp(`^${key}="?([^"\\n]+)"?`, "m"));
  return m ? m[1] : "";
}

function localConfig(): { url: string; anonKey: string } {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    fromEnvFile("NEXT_PUBLIC_SUPABASE_URL") ||
    fromStatus("API_URL");
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    fromEnvFile("NEXT_PUBLIC_SUPABASE_ANON_KEY") ||
    fromStatus("ANON_KEY");
  if (!url || !anonKey) throw new Error("Local Supabase URL or anon key not found.");
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`Refusing to read a non-local Supabase (${host}) from an E2E spec.`);
  }
  return { url, anonKey };
}

export type Db = SupabaseClient<Database>;

/**
 * A client signed in as `account`, reading through RLS like the app does.
 * End it with `db.auth.signOut({ scope: "local" })`: the default (global)
 * sign-out would end that account's browser sessions too.
 */
export async function readAs(account: Account): Promise<Db> {
  const { url, anonKey } = localConfig();
  const db = createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db.auth.signInWithPassword({
    email: account.email,
    password: account.password,
  });
  if (error) throw new Error(`Sign-in for ${account.email} failed: ${error.message}`);
  return db;
}

/** Every row a query returns, 1,000 at a time (PostgREST's cap). */
export async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) return rows;
  }
}

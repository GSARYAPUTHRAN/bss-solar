import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { supabaseAnonKey, supabaseUrl } from "@/lib/env";
import { clientInfoFrom, clientInfoHeaders } from "@/lib/domain/client-info";
import type { Database } from "./database.types";

/**
 * The visitor's address and browser, for the audit log: the database sees only
 * this server, so it is handed the person's own on every request. Never fails
 * a request — outside one (a script, a test) there is nothing to forward.
 */
async function auditHeaders(): Promise<Record<string, string>> {
  try {
    const incoming = await headers();
    return clientInfoHeaders(clientInfoFrom((name) => incoming.get(name)));
  } catch {
    return {};
  }
}

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient<Database>(supabaseUrl(), supabaseAnonKey(), {
      global: { headers: await auditHeaders() },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if middleware refreshes user sessions.
          }
        },
      },
    },
  );
}

/**
 * The sign-in service's public settings (GET /auth/v1/settings, the anon key
 * only). Every new account gets a coordinator profile, so with sign-up or
 * anonymous sign-in on, anyone on the internet could make themselves staff.
 */

/** What is wrong with the settings; a value that is missing counts as wrong. */
export function authSettingsProblems(settings) {
  const problems = [];
  if (settings?.disable_signup !== true) {
    problems.push(
      'New users can sign up. Turn off "Allow new users to sign up" (Supabase -> Authentication -> Sign In / Providers).',
    );
  }
  if (settings?.external?.anonymous_users !== false) {
    problems.push(
      'Anonymous sign-ins are on. Turn off "Allow anonymous sign-ins" (Supabase -> Authentication -> Sign In / Providers).',
    );
  }
  return problems;
}

/** Throws, saying what to turn off, unless both are off. Reads only. */
export async function checkAuthSettings(url, anonKey) {
  if (!url || !anonKey) {
    throw new Error(
      "Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY: the sign-up settings were NOT checked.",
    );
  }
  const res = await fetch(new URL("/auth/v1/settings", url), { headers: { apikey: anonKey } });
  if (!res.ok) {
    throw new Error(`Auth settings could not be read (HTTP ${res.status}): NOT checked.`);
  }
  const problems = authSettingsProblems(await res.json());
  if (problems.length > 0) {
    throw new Error(`UNSAFE AUTH SETTINGS\n  - ${problems.join("\n  - ")}`);
  }
}

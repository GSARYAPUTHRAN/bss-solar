"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { homeForRole } from "@/config/navigation";
import { createClient } from "@/lib/supabase/server";
import { clearRateLimit, rateLimit } from "@/lib/rate-limit";
import { LOGIN_RATE_LIMIT } from "@/lib/constants";
import {
  NO_PROFILE,
  SIGN_IN_FAILED,
  loginErrorMessage,
  tooManyAttempts,
} from "@/lib/domain/login-error";
import { refuse, type FormRefusal } from "@/lib/result";
import type { UserRole } from "@/lib/types";
import { currentClient, logAuditEvent } from "@/server/audit-events";

/**
 * Sign in. A failure is answered, not redirected to, so the page keeps the email
 * and password that were typed (`ResultForm`).
 */
export async function login(formData: FormData): Promise<FormRefusal> {
  const supabase = await createClient();
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  // Throttle credential guessing (best-effort; see rate-limit.ts / DEPLOY.md).
  // The attempt is counted BEFORE GoTrue is awaited (rateLimit() checks and
  // counts in one synchronous step), so a burst of parallel requests cannot all
  // pass the check while the earlier ones are still in flight. A success clears
  // the slate, so only failures add up: signing in correctly (several devices,
  // sign-out/in) never locks anyone out.
  const hdrs = await headers();
  const ip =
    (hdrs.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const key = `login:${ip}:${email.toLowerCase()}`;
  const rl = rateLimit(
    key,
    LOGIN_RATE_LIMIT.max,
    LOGIN_RATE_LIMIT.windowMs,
    Date.now(),
  );
  if (!rl.allowed) {
    const mins = Math.ceil(rl.retryAfterSeconds / 60);
    return refuse(tooManyAttempts(mins));
  }

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  // A failure stays counted: the attempt was reserved above.
  if (error) return refuse(loginErrorMessage(error.message) ?? SIGN_IN_FAILED);
  clearRateLimit(key);

  // The Auth server has just vouched for this user: no second round trip to
  // ask it again who signed in.
  let home = homeForRole("coordinator");
  const userId = data.user?.id;
  if (userId) {
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle();
    if (profile?.role) {
      home = homeForRole(profile.role as UserRole);
    } else if (!profileError) {
      // An account with no staff profile: every page would turn it away. Say
      // so here, signed out, rather than leave them on a sign-in page that
      // seems to ignore them. (A failed read just falls through to a home.)
      await supabase.auth.signOut({ scope: "local" });
      return refuse(NO_PROFILE);
    }
  }

  // For the audit log, after the response so a sign-in is never slower for it.
  if (userId) {
    const client = await currentClient();
    after(() => logAuditEvent({ actorId: userId, action: "auth.login", client }));
  }

  revalidatePath("/", "layout");
  redirect(home);
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/login");
}

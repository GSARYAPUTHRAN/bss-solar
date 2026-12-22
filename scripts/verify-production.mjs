/**
 * Read-only checks of the production project. Fails (exit 1) when the public
 * could make themselves an account, before anything else is looked at.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=… NEXT_PUBLIC_SUPABASE_ANON_KEY=… \
 *   DATABASE_URL=… node scripts/verify-production.mjs
 *
 * Without DATABASE_URL only the sign-in settings are checked.
 */
import pg from "pg";
import { checkAuthSettings } from "./auth-settings.mjs";

try {
  await checkAuthSettings(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exit(1);
}
console.log("ok: public sign-up and anonymous sign-ins are off");

if (!process.env.DATABASE_URL) {
  console.log("DATABASE_URL is not set: the tables were not looked at.");
  process.exit(0);
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
});
await client.connect();

const tables = ["profiles", "work_orders", "projects", "service_tickets"];
for (const t of tables) {
  const { rows } = await client.query(`select count(*)::int as n from ${t}`);
  console.log(`${t}: ${rows[0].n}`);
}

const { rows: users } = await client.query(`
  select p.role, p.roles, p.full_name, u.email
  from profiles p
  join auth.users u on u.id = p.id
  order by u.email
`);
console.log("users:", users);

await client.end();

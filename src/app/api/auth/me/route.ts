import { currentSessionUser, isAdminId } from "@/lib/supabase/server";
import { json } from "@/lib/server-data";
import { query } from "@/lib/db/sql";

export async function GET() {
  const u = await currentSessionUser();
  let needsSetup = false;
  if (!u) {
    try {
      const r = await query<{ n: number }>(`select count(*) as n from admins`);
      needsSetup = (r[0]?.n ?? 0) === 0;
    } catch {
      /* قاعدة البيانات غير جاهزة */
    }
  }
  return json({ user: u, is_admin: u ? await isAdminId(u.id) : false, needs_setup: needsSetup });
}

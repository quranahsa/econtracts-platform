import { query } from "@/lib/db/sql";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";

/** يغيّر المستخدم كلمة مروره بنفسه (بعد إدخال الحالية) */
export async function POST(req: Request) {
  const me = await requireAdmin("any");
  if (!me) return errorJson("غير مصرح", 401);
  const b = (await req.json().catch(() => null)) as { current?: string; password?: string } | null;
  const next = String(b?.password ?? "");
  if (next.length < 8) return errorJson("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  const r = await query<{ password_hash: string }>(`select password_hash from admins where user_id = $1`, [me]);
  if (!r[0] || !(await verifyPassword(String(b?.current ?? ""), r[0].password_hash))) return errorJson("كلمة المرور الحالية غير صحيحة", 403);
  await query(`update admins set password_hash = $2 where user_id = $1`, [me, await hashPassword(next)]);
  return json({ ok: true });
}

import { query } from "@/lib/db/sql";
import { hashPassword } from "@/lib/auth/password";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";

/** إدارة حسابات المشرفين */
export async function GET() {
  if (!(await requireAdmin())) return errorJson("غير مصرح", 401);
  const rows = await query(`select user_id as id, email, created_at from admins order by created_at`);
  return json({ admins: rows });
}

export async function POST(req: Request) {
  if (!(await requireAdmin())) return errorJson("غير مصرح", 401);
  const b = (await req.json().catch(() => null)) as { email?: string; password?: string } | null;
  const email = (b?.email ?? "").trim().toLowerCase();
  const password = b?.password ?? "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return errorJson("البريد الإلكتروني غير صحيح");
  if (password.length < 8) return errorJson("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  const rows = await query(
    `insert into admins (email, password_hash) values ($1, $2) on conflict (email) do nothing returning user_id`,
    [email, await hashPassword(password)],
  );
  if (!rows.length) return errorJson("هذا البريد مسجل مسبقاً", 409);
  return json({ ok: true });
}

/** تغيير كلمة مرور مشرف */
export async function PATCH(req: Request) {
  if (!(await requireAdmin())) return errorJson("غير مصرح", 401);
  const b = (await req.json().catch(() => null)) as { id?: string; password?: string } | null;
  if (!b?.id || (b.password ?? "").length < 8) return errorJson("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  await query(`update admins set password_hash = $2 where user_id = $1`, [b.id, await hashPassword(b.password!)]);
  return json({ ok: true });
}

export async function DELETE(req: Request) {
  const me = await requireAdmin();
  if (!me) return errorJson("غير مصرح", 401);
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (id === me) return errorJson("لا يمكنك حذف حسابك الحالي");
  await query(`delete from admins where user_id = $1 and (select count(*) from admins) > 1`, [id]);
  return json({ ok: true });
}

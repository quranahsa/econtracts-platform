import { cookies } from "next/headers";
import { query } from "@/lib/db/sql";
import { hashPassword } from "@/lib/auth/password";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { errorJson, json } from "@/lib/server-data";

/** إنشاء أول مشرف — يعمل فقط عندما لا يوجد أي مشرف في قاعدة البيانات */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { email?: string; password?: string } | null;
  const email = (b?.email ?? "").trim().toLowerCase();
  const password = b?.password ?? "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return errorJson("البريد الإلكتروني غير صحيح");
  if (password.length < 8) return errorJson("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  const hash = await hashPassword(password);
  // الإدراج مشروط بعدم وجود مشرفين، في عبارة واحدة لتجنب السباق
  const rows = await query<{ user_id: string }>(
    `insert into admins (email, password_hash, is_super)
     select $1, $2, true where not exists (select 1 from admins)
     returning user_id`,
    [email, hash],
  );
  if (!rows[0]) return errorJson("تم إعداد المشرف مسبقاً", 409);
  const token = await createSessionToken({ id: rows[0].user_id, email });
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions);
  return json({ ok: true });
}

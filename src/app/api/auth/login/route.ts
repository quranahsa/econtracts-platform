import { cookies } from "next/headers";
import { query } from "@/lib/db/sql";
import { verifyPassword } from "@/lib/auth/password";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { clientIp, errorJson, json } from "@/lib/server-data";

// حد بسيط لمحاولات الدخول لكل IP (في ذاكرة الخادم)
const attempts = new Map<string, { n: number; until: number }>();

export async function POST(req: Request) {
  const ip = clientIp(req) || "?";
  const a = attempts.get(ip);
  if (a && a.n >= 8 && a.until > Date.now()) return errorJson("محاولات كثيرة، حاول بعد دقائق", 429);

  const b = (await req.json().catch(() => null)) as { email?: string; password?: string } | null;
  const email = (b?.email ?? "").trim().toLowerCase();
  const password = b?.password ?? "";
  if (!email || !password) return errorJson("أدخل البريد وكلمة المرور");

  let rows: Array<{ user_id: string; email: string; password_hash: string; is_active: boolean }> = [];
  try {
    rows = await query(`select user_id, email, password_hash, is_active from admins where lower(email) = $1`, [email]);
  } catch (e) {
    return errorJson("تعذر الاتصال بقاعدة البيانات: " + (e as Error).message, 500);
  }
  const u = rows[0];
  if (!u || !(await verifyPassword(password, u.password_hash))) {
    const cur = attempts.get(ip);
    attempts.set(ip, { n: (cur && cur.until > Date.now() ? cur.n : 0) + 1, until: Date.now() + 10 * 60_000 });
    return errorJson("البريد الإلكتروني أو كلمة المرور غير صحيحة", 401);
  }
  attempts.delete(ip);
  if (!u.is_active) return errorJson("هذا الحساب موقوف. راجع مدير المنصة", 403);
  await query(`update admins set last_login_at = now() where user_id = $1`, [u.user_id]);
  const token = await createSessionToken({ id: u.user_id, email: u.email });
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions);
  return json({ ok: true });
}

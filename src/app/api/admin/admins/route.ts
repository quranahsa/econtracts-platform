import { query } from "@/lib/db/sql";
import { hashPassword } from "@/lib/auth/password";
import { normalizePermissions, permissionsForScope } from "@/lib/auth/permissions";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, isUuid, json } from "@/lib/server-data";
import { isGender } from "@/lib/utils";

/** إدارة مستخدمي لوحة التحكم وصلاحياتهم — لمدير كامل الصلاحيات فقط */

const DENIED = "إدارة المستخدمين متاحة لمدير كامل الصلاحيات فقط";
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

interface Body {
  id?: string;
  email?: string;
  password?: string;
  full_name?: string;
  is_super?: boolean;
  is_active?: boolean;
  permissions?: unknown;
  gender_scope?: unknown;
}

export async function GET() {
  if (!(await requireAdmin())) return errorJson(DENIED, 403);
  const rows = await query(
    `select user_id as id, email, full_name, is_super, permissions, gender_scope, is_active, last_login_at, created_at
       from admins order by created_at`,
  );
  return json({ admins: rows });
}

export async function POST(req: Request) {
  if (!(await requireAdmin())) return errorJson(DENIED, 403);
  const b = (await req.json().catch(() => null)) as Body | null;
  const email = String(b?.email ?? "").trim().toLowerCase();
  const password = String(b?.password ?? "");
  const isSuper = b?.is_super === true;
  const scope = !isSuper && isGender(b?.gender_scope) ? b.gender_scope : null;
  const permissions = permissionsForScope(normalizePermissions(b?.permissions), scope);
  if (!EMAIL.test(email)) return errorJson("البريد الإلكتروني غير صحيح");
  if (password.length < 8) return errorJson("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  if (!isSuper && !permissions.length) return errorJson("اختر صلاحية واحدة على الأقل");
  const rows = await query(
    `insert into admins (email, password_hash, full_name, is_super, permissions, gender_scope) values ($1, $2, $3, $4, $5, $6)
     on conflict (email) do nothing returning user_id`,
    [email, await hashPassword(password), String(b?.full_name ?? "").trim().slice(0, 120) || null, isSuper, isSuper ? [] : permissions, scope],
  );
  if (!rows.length) return errorJson("هذا البريد مسجل مسبقاً", 409);
  return json({ ok: true });
}

/** تعديل الاسم أو الصلاحيات أو الإيقاف أو كلمة المرور (يُحدَّث ما أُرسل فقط) */
export async function PATCH(req: Request) {
  const me = await requireAdmin();
  if (!me) return errorJson(DENIED, 403);
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b || !isUuid(b.id)) return errorJson("المستخدم غير محدد");
  const set: string[] = [];
  const params: unknown[] = [b.id];
  const put = (col: string, v: unknown) => {
    params.push(v);
    set.push(`${col} = $${params.length}`);
  };

  if (b.full_name !== undefined) put("full_name", String(b.full_name).trim().slice(0, 120) || null);
  if (b.password !== undefined) {
    if (String(b.password).length < 8) return errorJson("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
    put("password_hash", await hashPassword(String(b.password)));
  }
  if (b.is_super !== undefined || b.permissions !== undefined || b.gender_scope !== undefined) {
    // الصلاحيات والنطاق يُرسلان معاً دائماً، حتى لا يتسع النطاق بطلب ناقص
    if (!b.is_super && (!Array.isArray(b.permissions) || b.gender_scope === undefined)) return errorJson("بيانات الصلاحيات ناقصة، حدّث الصفحة وأعد المحاولة");
    const isSuper = b.is_super === true;
    const scope = !isSuper && isGender(b.gender_scope) ? b.gender_scope : null;
    const permissions = permissionsForScope(normalizePermissions(b.permissions), scope);
    // المدير لا يخفض صلاحيات نفسه، فيبقى للمنصة مدير واحد على الأقل دائماً
    if (b.id === me && !isSuper) return errorJson("لا يمكنك تقليل صلاحيات حسابك الحالي");
    if (!isSuper && !permissions.length) return errorJson("اختر صلاحية واحدة على الأقل");
    put("is_super", isSuper);
    put("permissions", isSuper ? [] : permissions);
    put("gender_scope", scope);
  }
  if (b.is_active !== undefined) {
    if (b.id === me && !b.is_active) return errorJson("لا يمكنك إيقاف حسابك الحالي");
    put("is_active", b.is_active === true);
  }
  if (!set.length) return errorJson("لا يوجد ما يُحدَّث");
  const r = await query(`update admins set ${set.join(", ")} where user_id = $1 returning user_id`, params);
  if (!r.length) return errorJson("المستخدم غير موجود", 404);
  return json({ ok: true });
}

export async function DELETE(req: Request) {
  const me = await requireAdmin();
  if (!me) return errorJson(DENIED, 403);
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!isUuid(id)) return errorJson("المستخدم غير محدد");
  if (id === me) return errorJson("لا يمكنك حذف حسابك الحالي");
  await query(`delete from admins where user_id = $1`, [id]);
  return json({ ok: true });
}

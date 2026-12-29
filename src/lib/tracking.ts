import "server-only";
import type { Gender } from "@/lib/utils";

/**
 * البيانات الناقصة بصيغة SQL (على العرض employee_status).
 * يجب أن تطابق missingFields في utils.ts: أي تعديل هناك يلزمه تعديل هنا.
 */
export const INCOMPLETE_SQL = `(
  coalesce(full_name, '') !~ '^\\s*\\S{2,}(\\s+\\S{2,}){2,}\\s*$'
  or coalesce(phone, '') !~ '^[0-9]{10,15}$'
  or (phone like '966%' and phone !~ '^9665[0-9]{8}$')
  or coalesce(email, '') !~* '^[^\\s@]+@[^\\s@]+[.][a-z]{2,}$'
  or coalesce(national_address, '') !~ '^[A-Z]{4}[0-9]{4}$'
  or role_id is null
)`;

/** شروط فلترة لوحة المتابعة (بحث + وظيفة + حالة) بصيغة SQL مع معاملات */
export function trackingWhere(sp: { q?: string | null; role?: string | null; status?: string | null; scope?: Gender | null }, params: unknown[]): string {
  const conds: string[] = [];
  // نطاق المستخدم (رجال/نساء)
  if (sp.scope) {
    params.push(sp.scope);
    conds.push(`gender = $${params.length}`);
  }
  const q = (sp.q ?? "").trim().slice(0, 100);
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
    // نفس تعبير فهرس trigram (employees_search_trgm_idx) ليُستخدم الفهرس
    conds.push(
      `(full_name || ' ' || national_id || ' ' || coalesce(phone, '') || ' ' || coalesce(email, '')) ilike $${params.length}`,
    );
  }
  const role = sp.role ?? "all";
  if (role === "none") conds.push("role_id is null");
  // كل وظائف التعليم: معلم، معلمة، معلم مساعد ...
  else if (role === "teachers") conds.push("role_name like '%معلم%'");
  else if (role !== "all" && /^[0-9a-f-]{36}$/i.test(role)) {
    params.push(role);
    conds.push(`role_id = $${params.length}`);
  }
  if (sp.status === "signed") conds.push("is_signed");
  if (sp.status === "pending") conds.push("not is_signed");
  if (sp.status === "signed_complete") conds.push(`is_signed and not ${INCOMPLETE_SQL}`);
  if (sp.status === "incomplete") conds.push(INCOMPLETE_SQL);
  if (sp.status === "self") conds.push("source = 'self'");
  return conds.length ? " where " + conds.join(" and ") : "";
}

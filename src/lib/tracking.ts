import "server-only";

/** شروط فلترة لوحة المتابعة (بحث + وظيفة + حالة) بصيغة SQL مع معاملات */
export function trackingWhere(sp: { q?: string | null; role?: string | null; status?: string | null }, params: unknown[]): string {
  const conds: string[] = [];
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
  else if (role !== "all" && /^[0-9a-f-]{36}$/i.test(role)) {
    params.push(role);
    conds.push(`role_id = $${params.length}`);
  }
  if (sp.status === "signed") conds.push("is_signed");
  if (sp.status === "pending") conds.push("not is_signed");
  return conds.length ? " where " + conds.join(" and ") : "";
}

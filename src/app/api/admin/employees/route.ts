import { query } from "@/lib/db/sql";
import { redact } from "@/lib/auth/db-policy";
import { hasPermission } from "@/lib/auth/permissions";
import { currentAccess } from "@/lib/supabase/server";
import { errorJson, isUuid, json, loadContractSettings } from "@/lib/server-data";
import { resolveForEmployee } from "@/lib/custom-variables";
import { isGender, missingFields } from "@/lib/utils";

const PAGE_SIZE = 20;

interface Row {
  id: string;
  full_name: string;
  national_id: string;
  phone: string | null;
  phone2: string | null;
  id_confirmed: boolean;
  email: string | null;
  national_address: string | null;
  role_id: string | null;
  source: string;
  invite_token: string;
  gender: string | null;
  extra: Record<string, string> | null;
}

/** شروط البحث في القائمة، ومعها نطاق المستخدم (رجال/نساء) */
function listWhere(f: { q?: string | null; role?: string | null; unset?: boolean; scope: string | null }, params: unknown[]): string {
  const conds: string[] = [];
  const q = (f.q ?? "").trim().slice(0, 100);
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
    conds.push(`((full_name || ' ' || national_id || ' ' || coalesce(phone, '') || ' ' || coalesce(email, '')) ilike $${params.length}${/\d/.test(q) ? ` or phone2 ilike $${params.length}` : ""})`);
  }
  if (isUuid(f.role)) {
    params.push(f.role);
    conds.push(`role_id = $${params.length}`);
  }
  if (f.unset) conds.push("gender is null");
  if (f.scope) {
    params.push(f.scope);
    conds.push(`gender = $${params.length}`);
  }
  return conds.length ? " where " + conds.join(" and ") : "";
}

/**
 * قائمة الموظفين بصفحات (20 في كل صفحة) مع البحث وفلتر "بيانات ناقصة".
 * فحص النقص يستخدم نفس قواعد التحقق في الواجهة (utils.missingFields)، لذلك يتم في الخادم
 * ويصل المتصفح 20 صفاً فقط بدل القائمة كاملة.
 */
export async function GET(req: Request) {
  const access = await currentAccess();
  const sp = new URL(req.url).searchParams;
  if (!access || !hasPermission(access, sp.get("role_counts") === "1" ? ["employees.view", "roles.view"] : "employees.view"))
    return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    // عدد الموظفين لكل وظيفة (صفحة الوظائف) يُحسب في قاعدة البيانات بدل جلب كل الموظفين
    if (sp.get("role_counts") === "1") {
      const r = await query<{ role_id: string; n: number }>(
        `select role_id, count(*) as n from employees where role_id is not null and ($1::text is null or gender = $1) group by role_id`,
        [access.gender_scope],
      );
      return json({ counts: Object.fromEntries(r.map((x) => [x.role_id, x.n])) });
    }
    const page = Math.max(1, Number(sp.get("page")) || 1);
    const q = (sp.get("q") ?? "").trim().slice(0, 100);
    const onlyIncomplete = sp.get("incomplete") === "1";
    const role = sp.get("role");
    const unset = sp.get("no_gender") === "1";
    const params: unknown[] = [];
    const where = listWhere({ q, role, unset, scope: access.gender_scope }, params);
    const rows = await query<Row>(
      `select id, full_name, national_id, phone, phone2, id_confirmed, email, national_address, role_id, source, invite_token, gender, extra
         from employees${where} order by full_name, id`,
      params,
    );
    const withMissing = rows.map((r) => ({ ...r, missing: missingFields(r) }));
    const incompleteCount = withMissing.filter((r) => r.missing.length).length;
    const list = onlyIncomplete ? withMissing.filter((r) => r.missing.length) : withMissing;
    const [all] = await query<{ n: number; people: number; no_gender: number }>(
      `select count(*) as n, count(distinct national_id) as people, count(*) filter (where gender is null) as no_gender from employees where $1::text is null or gender = $1`,
      [access.gender_scope],
    );
    // من تنقصه قيمة متغير في عقد وظيفته لا يستطيع التوقيع
    const shown = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const counts = new Map(
      (
        await query<{ national_id: string; n: number }>(`select national_id, count(*) as n from employees where national_id = any($1) group by national_id`, [
          shown.map((r) => r.national_id),
        ])
      ).map((x) => [x.national_id, x.n]),
    );
    const [settings, templates] = await Promise.all([
      loadContractSettings(),
      query<{ role_id: string; body_html: string }>(`select role_id, body_html from contract_templates where mode = 'editor' and role_id = any($1::uuid[])`, [
        [...new Set(shown.map((r) => r.role_id).filter(Boolean))],
      ]),
    ]);
    const bodyOf = new Map(templates.map((t) => [t.role_id, t.body_html]));
    const withVars = shown.map((r) => ({
      ...r,
      records: counts.get(r.national_id) ?? 1,
      missing_vars: resolveForEmployee(bodyOf.get(r.role_id ?? "") ?? "", settings.contract_variables, r.extra).missing,
    }));
    return json({
      rows: redact(access, withVars),
      total: list.length,
      total_all: all?.n ?? 0,
      people: all?.people ?? 0,
      no_gender: all?.no_gender ?? 0,
      incomplete: incompleteCount,
      page,
      page_size: PAGE_SIZE,
    });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

/**
 * تحديد الجنس لمن لم يُحدَّد جنسه: موظف واحد (id) أو كل نتائج البحث الحالية (q و role).
 * لا يغيّر جنس من سبق تحديده، ومتاح لمن نطاقه الجميع فقط.
 */
export async function PATCH(req: Request) {
  const access = await currentAccess();
  if (!access || !hasPermission(access, "employees.edit") || access.gender_scope)
    return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const b = (await req.json().catch(() => ({}))) as { id?: string; q?: string; role?: string; gender?: unknown };
    if (!isGender(b.gender)) return errorJson("حدد ذكر أو أنثى");
    if (b.id !== undefined && !isUuid(b.id)) return errorJson("الموظف غير محدد");
    const params: unknown[] = [b.gender];
    let where: string;
    if (b.id) {
      params.push(b.id);
      where = " where id = $2 and gender is null";
    } else where = listWhere({ q: b.q, role: b.role, unset: true, scope: null }, params);
    const r = await query(`update employees set gender = $1${where} returning id`, params);
    return json({ ok: true, updated: r.length });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

import { query } from "@/lib/db/sql";
import { redact } from "@/lib/auth/db-policy";
import { hasPermission } from "@/lib/auth/permissions";
import { currentAccess } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";
import { missingFields } from "@/lib/utils";

const PAGE_SIZE = 20;

interface Row {
  id: string;
  full_name: string;
  national_id: string;
  phone: string | null;
  email: string | null;
  national_address: string | null;
  role_id: string | null;
  source: string;
  invite_token: string;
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
        `select role_id, count(*) as n from employees where role_id is not null group by role_id`,
      );
      return json({ counts: Object.fromEntries(r.map((x) => [x.role_id, x.n])) });
    }
    const page = Math.max(1, Number(sp.get("page")) || 1);
    const q = (sp.get("q") ?? "").trim().slice(0, 100);
    const onlyIncomplete = sp.get("incomplete") === "1";
    const params: unknown[] = [];
    let where = "";
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
      where = ` where (full_name || ' ' || national_id || ' ' || coalesce(phone, '') || ' ' || coalesce(email, '')) ilike $1`;
    }
    const rows = await query<Row>(
      `select id, full_name, national_id, phone, email, national_address, role_id, source, invite_token
         from employees${where} order by full_name, id`,
      params,
    );
    const withMissing = rows.map((r) => ({ ...r, missing: missingFields(r) }));
    const incompleteCount = withMissing.filter((r) => r.missing.length).length;
    const list = onlyIncomplete ? withMissing.filter((r) => r.missing.length) : withMissing;
    const totalAll = q ? (await query<{ n: number }>(`select count(*) as n from employees`))[0]?.n ?? 0 : rows.length;
    return json({
      rows: redact(access, list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)),
      total: list.length,
      total_all: totalAll,
      incomplete: incompleteCount,
      page,
      page_size: PAGE_SIZE,
    });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

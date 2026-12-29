import { query } from "@/lib/db/sql";
import { redact } from "@/lib/auth/db-policy";
import { hasPermission } from "@/lib/auth/permissions";
import { currentAccess } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";
import { trackingWhere } from "@/lib/tracking";
import { missingFields } from "@/lib/utils";
import type { EmployeeStatusRow } from "@/lib/types";

const PAGE_SIZE = 20;
const COLUMNS =
  "id, full_name, national_id, phone, email, role_id, role_name, invite_token, reminders_sent, last_reminded_at, signed_at, pdf_path, image_path, file_name, is_signed, national_address, source, approval_status, gender";

const withMissing = (rows: EmployeeStatusRow[]) => rows.map((r) => ({ ...r, missing: missingFields(r) }));

/**
 * لوحة المتابعة: الإحصائيات تُحسب في قاعدة البيانات (GROUP BY)،
 * والجدول يُجلب 20 صفاً فقط في كل مرة (Pagination) مع البحث والفلترة في الخادم.
 * ?export=1 يعيد كل الصفوف المطابقة (لتصدير Excel فقط، حتى 50 ألف صف).
 */
export async function GET(req: Request) {
  const access = await currentAccess();
  const sp = new URL(req.url).searchParams;
  if (!access || !hasPermission(access, sp.get("export") === "1" ? ["tracking.export", "report.view"] : "tracking.view"))
    return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const params: unknown[] = [];
    const where = trackingWhere({ q: sp.get("q"), role: sp.get("role"), status: sp.get("status"), scope: access.gender_scope }, params);

    if (sp.get("export") === "1") {
      const rows = await query<EmployeeStatusRow>(
        `select ${COLUMNS} from employee_status${where} order by full_name, id limit 50000`,
        params,
      );
      return json({ rows: redact(access, withMissing(rows)) });
    }

    const page = Math.max(1, Math.min(100000, Number(sp.get("page")) || 1));
    const [rows, total, stats] = await Promise.all([
      query<EmployeeStatusRow>(
        `select ${COLUMNS} from employee_status${where} order by full_name, id limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`,
        params,
      ),
      query<{ n: number; pending: number }>(
        `select count(*) as n, count(*) filter (where not is_signed and phone is not null) as pending from employee_status${where}`,
        params,
      ),
      sp.get("stats") === "0"
        ? Promise.resolve(null)
        : query<{ role_id: string | null; name: string | null; total: number; signed: number }>(
            `select role_id, max(role_name) as name, count(*) as total, count(*) filter (where is_signed) as signed
               from employee_status where $1::text is null or gender = $1 group by role_id order by max(role_name) nulls last`,
            [access.gender_scope],
          ),
    ]);
    return json({
      rows: redact(access, withMissing(rows)),
      total: total[0]?.n ?? 0,
      pending_with_phone: total[0]?.pending ?? 0,
      page,
      page_size: PAGE_SIZE,
      stats: stats && {
        total: stats.reduce((a, r) => a + r.total, 0),
        signed: stats.reduce((a, r) => a + r.signed, 0),
        by_role: stats.map((r) => ({ name: r.name ?? "بدون وظيفة", total: r.total, signed: r.signed })),
      },
    });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

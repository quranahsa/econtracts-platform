import { query } from "@/lib/db/sql";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";

/**
 * بديل خفيف للتحديث اللحظي: بصمة صغيرة لكل جدول (عدد الصفوف + آخر رقم تعديل xmin).
 * صفحات المتابعة تسأل عنها كل 15 ثانية، ولا تعيد تحميل البيانات إلا إذا تغيّرت البصمة.
 */
const ALLOWED = new Set(["contracts", "employees", "edit_requests"]);

export async function GET(req: Request) {
  if (!(await requireAdmin("any"))) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  const tables = (new URL(req.url).searchParams.get("t") ?? "")
    .split(",")
    .filter((t) => ALLOWED.has(t))
    .sort();
  if (!tables.length) return json({ v: "" });
  try {
    const sql = tables
      .map((t) => `select '${t}' as t, count(*)::text || ':' || coalesce(max(xmin::text::bigint), 0)::text as v from public.${t}`)
      .join(" union all ");
    const rows = await query<{ t: string; v: string }>(sql);
    return json({ v: rows.map((r) => `${r.t}=${r.v}`).join(";") });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

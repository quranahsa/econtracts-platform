import { executePlan } from "@/lib/db/sql";
import type { QueryPlan } from "@/lib/db/query";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";

/** تنفيذ استعلامات لوحة التحكم (للمشرفين فقط — بديل RLS) */
export async function POST(req: Request) {
  if (!(await requireAdmin())) return errorJson("غير مصرح", 401);
  let plan: QueryPlan;
  try {
    plan = (await req.json()) as QueryPlan;
  } catch {
    return errorJson("طلب غير صالح");
  }
  if (!plan || typeof plan.table !== "string" || !Array.isArray(plan.filters) || !Array.isArray(plan.order)) {
    return errorJson("طلب غير صالح");
  }
  // حد أعلى لعدد الصفوف في الطلب الواحد من المتصفح (الصفحات تجلب على دفعات أو 20 صفاً)
  if (plan.action === "select" && !plan.head && (plan.limit == null || plan.limit > 1000)) plan.limit = 1000;
  return json(await executePlan(plan));
}

import { executePlan } from "@/lib/db/sql";
import type { QueryPlan } from "@/lib/db/query";
import { planAllowed, redactResult } from "@/lib/auth/db-policy";
import { currentAccess } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";

/** تنفيذ استعلامات لوحة التحكم حسب صلاحيات المستخدم (بديل RLS) — القواعد في lib/auth/db-policy.ts */
export async function POST(req: Request) {
  const access = await currentAccess();
  if (!access) return errorJson("غير مصرح", 401);
  let plan: QueryPlan;
  try {
    plan = (await req.json()) as QueryPlan;
  } catch {
    return errorJson("طلب غير صالح");
  }
  if (!plan || typeof plan.table !== "string" || !Array.isArray(plan.filters) || !Array.isArray(plan.order)) {
    return errorJson("طلب غير صالح");
  }
  let allowed = false;
  try {
    allowed = planAllowed(access, plan);
  } catch {
    /* خطة غير صالحة */
  }
  if (!allowed) return errorJson("ليس لديك صلاحية لهذا الإجراء", 403);
  // حد أعلى لعدد الصفوف في الطلب الواحد من المتصفح (الصفحات تجلب على دفعات أو 20 صفاً)
  if (plan.action === "select" && !plan.head && (plan.limit == null || plan.limit > 1000)) plan.limit = 1000;
  return json(redactResult(access, await executePlan(plan, access.gender_scope)));
}

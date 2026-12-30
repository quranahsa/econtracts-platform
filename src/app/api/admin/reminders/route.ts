import { query } from "@/lib/db/sql";
import { enqueueMany } from "@/lib/jobs";
import { hasPermission } from "@/lib/auth/permissions";
import { currentAccess } from "@/lib/supabase/server";
import { baseUrl, errorJson, json, loadSettings } from "@/lib/server-data";
import { trackingWhere } from "@/lib/tracking";

/**
 * التذكير الجماعي: بدل أن يرسل المتصفح مئات الطلبات واحداً تلو الآخر (ويجب أن تبقى الصفحة مفتوحة)،
 * تُضاف المهام إلى الطابور وتُرسل في الخلفية بمعدل رسالة كل ثانية مع إعادة المحاولة عند الفشل.
 */
export async function POST(req: Request) {
  const access = await currentAccess();
  if (!access || !hasPermission(access, "messages.send")) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const b = (await req.json().catch(() => ({}))) as { q?: string; role?: string; status?: string };
    const settings = await loadSettings();
    if (!settings.whatsapp_enabled || !settings.whatsapp_endpoint) return errorJson("بوابة واتساب غير مفعلة");
    const params: unknown[] = [];
    const where = trackingWhere({ q: b.q, role: b.role, status: b.status, scope: access.gender_scope }, params);
    // من له أكثر من عقد لم يوقّعه تصله رسالة واحدة، ورابطها يفتح كل عقوده
    // نفس فلتر الصفحة، مع قصر التذكير دائماً على من لم يوقّع وله رقم جوال
    const rows = await query<{ id: string }>(
      `select id from (select distinct on (national_id) id, full_name from employee_status${where ? `${where} and` : " where"} not is_signed and phone is not null order by national_id, created_at, id) p order by full_name limit 20000`,
      params,
    );
    const base = baseUrl(req, settings);
    const n = await enqueueMany(
      "whatsapp_reminder",
      rows.map((r) => ({ employee_id: r.id, base_url: base })),
      Number(process.env.WHATSAPP_BULK_SPACING_S ?? 1),
    );
    return json({ ok: true, queued: n });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

import { query } from "@/lib/db/sql";
import { errorJson, isUuid, json } from "@/lib/server-data";
import { currentAccess } from "@/lib/supabase/server";
import { hasPermission } from "@/lib/auth/permissions";
import { deleteObjects } from "@/lib/storage/server";
import { BUCKET_LICENSE, LICENSE_STATUS } from "@/lib/license";

/** تغيير حالة طلب الرخصة المهنية وملاحظته، أو حذفه مع مرفقاته (ضمن نطاق المستخدم: رجال/نساء) */
export async function POST(req: Request) {
  const a = await currentAccess();
  if (!hasPermission(a, "license.manage")) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  const b = (await req.json().catch(() => ({}))) as { action?: string; id?: string; status?: string; admin_note?: string };
  if (!isUuid(b.id)) return errorJson("الطلب غير محدد");
  const scope = a!.gender_scope;
  try {
    if (b.action === "update") {
      if (!b.status || !Object.hasOwn(LICENSE_STATUS, b.status)) return errorJson("الحالة غير صحيحة");
      const r = await query(
        `update license_applications set status = $2, admin_note = $3, decided_by = $4, updated_at = now()
          where id = $1 and ($5::text is null or gender = $5) returning id`,
        [b.id, b.status, (b.admin_note ?? "").trim().slice(0, 1000) || null, a!.id, scope],
      );
      return r.length ? json({ ok: true }) : errorJson("الطلب غير موجود", 404);
    }
    if (b.action === "delete") {
      const r = await query<{ files: Record<string, string> }>(
        `delete from license_applications where id = $1 and ($2::text is null or gender = $2) returning files`,
        [b.id, scope],
      );
      if (!r[0]) return errorJson("الطلب غير موجود", 404);
      await deleteObjects(BUCKET_LICENSE, Object.values(r[0].files));
      return json({ ok: true });
    }
    return errorJson("إجراء غير معروف");
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return errorJson("لهذه الهوية طلب آخر قيد المعالجة", 409);
    return errorJson((e as Error).message, 500);
  }
}

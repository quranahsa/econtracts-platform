import { randomBytes } from "node:crypto";
import { query } from "@/lib/db/sql";
import { readDataUrl, restyledTemplate, type RegenPayload } from "@/lib/edit-apply";
import { restyleTargets, restyleVersion } from "@/lib/restyle";
import { errorJson, isUuid, json, loadContractSettings } from "@/lib/server-data";
import { deleteObjects, objectExists } from "@/lib/storage/server";
import { currentAccess, getServiceSupabase, requireAdmin } from "@/lib/supabase/server";
import { BUCKET_SIGNED, type ContractTemplate } from "@/lib/types";

/**
 * تطبيق الشكل الحالي (الكليشة والتنسيق) على العقود الموقّعة:
 *  - GET: العقود التي ما زالت بشكل سابق
 *  - prepare: ما يلزم متصفح المشرف لإعادة إصدار عقد واحد + روابط الرفع
 *  - finish: بعد الرفع: اعتماد الملف الجديد مع حفظ الملف الموقّع الأصلي
 */

// ملفات العقود تتغير، ومنها ما يحمل توقيع الجمعية: تلزم الصلاحيتان
const allowed = async () => ((await requireAdmin("archive.edit")) ? requireAdmin("requests.decide") : null);
const DENIED = "انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء";

export async function GET() {
  if (!(await allowed())) return errorJson(DENIED, 403);
  try {
    const access = await currentAccess();
    const { targets, total, unsupported } = await restyleTargets(await loadContractSettings(), { scope: access?.gender_scope });
    return json({
      total,
      unsupported,
      items: targets.map(({ row, textChanged }) => ({ id: row.id, name: row.full_name, text_changed: textChanged })),
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}

export async function POST(req: Request) {
  const adminId = await allowed();
  if (!adminId) return errorJson(DENIED, 403);
  try {
    const b = (await req.json().catch(() => ({}))) as { action?: "prepare" | "finish"; id?: string; key?: string; version?: string };
    if (!isUuid(b.id) || (b.action !== "prepare" && b.action !== "finish")) return errorJson("طلب غير صحيح");
    const access = await currentAccess();
    const settings = await loadContractSettings();
    const { targets, total } = await restyleTargets(settings, { scope: access?.gender_scope, id: b.id });
    if (!total) return errorJson("العقد غير موجود", 404);
    const target = targets[0];
    // حُدّث في نافذة أخرى
    if (!target) return json({ done: true });
    const { row, look } = target;

    // أول تحديث يُصدر ملفاً جديداً ويبقى الموقّع محفوظاً، وما بعده يحلّ محل المُحدَّث
    const base = row.pdf_path.replace(/\.pdf$/, "");
    const pathsFor = (key: string) =>
      row.signed_pdf_path ? { pdf: row.pdf_path, image: row.image_path } : { pdf: `${base}-r${key}.pdf`, image: `${base}-r${key}.jpg` };

    if (b.action === "prepare") {
      const sb = getServiceSupabase();
      const [t] = await query<ContractTemplate>(`select * from contract_templates where id = $1`, [row.template_id]);
      if (!t) return errorJson("قالب العقد غير موجود", 404);
      const [signature, assocSignature, stamp] = await Promise.all(
        [row.signature_path, row.assoc_signature_path, row.assoc_stamp_path].map((p) => (p ? readDataUrl(sb, p) : null)),
      );
      // لا يُعاد إصدار عقد ناقص التوقيع أو الختم
      if (!signature) return errorJson("تعذر قراءة توقيع الموظف");
      if (row.assoc_signed_at && (!assocSignature || (row.assoc_stamp_path && !stamp))) return errorJson("تعذر قراءة توقيع الجمعية أو ختمها");
      const key = randomBytes(6).toString("hex");
      const paths = pathsFor(key);
      const uploads = {} as RegenPayload["uploads"];
      for (const k of ["pdf", "image"] as const) {
        const { data: u, error } = await sb.storage.from(BUCKET_SIGNED).createSignedUploadUrl(paths[k], { upsert: true });
        if (error || !u) return errorJson("تعذر تجهيز رفع العقد", 500);
        uploads[k] = { path: paths[k], token: u.token };
      }
      const regen: RegenPayload = {
        template: restyledTemplate(t, settings, row.snap?.variables ?? [], look),
        signature_data_url: signature,
        signed_at: row.signed_at,
        year: row.contract_year,
        role_name: row.role_name,
        national_id: row.national_id,
        national_address: row.national_address,
        association:
          row.assoc_signed_at && assocSignature
            ? { name: row.assoc_name ?? "", title: row.assoc_title ?? "", signature_data_url: assocSignature, stamp_data_url: stamp, signed_at: row.assoc_signed_at }
            : null,
        uploads,
        bucket: BUCKET_SIGNED,
      };
      return json({ key, version: restyleVersion(target), regen, data: { full_name: row.full_name, phone: row.phone, email: row.email } });
    }

    // finish
    if (!/^[0-9a-f]{12}$/.test(b.key ?? "")) return errorJson("طلب غير صحيح");
    const paths = pathsFor(b.key!);
    const changed = async () => {
      if (!row.signed_pdf_path) await deleteObjects(BUCKET_SIGNED, [paths.pdf, paths.image]).catch(() => undefined);
      return errorJson("تغيّر العقد أو شكله أثناء التحديث، أعد المحاولة", 409);
    };
    if (b.version !== restyleVersion(target)) return changed();
    const uploaded = await Promise.all([objectExists(BUCKET_SIGNED, paths.pdf), objectExists(BUCKET_SIGNED, paths.image)]);
    if (!uploaded.every(Boolean)) return errorJson("لم يكتمل رفع ملف العقد، أعد المحاولة");
    const done = await query(
      `update contracts set
              template_snapshot = template_snapshot || jsonb_build_object('restyled', $2::jsonb),
              signed_pdf_path = coalesce(signed_pdf_path, pdf_path), signed_image_path = coalesce(signed_image_path, image_path),
              pdf_path = $3, image_path = $4
        where id = $1 and status = 'signed' and pdf_path = $5 and full_name = $6 and phone = $7 and approval_status = $8
          and (assoc_signed_at is null) = $9
        returning id`,
      [
        row.id, JSON.stringify({ ...look, at: new Date().toISOString(), by: adminId }), paths.pdf, paths.image,
        row.pdf_path, row.full_name, row.phone, row.approval_status, !row.assoc_signed_at,
      ],
    );
    return done.length ? json({ ok: true }) : changed();
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}

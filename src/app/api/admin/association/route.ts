import { randomBytes } from "node:crypto";
import { query } from "@/lib/db/sql";
import { loadRegenSource, readDataUrl } from "@/lib/edit-apply";
import { contractLinks, notifyEmployee } from "@/lib/notify";
import { baseUrl, errorJson, isUuid, json, loadSettings, logoUrl, sha256 } from "@/lib/server-data";
import { invalidateTable } from "@/lib/cache";
import { deleteObjects, objectExists, putObject } from "@/lib/storage/server";
import { employeeInScope, getServiceSupabase, requireAdmin } from "@/lib/supabase/server";
import { BUCKET_SIGNED, type AssociationSignatory, type TemplateSnapshot } from "@/lib/types";
import { fillVariables, normalizeName } from "@/lib/utils";
import { messageVars } from "@/lib/whatsapp";

/**
 * توقيع الجمعية (الطرف الأول):
 *  - GET: بيانات الموقّع الافتراضي (تُعبّأ في نافذة الاعتماد)
 *  - save: حفظ الموقّع الافتراضي من الإعدادات
 *  - save_stamp: حفظ ختم الجمعية أو حذفه
 *  - prepare: ما يلزم متصفح المشرف لإصدار ملف العقد بتوقيع الجمعية + روابط الرفع
 *  - finish: بعد الرفع: اعتماد العقد وتسجيل بيانات الموقّع، ثم إرسال النسخة للموظف
 */

interface Row {
  name: string;
  title: string;
  signature_path: string | null;
  stamp_path: string | null;
}

const MAX_SIGNATURE = 2 * 1024 * 1024;

/** صورة PNG مرسلة كنص. تُرجع null إن لم تُرسل، أو رسالة خطأ */
function decodePng(url: string | null | undefined, what: string): Buffer | string | null {
  if (!url) return null;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(url));
  const png = m ? Buffer.from(m[1], "base64") : null;
  if (!png || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return `صورة ${what} غير صالحة`;
  if (png.length > MAX_SIGNATURE) return `حجم صورة ${what} كبير جداً`;
  return png;
}

function cleanRepresentative(raw: Partial<AssociationSignatory> | undefined): string | { name: string; title: string } {
  const name = normalizeName(String(raw?.name ?? "")).slice(0, 120);
  const title = String(raw?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) return "اكتب اسم موقّع الجمعية";
  if (!title) return "اكتب المسمى الوظيفي لموقّع الجمعية";
  return { name, title };
}

/** تنظيف بيانات الموقّع. تُرجع رسالة خطأ أو البيانات مع محتوى صورة التوقيع */
function cleanSignatory(raw: Partial<AssociationSignatory> | undefined): string | { name: string; title: string; png: Buffer } {
  const who = cleanRepresentative(raw);
  if (typeof who === "string") return who;
  const png = decodePng(raw?.signature_data_url, "التوقيع");
  if (!png) return "أضف توقيع الجمعية واحفظه أولاً";
  if (typeof png === "string") return png;
  return { ...who, png };
}

/** بصمة بيانات العقد: إن تغيّرت بين التجهيز والاعتماد فالملف المُصدَر قديم */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fingerprint = (c: any) =>
  sha256(
    JSON.stringify([c.full_name, c.national_id, c.phone, c.email, c.national_address, c.signed_at, c.approval_status, c.pdf_path]),
  );

export async function GET() {
  const full = await requireAdmin(["requests.decide", "settings.manage"]);
  // محرر العقود يحتاج الاسم والوظيفة للمعاينة، لا صورة التوقيع
  if (!full && !(await requireAdmin("roles.view"))) return errorJson("ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const [r] = await query<Row>(`select name, title, signature_path, stamp_path from association_signatory where id = 1`);
    return json({
      name: r?.name ?? "",
      title: r?.title ?? "",
      signature_data_url: full && r?.signature_path ? await readDataUrl(getServiceSupabase(), r.signature_path) : null,
      stamp_data_url: full && r?.stamp_path ? await readDataUrl(getServiceSupabase(), r.stamp_path) : null,
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}

export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as {
      action?: "save" | "save_stamp" | "prepare" | "finish";
      contract_id?: string;
      association?: Partial<AssociationSignatory>;
      signed_at?: string;
      version?: string;
      key?: string;
      send?: boolean;
      force_manual?: boolean;
    };
    const adminId = await requireAdmin(b.action === "save" || b.action === "save_stamp" ? "settings.manage" : "requests.decide");
    if (!adminId) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);

    if (b.action === "save") {
      // الاسم والوظيفة يُحفظان ولو لم يُضف التوقيع بعد، ليظهرا في خاتمة العقود
      if (!b.association?.signature_data_url) {
        const who = cleanRepresentative(b.association);
        if (typeof who === "string") return errorJson(who);
        await query(
          `insert into association_signatory (id, name, title) values (1, $1, $2)
           on conflict (id) do update set name = excluded.name, title = excluded.title, updated_at = now()`,
          [who.name, who.title],
        );
        invalidateTable("association_signatory");
        return json({ ok: true });
      }
      const a = cleanSignatory(b.association);
      if (typeof a === "string") return errorJson(a);
      const [prev] = await query<Row>(`select name, title, signature_path from association_signatory where id = 1`);
      const path = `association/${randomBytes(16).toString("hex")}.png`;
      await putObject(BUCKET_SIGNED, path, new Uint8Array(a.png), "image/png");
      await query(
        `insert into association_signatory (id, name, title, signature_path) values (1, $1, $2, $3)
         on conflict (id) do update set name = excluded.name, title = excluded.title, signature_path = excluded.signature_path, updated_at = now()`,
        [a.name, a.title, path],
      );
      invalidateTable("association_signatory");
      if (prev?.signature_path) await deleteObjects(BUCKET_SIGNED, [prev.signature_path]).catch(() => undefined);
      return json({ ok: true });
    }

    if (b.action === "save_stamp") {
      const png = decodePng(b.association?.stamp_data_url, "الختم");
      if (typeof png === "string") return errorJson(png);
      const [prev] = await query<Row>(`select stamp_path from association_signatory where id = 1`);
      const path = png ? `association/stamp-${randomBytes(16).toString("hex")}.png` : null;
      if (png && path) await putObject(BUCKET_SIGNED, path, new Uint8Array(png), "image/png");
      await query(
        `insert into association_signatory (id, stamp_path) values (1, $1)
         on conflict (id) do update set stamp_path = excluded.stamp_path, updated_at = now()`,
        [path],
      );
      if (prev?.stamp_path) await deleteObjects(BUCKET_SIGNED, [prev.stamp_path]).catch(() => undefined);
      return json({ ok: true });
    }

    if (b.action !== "prepare" && b.action !== "finish") return errorJson("إجراء غير معروف");
    if (!isUuid(b.contract_id)) return errorJson("العقد غير محدد");
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const { data: c } = await sb.from("contracts").select("*").eq("id", b.contract_id).maybeSingle();
    if (!c) return errorJson("العقد غير موجود", 404);
    if (!(await employeeInScope(c.employee_id))) return errorJson("ليس لديك صلاحية لبيانات هذا الموظف", 403);
    if (c.status !== "signed" || !c.pdf_path || !c.image_path) return errorJson("لم يكتمل توقيع الموظف على هذا العقد");
    if (c.assoc_signed_at) return errorJson("وقّعت الجمعية هذا العقد مسبقاً");

    // ملف جديد في كل مرة: تبقى نسخة الموظف الأصلية محفوظة، ولا تنكسر الروابط المرسلة سابقاً
    const base = String(c.pdf_path).replace(/\.pdf$/, "");
    const pathsFor = (key: string) => ({
      pdf: `${base}-a${key}.pdf`,
      image: `${base}-a${key}.jpg`,
      signature: `${base}-a${key}-assoc-signature.png`,
      stamp: `${base}-a${key}-assoc-stamp.png`,
    });

    if (b.action === "prepare") {
      const key = randomBytes(6).toString("hex");
      const paths = pathsFor(key);
      const store = sb.storage.from(BUCKET_SIGNED);
      const uploads: Record<string, { path: string; token: string }> = {};
      for (const k of ["pdf", "image"] as const) {
        const { data: u, error } = await store.createSignedUploadUrl(paths[k], { upsert: true });
        if (error || !u) return errorJson("تعذر تجهيز رفع العقد", 500);
        uploads[k] = { path: paths[k], token: u.token };
      }
      const source = await loadRegenSource(sb, settings, c);
      let original: { pdf: string; image: string } | null = null;
      if (!source) {
        // تغيّر القالب بعد التوقيع: نُبقي الملف الموقّع كما هو ونضيف إليه صفحة الاعتماد
        const [pdf, image] = await Promise.all([store.createSignedUrl(c.pdf_path, 600), store.createSignedUrl(c.image_path, 600)]);
        if (!pdf.data || !image.data) return errorJson("تعذر قراءة ملف العقد", 500);
        // من نطاق المنصة نفسه، أياً كان الرابط العام في الإعدادات
        const local = (u: string) => u.slice(u.indexOf("/api/storage/"));
        original = { pdf: local(pdf.data.signedUrl), image: local(image.data.signedUrl) };
      }
      const snap = c.template_snapshot as TemplateSnapshot | null;
      return json({
        key,
        version: fingerprint(c),
        bucket: BUCKET_SIGNED,
        uploads,
        template: source?.template ?? null,
        signature_data_url: source?.signature_data_url ?? null,
        original,
        logo_url: logoUrl(settings),
        letterhead: snap?.restyled ? snap.restyled.letterhead : (snap?.letterhead ?? null),
        contract: {
          full_name: c.full_name,
          national_id: c.national_id,
          phone: c.phone,
          email: c.email,
          national_address: c.national_address,
          role_name: c.role_name,
          year: c.contract_year,
          signed_at: c.signed_at,
        },
      });
    }

    // finish
    const a = cleanSignatory(b.association);
    if (typeof a === "string") return errorJson(a);
    const stamp = decodePng(b.association?.stamp_data_url, "الختم");
    if (typeof stamp === "string") return errorJson(stamp);
    if (!/^[0-9a-f]{12}$/.test(b.key ?? "")) return errorJson("طلب غير صحيح");
    if (b.version !== fingerprint(c)) return errorJson("تغيّرت بيانات العقد أثناء الاعتماد، أعد المحاولة", 409);
    // التاريخ المطبوع في العقد هو نفسه المسجل (ضمن ساعة من الآن)
    const signedAt = new Date(b.signed_at ?? "");
    if (!(Math.abs(Date.now() - signedAt.getTime()) < 3600_000)) return errorJson("وقت الجهاز غير صحيح، اضبطه ثم أعد المحاولة");
    const paths = pathsFor(b.key!);
    const uploaded = await Promise.all([objectExists(BUCKET_SIGNED, paths.pdf), objectExists(BUCKET_SIGNED, paths.image)]);
    if (!uploaded.every(Boolean)) return errorJson("لم يكتمل رفع ملف العقد، أعد المحاولة");
    await putObject(BUCKET_SIGNED, paths.signature, new Uint8Array(a.png), "image/png");
    if (stamp) await putObject(BUCKET_SIGNED, paths.stamp, new Uint8Array(stamp), "image/png");
    const done = await query(
      `update contracts set approval_status = 'approved', assoc_name = $2, assoc_title = $3, assoc_signature_path = $4,
              assoc_signed_at = $5, assoc_signed_by = $6, original_pdf_path = pdf_path, original_image_path = image_path,
              pdf_path = $7, image_path = $8, assoc_stamp_path = $13
        where id = $1 and assoc_signed_at is null and status = 'signed'
          and approval_status = $9 and pdf_path = $10 and full_name = $11 and phone = $12
        returning id`,
      [
        c.id, a.name, a.title, paths.signature, signedAt.toISOString(), adminId, paths.pdf, paths.image,
        c.approval_status, c.pdf_path, c.full_name, c.phone, stamp ? paths.stamp : null,
      ],
    );
    if (!done.length) return errorJson("تغيّر العقد أثناء الاعتماد، حدّث الصفحة وأعد المحاولة", 409);

    if (b.send === false) return json({ ok: true, channel: "api", status: "skipped" });
    const media = await contractLinks(sb, { pdf_path: paths.pdf, image_path: paths.image, file_name: c.file_name });
    const message = fillVariables(
      settings.whatsapp_contract_message,
      messageVars({
        name: c.full_name,
        orgName: settings.org_name,
        role: c.role_name,
        year: c.contract_year,
        contractUrl: media.pdf ?? "",
        signUrl: `${baseUrl(req, settings)}/sign`,
      }),
      false,
    );
    const wa = await notifyEmployee(sb, settings, {
      employeeId: c.employee_id,
      contractId: c.id,
      phone: c.phone,
      message,
      name: c.full_name,
      media,
      forceManual: Boolean(b.force_manual),
    });
    await sb
      .from("contracts")
      .update({ whatsapp_status: wa.status, whatsapp_error: wa.error?.slice(0, 500) ?? null })
      .eq("id", c.id);
    return json(wa);
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}

import { randomUUID } from "node:crypto";
import { query } from "@/lib/db/sql";
import { clientIp, errorJson, json, loadSettings } from "@/lib/server-data";
import { deleteObjects, putObject } from "@/lib/storage/server";
import { BUCKET_LICENSE, MAX_LICENSE_FILE, parseLicense, requiredFiles, type LicenseInput } from "@/lib/license";

const MAX_BODY = 35 * 1024 * 1024;

// حد بسيط لعدد الطلبات من كل IP في الساعة (في ذاكرة الخادم)، يتسع لعدة متقدمين من شبكة واحدة
const HOUR = 60 * 60_000;
const recent = new Map<string, { n: number; until: number }>();
function tooMany(ip: string): boolean {
  const now = Date.now();
  if (recent.size > 5000) for (const [k, v] of recent) if (v.until < now) recent.delete(k);
  const cur = recent.get(ip);
  if (!cur || cur.until < now) {
    recent.set(ip, { n: 1, until: now + HOUR });
    return false;
  }
  return ++cur.n > 60;
}

/** نوع الملف من محتواه لا من اسمه */
function sniff(b: Uint8Array): { ext: string; type: string } | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return { ext: "png", type: "image/png" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: "webp", type: "image/webp" };
  if (ascii(0, 5) === "%PDF-") return { ext: "pdf", type: "application/pdf" };
  return null;
}

/** استقبال طلب الرخصة المهنية: البيانات (data) والمرفقات في طلب واحد */
export async function POST(req: Request) {
  const saved: string[] = [];
  try {
    if (tooMany(clientIp(req) || "?")) return errorJson("محاولات كثيرة، حاول بعد ساعة", 429);
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return errorJson("حجم المرفقات كبير جداً", 413);
    const form = await req.formData().catch(() => null);
    if (!form) return errorJson("طلب غير صالح");
    let input: LicenseInput;
    try {
      input = JSON.parse(String(form.get("data") ?? ""));
    } catch {
      return errorJson("طلب غير صالح");
    }
    if (!input || typeof input !== "object") return errorJson("طلب غير صالح");
    if (form.get("consent") !== "1") return errorJson("يرجى الإقرار بصحة البيانات");

    const settings = await loadSettings();
    const { data, errors } = parseLicense(input, { strictId: settings.strict_id_validation, countryCode: settings.default_country_code });

    const id = randomUUID();
    const files: Record<string, string> = {};
    const uploads: Array<{ path: string; body: Uint8Array; type: string }> = [];
    for (const f of requiredFiles(data.gender)) {
      const file = form.get(f.key);
      if (!(file instanceof File) || !file.size) {
        errors[f.key] = "هذا المرفق مطلوب";
        continue;
      }
      if (file.size > MAX_LICENSE_FILE) {
        errors[f.key] = "حجم الملف أكبر من 10MB";
        continue;
      }
      const body = new Uint8Array(await file.arrayBuffer());
      const kind = sniff(body);
      if (!kind || (kind.ext === "pdf" && !f.pdf)) {
        errors[f.key] = f.pdf ? "يُقبل ملف PDF أو صورة JPG أو PNG" : "تُقبل صورة JPG أو PNG";
        continue;
      }
      files[f.key] = `${id}/${f.key}.${kind.ext}`;
      uploads.push({ path: files[f.key], body, type: kind.type });
    }
    if (Object.keys(errors).length) return errorJson("يرجى تصحيح الخانات المحددة", 400, { errors });

    const duplicate = () => errorJson("يوجد طلب سابق بهذه الهوية قيد المعالجة، ولا حاجة لإرساله مرة أخرى", 409);
    const open = await query(`select 1 from license_applications where national_id = $1 and status in ('new', 'processing')`, [data.national_id]);
    if (open.length) return duplicate();

    for (const u of uploads) {
      saved.push(u.path);
      await putObject(BUCKET_LICENSE, u.path, u.body, u.type);
    }
    try {
      await query(
        `insert into license_applications (id, national_id, full_name, phone, gender, data, files, ip_address)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, data.national_id, data.full_name, data.phone, data.gender, JSON.stringify(data), JSON.stringify(files), clientIp(req) || null],
      );
    } catch (e) {
      await deleteObjects(BUCKET_LICENSE, saved).catch(() => {});
      if ((e as { code?: string }).code === "23505") return duplicate();
      throw e;
    }
    return json({ ok: true });
  } catch (e) {
    console.error("[license] apply failed:", (e as Error).message);
    return errorJson("تعذر حفظ الطلب، حاول مرة أخرى", 500);
  }
}

import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";
import { getObject, putObject, validPath, verifyObjectToken } from "@/lib/storage/server";

const MAX_UPLOAD = 30 * 1024 * 1024; // 30MB

/** تنزيل ملف برابط موقّع مؤقت */
export async function GET(req: Request) {
  const t = await verifyObjectToken(new URL(req.url).searchParams.get("t") ?? "");
  if (!t || t.op !== "get") return errorJson("الرابط غير صالح أو منتهي الصلاحية", 403);
  const o = await getObject(t.b, t.p);
  if (!o) return errorJson("الملف غير موجود", 404);
  const headers: Record<string, string> = {
    "Content-Type": o.contentType,
    "Content-Length": String(o.body.byteLength),
    "Cache-Control": "private, max-age=300",
    "X-Content-Type-Options": "nosniff",
  };
  if (t.dl) {
    const ext = (t.dl.match(/\.[a-z0-9]{1,5}$/i)?.[0] ?? "").toLowerCase();
    headers["Content-Disposition"] = `attachment; filename="contract${ext}"; filename*=UTF-8''${encodeURIComponent(t.dl)}`;
  }
  return new Response(o.body as BodyInit, { headers });
}

/** رفع ملف: برابط رفع موقّع (الموظف) أو بجلسة المشرف مع bucket و path */
export async function PUT(req: Request) {
  const sp = new URL(req.url).searchParams;
  let bucket: string;
  let path: string;
  const token = sp.get("t");
  if (token) {
    const t = await verifyObjectToken(token);
    if (!t || t.op !== "put") return errorJson("رابط الرفع غير صالح أو منتهي الصلاحية", 403);
    bucket = t.b;
    path = t.p;
  } else {
    if (!(await requireAdmin())) return errorJson("غير مصرح", 401);
    bucket = sp.get("bucket") ?? "";
    path = sp.get("path") ?? "";
    if (!validPath(bucket, path)) return errorJson("مسار غير صالح");
  }
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_UPLOAD) return errorJson("حجم الملف كبير جداً", 413);
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.byteLength > MAX_UPLOAD) return errorJson("حجم الملف كبير جداً", 413);
  try {
    await putObject(bucket, path, body, req.headers.get("content-type"));
  } catch (e) {
    return errorJson("تعذر حفظ الملف: " + (e as Error).message, 500);
  }
  return json({ ok: true, path });
}

import { requireAdmin } from "@/lib/supabase/server";
import { canReadFile, canRemoveFiles, canUploadFile } from "@/lib/auth/file-policy";
import { errorJson, json } from "@/lib/server-data";
import { deleteObjects, signedPutToken, signObjectToken, validPath } from "@/lib/storage/server";

/** عمليات الملفات من لوحة التحكم: إنشاء روابط موقعة وحذف الملفات */
export async function POST(req: Request) {
  if (!(await requireAdmin("any"))) return errorJson("غير مصرح", 401);
  const b = (await req.json().catch(() => null)) as {
    action?: string;
    bucket?: string;
    path?: string;
    paths?: string[];
    expiresIn?: number;
    download?: string | boolean;
  } | null;
  if (!b?.bucket) return errorJson("طلب غير صالح");
  const denied = () => errorJson("ليس لديك صلاحية لهذا الملف", 403);
  try {
    if (b.action === "sign" && b.path && validPath(b.bucket, b.path)) {
      if (!(await canReadFile(b.bucket, b.path))) return denied();
      const dl = typeof b.download === "string" ? b.download : b.download ? b.path.split("/").pop() : undefined;
      const t = await signObjectToken({ b: b.bucket, p: b.path, op: "get", dl }, Math.min(b.expiresIn ?? 600, 86400 * 7));
      // رابط نسبي: يُفتح من نفس النطاق الذي يعمل عليه المشرف
      return json({ data: { signedUrl: `/api/storage/object?t=${encodeURIComponent(t)}` } });
    }
    if (b.action === "signUpload" && b.path && validPath(b.bucket, b.path)) {
      if (!(await canUploadFile(b.bucket, b.path))) return denied();
      const token = await signedPutToken(b.bucket, b.path);
      return json({ data: { path: b.path, token, signedUrl: `/api/storage/object?t=${encodeURIComponent(token)}` } });
    }
    if (b.action === "remove" && Array.isArray(b.paths)) {
      if (!(await canRemoveFiles(b.bucket, b.paths.map(String)))) return denied();
      await deleteObjects(b.bucket, b.paths.map(String));
      return json({ data: b.paths.map((name) => ({ name })) });
    }
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
  return errorJson("طلب غير صالح");
}

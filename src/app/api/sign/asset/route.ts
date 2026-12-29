import { errorJson, isUuid, loadSettings } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { BUCKET_TEMPLATES } from "@/lib/types";
import { cached } from "@/lib/cache";
import { getObject } from "@/lib/storage/server";

/**
 * يقدّم صور القالب (الكليشة وصفحات PDF والشعار) من نفس النطاق
 * لتجنّب مشاكل CORS عند توليد العقد في المتصفح.
 *  - مسارات الملفات تتغير مع كل رفع جديد، لذلك تُخزَّن مؤقتاً في ذاكرة الخادم (حتى 64MB)
 *    وتُرسل بترويسة immutable ليحفظها المتصفح وأي CDN أمام المنصة (Cloudflare مثلاً) ولا تعود للخادم.
 */
const ASSET_TTL = 60 * 60_000;
const HEADERS = "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400, immutable";

async function asset(path: string) {
  return cached(`asset:${path}`, { ttl: ASSET_TTL, sizeOf: (v) => (v as { body: Uint8Array } | null)?.body.byteLength ?? 0 }, () =>
    getObject(BUCKET_TEMPLATES, path),
  );
}

function send(o: { body: Uint8Array; contentType: string }, fallbackType: string) {
  return new Response(o.body as BodyInit, {
    headers: {
      "Content-Type": o.contentType || fallbackType,
      "Content-Length": String(o.body.byteLength),
      "Cache-Control": HEADERS,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const templateId = url.searchParams.get("template");
  const kind = url.searchParams.get("kind");
  const i = Number(url.searchParams.get("i") ?? 0);
  try {
    if (kind === "logo") {
      const settings = await loadSettings().catch(() => null);
      if (!settings?.logo_path) return errorJson("غير موجود", 404);
      const o = await asset(settings.logo_path);
      if (!o) return errorJson("تعذر تحميل الشعار", 404);
      return send(o, "image/png");
    }
    if (kind === "letterhead") {
      // بمسارها لا من الإعدادات: العقود الموقّعة على كليشة سابقة يُعاد إصدارها بها
      const path = url.searchParams.get("v") ?? "";
      if (!/^branding\/letterhead-\d+\.jpg$/.test(path)) return errorJson("غير موجود", 404);
      const o = await asset(path);
      if (!o) return errorJson("تعذر تحميل الكليشة", 404);
      return send(o, "image/jpeg");
    }
    if (!isUuid(templateId) || (kind !== "bg" && kind !== "page")) return errorJson("طلب غير صحيح");

    const t = await cached(`tpl-assets:${templateId}`, { ttl: 60_000, tables: ["contract_templates"] }, async () => {
      const { data } = await getServiceSupabase()
        .from("contract_templates")
        .select("background_path,pdf_page_paths")
        .eq("id", templateId)
        .maybeSingle();
      return (data ?? null) as { background_path: string | null; pdf_page_paths: string[] | null } | null;
    });
    if (!t) return errorJson("غير موجود", 404);
    const path = kind === "bg" ? t.background_path : t.pdf_page_paths?.[i];
    if (!path) return errorJson("غير موجود", 404);
    const o = await asset(path);
    if (!o) return errorJson("تعذر تحميل الملف", 404);
    return send(o, "image/jpeg");
  } catch {
    return errorJson("تعذر تحميل الملف", 503);
  }
}

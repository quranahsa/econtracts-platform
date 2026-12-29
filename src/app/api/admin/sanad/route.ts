import { errorJson, json, loadSettings } from "@/lib/server-data";
import { requireAdmin } from "@/lib/supabase/server";
import { SANAD_API, type SanadPhone, type SanadTemplate } from "@/lib/sanad";

const PAGE = 200;
const MAX_PAGES = 10;

class SanadError extends Error {}

async function get(path: string, token: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(SANAD_API + path, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new SanadError("تعذر الاتصال بخادم سند، حاول بعد قليل");
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return body;
  const code = typeof body.code === "string" ? body.code : typeof body.error === "string" ? body.error : "";
  if (code === "api_key_ip_blocked") throw new SanadError("مفتاح سند مقيّد بعناوين IP ولا يسمح بخادم المنصة. أنشئ مفتاحاً بدون تقييد IP");
  if (code === "api_scope_insufficient") throw new SanadError("صلاحية مفتاح سند غير كافية. أنشئ مفتاحاً بصلاحية send");
  if (res.status === 401) throw new SanadError("مفتاح سند غير صحيح أو ملغى");
  const ar = typeof body.message_ar === "string" ? body.message_ar : "";
  throw new SanadError(`رفضت سند الطلب (${res.status}${code ? " " + code : ""})${ar ? ": " + ar : ""}`);
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** جلب أرقام الإرسال والقوالب المعتمدة من حساب سند */
export async function POST(req: Request) {
  if (!(await requireAdmin("settings.manage"))) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  const b = (await req.json().catch(() => ({}))) as { token?: unknown };
  try {
    const token = (typeof b.token === "string" && b.token.trim()) || (await loadSettings()).whatsapp_token?.trim();
    if (!token) return errorJson("أدخل مفتاح سند أولاً");
    if (!/^[\x21-\x7e]+$/.test(token)) return errorJson("مفتاح سند غير صحيح، انسخه كاملاً بدون مسافات");

    const rawPhones = (await get("/phone-numbers", token)).data;
    const phones: SanadPhone[] = (Array.isArray(rawPhones) ? rawPhones : []).map((p: Record<string, unknown>) => ({
      id: str(p.phone_number_id),
      display: str(p.display_phone_number),
      name: str(p.verified_name),
      waba_id: str(p.waba_id),
    }));

    const templates: SanadTemplate[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const raw = (await get(`/templates?page=${page}&limit=${PAGE}`, token)).data;
      const rows = (Array.isArray(raw) ? raw : []) as Record<string, unknown>[];
      for (const t of rows) {
        templates.push({
          name: str(t.name),
          language: str(t.language),
          category: str(t.category) || null,
          waba_id: str(t.waba_id) || null,
          components: t.components ?? null,
        });
      }
      if (rows.length < PAGE) break;
    }
    return json({ phones, templates });
  } catch (e) {
    if (e instanceof SanadError) return errorJson(e.message, 422);
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}

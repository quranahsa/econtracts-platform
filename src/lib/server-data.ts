import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getServiceSupabase } from "./supabase/server";
import type { AppSettings, ContractTemplate, Representative } from "./types";
import { query } from "./db/sql";
import { withRepresentative } from "./custom-variables";
import { cached } from "./cache";
import { publicOrigin } from "./origin";
import { reportError } from "./monitoring";

/**
 * الإعدادات تُقرأ في كل طلب توقيع، لذلك تُحفظ في الذاكرة 30 ثانية
 * وتُمسح فوراً عند حفظها من لوحة التحكم (invalidateTable في منفّذ الاستعلامات).
 */
export async function loadSettings(): Promise<AppSettings> {
  const s = await cached("settings", { ttl: 30_000, tables: ["app_settings"] }, async () => {
    const sb = getServiceSupabase();
    const { data, error } = await sb.from("app_settings").select("*").eq("id", 1).single();
    if (error || !data) throw new Error("تعذر تحميل الإعدادات: " + (error?.message ?? ""));
    return data as AppSettings;
  });
  // نسخة حتى لا يُعدَّل الكائن المشترك بالخطأ
  return { ...s };
}

/** الإعدادات مع ممثل الجمعية، لعرض العقود الجديدة وتوقيعها */
export async function loadContractSettings() {
  const [settings, saved] = await Promise.all([
    loadSettings(),
    cached("representative", { ttl: 30_000, tables: ["association_signatory"] }, async () => {
      const [r] = await query<Representative>(`select name, title from association_signatory where id = 1`);
      return r ?? null;
    }),
  ]);
  return { ...settings, ...withRepresentative(settings.contract_variables, saved) };
}

export { logoUrl, templateLetterhead, toPublicTemplate } from "./template-public";

export interface RoleWithTemplate {
  id: string;
  name: string;
  folder_name: string;
  slug: string;
  is_active: boolean;
  gender: "male" | "female" | null;
  contract_templates: ContractTemplate | null;
}

/**
 * الوظيفة مع قالب عقدها في استعلام واحد، محفوظة 30 ثانية في الذاكرة
 * وتُمسح فوراً عند تعديل الوظيفة أو القالب. تُستخدم في كل خطوات التوقيع.
 */
export function loadRoleWithTemplate(roleId: string): Promise<RoleWithTemplate | null> {
  return cached(`role-template:${roleId}`, { ttl: 30_000, tables: ["job_roles", "contract_templates"] }, async () => {
    const { data, error } = await getServiceSupabase()
      .from("job_roles")
      .select("id,name,folder_name,slug,is_active,gender,contract_templates(*)")
      .eq("id", roleId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data ?? null) as RoleWithTemplate | null;
  });
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function errorJson(message: string, status = 400, extra?: Record<string, unknown>) {
  // أخطاء الخادم (500 فما فوق) تصل إلى Sentry قبل أن يشتكي المستخدم
  if (status >= 500) reportError(new Error(message), { status });
  return json({ error: message, ...extra }, status);
}

export function newSecret(): string {
  return randomBytes(24).toString("hex");
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function clientIp(req: Request): string {
  const h = req.headers;
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "").trim();
}

export function baseUrl(req: Request, settings: AppSettings): string {
  // خلف الوسيط (proxy) يكون req.url عنواناً داخلياً مثل 0.0.0.0:3000، فلا يُستخدم إلا في التطوير
  if (process.env.NODE_ENV !== "production" && !settings.public_base_url) return new URL(req.url).origin;
  return publicOrigin(settings.public_base_url);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(s: unknown): s is string {
  return typeof s === "string" && UUID_RE.test(s);
}

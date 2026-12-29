import { errorJson, json, loadSettings, logoUrl } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import type { PublicConfig } from "@/lib/types";
import { cached } from "@/lib/cache";

/** إعدادات عامة لواجهة التوقيع + قائمة الوظائف المفعلة */
export async function GET() {
  try {
    const settings = await loadSettings();
    // قائمة الوظائف نادراً ما تتغير: تُحفظ دقيقة وتُمسح فور تعديلها
    const roles = await cached("roles:active", { ttl: 60_000, tables: ["job_roles"] }, async () => {
      const { data, error } = await getServiceSupabase()
        .from("job_roles")
        .select("id,name")
        .eq("is_active", true)
        .order("sort_order")
        .order("name");
      if (error) throw new Error(error.message);
      return (data ?? []) as Array<{ id: string; name: string }>;
    });
    const cfg: PublicConfig = {
      org_name: settings.org_name,
      contract_year: settings.contract_year,
      allow_unregistered: settings.allow_unregistered,
      strict_id_validation: settings.strict_id_validation,
      default_country_code: settings.default_country_code,
      consent_text: settings.consent_text,
      logo_url: logoUrl(settings),
      contact_men: settings.contact_men ?? null,
      contact_women: settings.contact_women ?? null,
      roles: roles ?? [],
    };
    return json(cfg);
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}

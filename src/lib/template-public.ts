/** تحويل قالب العقد إلى الصيغة العامة (روابط الأصول عبر /api/sign/asset) — مشترك بين الخادم والمتصفح */
import { expandCustomVariables, templateVersion } from "./custom-variables";
import type { AppSettings, ContractTemplate, PublicTemplate } from "./types";

export const DEFAULT_LOGO = "/brand-logo.png";

export function logoUrl(settings: Pick<AppSettings, "logo_path">): string {
  // بدون شعار مرفوع: شعار الجمعية المضمّن في المنصة
  return settings.logo_path ? `/api/sign/asset?kind=logo&v=${encodeURIComponent(settings.logo_path)}` : DEFAULT_LOGO;
}

export function toPublicTemplate(t: ContractTemplate, settings?: Pick<AppSettings, "logo_path" | "logo_on_contract" | "contract_variables">): PublicTemplate {
  const v = encodeURIComponent(t.updated_at);
  return {
    id: t.id,
    mode: t.mode,
    title: t.title,
    body_html: expandCustomVariables(t.body_html, settings?.contract_variables),
    margins: t.margins,
    font_size: t.font_size,
    signature_box: t.signature_box,
    show_employee_block: t.show_employee_block,
    signature_placement: t.signature_placement ?? "table",
    signature_size: t.signature_size ?? 90,
    background_url: t.background_path ? `/api/sign/asset?template=${t.id}&kind=bg&v=${v}` : null,
    page_urls: (t.pdf_page_paths ?? []).map(
      (_, i) => `/api/sign/asset?template=${t.id}&kind=page&i=${i}&v=${v}`,
    ),
    version: templateVersion(t, settings?.contract_variables),
    logo_url:
      settings?.logo_on_contract !== false && t.mode === "editor" && !t.background_path && settings
        ? logoUrl(settings)
        : null,
  };
}


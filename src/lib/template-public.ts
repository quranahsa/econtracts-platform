/** تحويل قالب العقد إلى الصيغة العامة (روابط الأصول عبر /api/sign/asset) — مشترك بين الخادم والمتصفح */
import { expandCustomVariables, templateVersion } from "./custom-variables";
import { LAYOUT, type AppSettings, type ContractTemplate, type Letterhead, type Margins, type PublicTemplate, type Representative } from "./types";

export const DEFAULT_LOGO = "/brand-logo.png";

export function logoUrl(settings: Pick<AppSettings, "logo_path">): string {
  // بدون شعار مرفوع: شعار الجمعية المضمّن في المنصة
  return settings.logo_path ? `/api/sign/asset?kind=logo&v=${encodeURIComponent(settings.logo_path)}` : DEFAULT_LOGO;
}

// اسم الملف مُرقّم: العقود الموقّعة تحفظ رابط كليشتها، فلا يُستبدل الملف بل يُضاف ملف جديد برقم جديد
export const DEFAULT_LETTERHEAD = "/letterhead-1.jpg";
/** المساحة المحجوزة في الكليشة المضمّنة (مم)، وأسفلها يتسع لرقم الصفحة فوق التذييل */
export const DEFAULT_LETTERHEAD_MARGINS: Margins = { top: 48, right: 18, bottom: 28, left: 18 };
/** مجلد الكليشات العامة المرفوعة */
export const LETTERHEAD_DIR = "branding/letterhead-";

type LetterheadSettings = Pick<AppSettings, "letterhead_enabled" | "letterhead_path" | "letterhead_margins">;

/** الكليشة العامة من الإعدادات، أو null إن كانت موقوفة */
export function settingsLetterhead(s: LetterheadSettings): Letterhead | null {
  if (s.letterhead_enabled === false) return null;
  return {
    url: s.letterhead_path ? `/api/sign/asset?kind=letterhead&v=${encodeURIComponent(s.letterhead_path)}` : DEFAULT_LETTERHEAD,
    margins: s.letterhead_margins ?? DEFAULT_LETTERHEAD_MARGINS,
  };
}

/** الكليشة العامة لهذا القالب: للمحرر فقط، وكليشة القالب الخاصة تغلبها */
export function templateLetterhead(t: Pick<ContractTemplate, "mode" | "background_path">, s: LetterheadSettings): Letterhead | null {
  return t.mode === "editor" && !t.background_path ? settingsLetterhead(s) : null;
}

/** هوامش النص: الأكبر من هوامش القالب ومساحة الكليشة، فلا يغطي النص رأسها أو تذييلها */
export function marginsWithin(m: Margins, l: Letterhead | null): Margins {
  if (!l) return m;
  return {
    top: Math.max(m.top, l.margins.top),
    right: Math.max(m.right, l.margins.right),
    bottom: Math.max(m.bottom, l.margins.bottom),
    left: Math.max(m.left, l.margins.left),
  };
}

/** letterhead: كليشة العقد (الحالية من الإعدادات، أو المحفوظة وقت التوقيع عند إعادة إصدار عقد) */
export function toPublicTemplate(
  t: ContractTemplate,
  settings: Pick<AppSettings, "logo_path" | "logo_on_contract" | "contract_variables"> & { representative: Representative | null },
  letterhead: Letterhead | null,
  layout = LAYOUT,
): PublicTemplate {
  const v = encodeURIComponent(t.updated_at);
  return {
    id: t.id,
    mode: t.mode,
    title: t.title,
    body_html: expandCustomVariables(t.body_html, settings.contract_variables),
    margins: marginsWithin(t.margins, letterhead),
    font_size: t.font_size,
    signature_box: t.signature_box,
    show_employee_block: t.show_employee_block,
    signature_placement: t.signature_placement ?? "table",
    signature_size: t.signature_size ?? 90,
    background_url: t.background_path ? `/api/sign/asset?template=${t.id}&kind=bg&v=${v}` : (letterhead?.url ?? null),
    letterhead,
    layout,
    representative: settings.representative,
    page_urls: (t.pdf_page_paths ?? []).map(
      (_, i) => `/api/sign/asset?template=${t.id}&kind=page&i=${i}&v=${v}`,
    ),
    version: templateVersion(t, settings.contract_variables, letterhead, settings.representative),
    logo_url:
      settings.logo_on_contract !== false && t.mode === "editor" && !t.background_path && !letterhead
        ? logoUrl(settings)
        : null,
  };
}


/**
 * سند (SanadWA): بناء أجسام الطلبات من القوالب المعتمدة الفعلية في حساب المستخدم.
 * التوثيق: https://developers.sanadwa.com — حقل template_components يُمرَّر إلى واتساب كما هو (صيغة Meta Cloud API).
 * ملف مشترك بين المتصفح والخادم (بدون أي أسرار).
 */

export const SANAD_API = "https://api.sanadwa.com/v1";
export const SANAD_SEND_URL = `${SANAD_API}/messages/template`;

export interface SanadPhone {
  id: string;
  display: string;
  name: string;
  waba_id: string;
}

export interface SanadTemplate {
  name: string;
  language: string;
  category: string | null;
  waba_id: string | null;
  components: unknown;
}

/** contract = نسخة العقد PDF، invite = الدعوة/التذكير بالرابط الشخصي، notice = بقية الرسائل */
export type SanadRole = "contract" | "invite" | "notice";

export const SANAD_ROLES: Record<SanadRole, { title: string; hint: string; suggested: string; defaults: string[] }> = {
  contract: {
    title: "إرسال العقد الموقّع",
    hint: "قالب رأسه من نوع «مستند» ليصل العقد ملف PDF",
    suggested: "econtracts_contract",
    defaults: ["{{name}}", "{{org}}"],
  },
  invite: {
    title: "الدعوة والتذكير بالتوقيع",
    hint: "قالب فيه زر برابط متغيّر، أو متغيّر في النص للرابط الشخصي",
    suggested: "econtracts_invite",
    defaults: ["{{name}}", "{{org}}", "{{sign_url}}"],
  },
  notice: {
    title: "بقية الرسائل (التعديل، الرفض، ...)",
    hint: "قالب فيه متغيّر واحد على الأقل لنص الرسالة",
    suggested: "econtracts_notice",
    defaults: ["{{org}}", "{{message_oneline}}"],
  },
};

const VALUE_LABELS: Record<string, string> = {
  "{{name}}": "اسم الموظف",
  "{{org}}": "اسم الجهة",
  "{{message_oneline}}": "نص الرسالة كاملاً",
  "{{sign_url}}": "رابط التوقيع الشخصي",
  "{{pdf_url}}": "رابط ملف العقد",
};

/** القيم المتاحة لكل نوع رسالة (الرابط الشخصي غير متوفر إلا في الدعوات، ورابط الملف في رسالة العقد فقط) */
export function sanadValueOptions(role: SanadRole): Array<{ value: string; label: string }> {
  const keys =
    role === "contract"
      ? ["{{name}}", "{{org}}", "{{message_oneline}}", "{{pdf_url}}"]
      : role === "invite"
        ? ["{{name}}", "{{org}}", "{{sign_url}}", "{{message_oneline}}"]
        : ["{{name}}", "{{org}}", "{{message_oneline}}"];
  return keys.map((value) => ({ value, label: VALUE_LABELS[value] }));
}

export const templateKey = (t: Pick<SanadTemplate, "name" | "language">) => `${t.name}|${t.language}`;

interface UrlButton {
  index: number;
  url: string;
}

export interface TemplateShape {
  header: "none" | "text" | "document" | "media" | "unsupported";
  body: string;
  /** متغيرات النص بالترتيب: أرقام أو أسماء */
  vars: string[];
  urlButtons: UrlButton[];
  /** أزرار تحتاج قيمة لا توفرها المنصة (نسخ رمز، نموذج، ...) */
  otherButtons: string[];
}

const placeholders = (text: string) => [...new Set([...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]))];

/** قراءة تركيب القالب كما أعادته سند (مصفوفة components بصيغة Meta) */
export function templateShape(components: unknown): TemplateShape {
  const shape: TemplateShape = { header: "none", body: "", vars: [], urlButtons: [], otherButtons: [] };
  let list = components;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  for (const raw of Array.isArray(list) ? list : []) {
    const c = (raw ?? {}) as { type?: string; format?: string; text?: string; buttons?: Array<{ type?: string; url?: string }> };
    const type = String(c.type ?? "").toUpperCase();
    if (type === "HEADER") {
      const f = String(c.format ?? "TEXT").toUpperCase();
      if (f === "DOCUMENT") shape.header = "document";
      else if (f !== "TEXT") shape.header = "media";
      else shape.header = placeholders(c.text ?? "").length ? "unsupported" : "text";
    } else if (type === "BODY") {
      shape.body = c.text ?? "";
      shape.vars = placeholders(shape.body);
      if (shape.vars.every((v) => /^\d+$/.test(v))) shape.vars.sort((a, b) => Number(a) - Number(b));
    } else if (type === "BUTTONS") {
      (c.buttons ?? []).forEach((b, index) => {
        const bt = String(b.type ?? "").toUpperCase();
        if (bt === "URL") {
          if (/\{\{/.test(b.url ?? "")) shape.urlButtons.push({ index, url: b.url ?? "" });
        } else if (!["QUICK_REPLY", "PHONE_NUMBER"].includes(bt)) shape.otherButtons.push(bt);
      });
    }
  }
  return shape;
}

/**
 * قيمة متغيّر الزر: واتساب يلصقها في نهاية رابط الزر الثابت، فيجب أن يكتمل بها رابط /sign?t=الرمز على نطاق المنصة.
 * تُعاد null إذا كان الرابط لا يمكن أن يوصل إلى صفحة التوقيع.
 */
export function signButtonValue(buttonUrl: string, base: string): string | null {
  const prefix = buttonUrl.replace(/\{\{[^{}]*\}\}\s*$/, "");
  const origin = base.replace(/\/+$/, "");
  if (prefix === buttonUrl || !origin) return null;
  const full = `${origin}/sign?t=`;
  if (prefix.toLowerCase() === full.toLowerCase()) return "{{sign_token}}";
  if (prefix.length > origin.length && full.toLowerCase().startsWith(prefix.toLowerCase())) {
    return full.slice(prefix.length) + "{{sign_token}}";
  }
  return null;
}

/** الأسباب التي تجعل القالب غير صالح لهذا الاستخدام (فارغة = صالح) */
export function templateProblems(role: SanadRole, t: SanadTemplate, values: string[], base: string): string[] {
  const s = templateShape(t.components);
  const out: string[] = [];
  if (!s.body) out.push("لم تُرجع سند نص القالب، فلا يمكن معرفة متغيراته.");
  if (role === "contract" && s.header !== "document") {
    out.push("رأس القالب ليس من نوع «مستند»، فلن يصل العقد ملف PDF. عدّل القالب في سند واجعل الرأس «مستند».");
  }
  if (role !== "contract" && (s.header === "document" || s.header === "media")) {
    out.push("رأس القالب يتطلب ملفاً أو صورة، ولا يوجد ملف في هذه الرسالة.");
  }
  if (s.header === "unsupported") out.push("رأس القالب فيه متغيّر، وهذا غير مدعوم. اجعل الرأس نصاً ثابتاً.");
  if (s.otherButtons.length) out.push(`في القالب زر غير مدعوم (${s.otherButtons.join("، ")}).`);
  if (s.vars.some((_, i) => !values[i])) out.push("اختر قيمة لكل متغيّر في النص.");
  if (role === "invite") {
    if (s.urlButtons.some((b) => signButtonValue(b.url, base) === null)) {
      out.push(`رابط الزر لا يوصل إلى صفحة التوقيع. يجب أن يكون: ${base}/sign?t={{1}}`);
    } else if (!s.urlButtons.length && !values.slice(0, s.vars.length).some((v) => v === "{{sign_url}}" || v === "{{message_oneline}}")) {
      out.push("لا يوجد في القالب مكان للرابط الشخصي (لا زر برابط متغيّر ولا متغيّر للرابط في النص).");
    }
  } else if (s.urlButtons.length) {
    out.push("في القالب زر برابط متغيّر، وهو مدعوم في قالب الدعوة فقط.");
  }
  if (role === "notice" && !values.slice(0, s.vars.length).includes("{{message_oneline}}")) {
    out.push("يجب أن يحمل أحد المتغيرات «نص الرسالة كاملاً»، وإلا وصلت الرسالة بلا مضمون.");
  }
  return out;
}

/** جسم طلب الإرسال لقالب واحد */
export function sanadBody(phoneId: string, t: SanadTemplate, values: string[], base: string): Record<string, unknown> {
  const s = templateShape(t.components);
  const components: unknown[] = [];
  if (s.header === "document") {
    components.push({
      type: "header",
      parameters: [{ type: "document", document: { link: "{{pdf_url}}", filename: "{{file_name}}" } }],
    });
  }
  if (s.vars.length) {
    components.push({
      type: "body",
      parameters: s.vars.map((v, i) => ({
        type: "text",
        ...(/^\d+$/.test(v) ? {} : { parameter_name: v }),
        text: values[i],
      })),
    });
  }
  for (const b of s.urlButtons) {
    components.push({
      type: "button",
      sub_type: "url",
      index: String(b.index),
      parameters: [{ type: "text", text: signButtonValue(b.url, base) ?? "{{sign_token}}" }],
    });
  }
  return {
    phone_number_id: phoneId,
    to_phone: "{{phone_plus}}",
    template_name: t.name,
    template_language: t.language,
    ...(components.length ? { template_components: components } : {}),
  };
}

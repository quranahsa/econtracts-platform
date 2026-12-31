"use client";
/**
 * محرك توليد العقود في المتصفح
 * -------------------------------------------------------------
 * 1) قوالب "المحرر": يُبنى العقد كـ HTML (بعد دمج المتغيرات والتوقيع)،
 *    ثم يُلتقط بدقة عالية عبر html2canvas-pro، ويُقسّم إلى صفحات A4
 *    مع طباعة الكليشة (صورة الخلفية) خلف كل صفحة وتجنّب قطع الأسطر.
 * 2) قوالب "PDF": تُستخدم صور صفحات الملف الأصلي، ويُطبع التوقيع
 *    وبيانات الموظف داخل المربع المحدد على آخر صفحة.
 * المخرجات: PDF (jsPDF) + صورة JPEG عالية الدقة لكل الصفحات.
 */
import DOMPurify from "dompurify";
import type { Letterhead, PublicTemplate } from "./types";
import { escapeHtml, fillVariables, type ContractVars } from "./utils";

const MM_TO_PX = 96 / 25.4; // 3.7795 px لكل مم عند 96dpi
const A4_W_MM = 210;
const A4_H_MM = 297;
const MAX_CANVAS_AREA = 14_000_000; // أقل من حد iOS Safari (16.7M بكسل)
export const FONT_STACK = `"IBM Plex Sans Arabic", "Segoe UI", Tahoma, Arial, sans-serif`;

export interface EmployeeInfo {
  name: string;
  nationalId: string;
  phone: string;
  email?: string;
  nationalAddress?: string;
  role: string;
  date: string;
}

/** توقيع الجمعية (الطرف الأول) عند اعتماد العقد */
export interface AssociationInfo {
  orgName: string;
  name: string;
  title: string;
  date: string;
  signatureDataUrl: string;
  stampDataUrl?: string | null;
}

export interface RenderInput {
  template: PublicTemplate;
  vars: ContractVars;
  employee: EmployeeInfo;
  signatureDataUrl?: string | null;
  /** يُمرَّر بعد اعتماد الجمعية فقط */
  association?: AssociationInfo | null;
  scale?: number;
  /** صورة الخلفية/الصفحات كـ data URL أو رابط من نفس النطاق (اختياري لتجاوز روابط القالب) */
  overrideBackground?: string | null;
  overridePages?: string[];
}

export interface RenderedPage {
  canvas: HTMLCanvasElement;
  widthMm: number;
  heightMm: number;
}

// ---------------------------------------------------------------------------
// أدوات
// ---------------------------------------------------------------------------
const imageCache = new Map<string, Promise<HTMLImageElement>>();

export function loadImage(src: string): Promise<HTMLImageElement> {
  if (!imageCache.has(src)) {
    const p = (async () => {
      let url = src;
      // نحوّل الروابط إلى blob محلي لتجنّب "tainted canvas"
      if (!src.startsWith("data:") && !src.startsWith("blob:")) {
        const res = await fetch(src, { cache: "force-cache" });
        if (!res.ok) throw new Error("تعذر تحميل صورة القالب");
        url = URL.createObjectURL(await res.blob());
      }
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      await img.decode();
      return img;
    })();
    p.catch(() => imageCache.delete(src));
    imageCache.set(src, p);
  }
  return imageCache.get(src)!;
}

async function ensureFonts() {
  if (typeof document === "undefined" || !document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load(`400 16px "IBM Plex Sans Arabic"`, "عقد"),
      document.fonts.load(`700 16px "IBM Plex Sans Arabic"`, "عقد"),
      document.fonts.load(`400 16px "Noto Naskh Arabic"`, "عقد 1a"),
      document.fonts.load(`700 16px "Noto Naskh Arabic"`, "عقد 1a"),
    ]);
    await document.fonts.ready;
  } catch {
    /* ignore */
  }
}

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function sanitizeHtml(html: string): string {
  if (typeof window === "undefined") return html;
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["style", "dir", "align"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input"],
  });
}

const ASSOCIATION_TOKEN = /\{\{\s*توقيع_الجمعية\s*\}\}/g;
const SIGNATURE_TOKEN = /\{\{\s*التوقيع\s*\}\}/g;

function signatureHtml(sig: string | null | undefined, height = 90, minWidth = 220): string {
  if (sig) {
    return `<img src="${sig}" alt="التوقيع" style="height:${height}px;max-width:100%;object-fit:contain;display:inline-block;vertical-align:middle" />`;
  }
  return `<span style="display:inline-flex;align-items:center;justify-content:center;height:${height}px;min-width:${minWidth}px;border:1.5px dashed #9aa5b1;border-radius:8px;color:#9aa5b1;font-size:13px;padding:0 12px">مكان التوقيع</span>`;
}

const tableRow = (k: string, valueHtml: string) =>
  `<tr><th style="width:32%;text-align:right;background:#f3f6f5;border:1px solid #cfd8d5;padding:6px 10px;font-weight:600;color:#14453d">${k}</th><td style="border:1px solid #cfd8d5;padding:6px 10px">${valueHtml}</td></tr>`;

/** توقيع الجمعية وبجانبه ختمها (نحو 3 سم) إن أُضيف عند الاعتماد */
function signedAndStamped(a: AssociationInfo, size: number): string {
  if (!a.stampDataUrl) return signatureHtml(a.signatureDataUrl, size);
  const img = "display:inline-block;vertical-align:middle;width:auto;height:auto";
  return `<img src="${a.signatureDataUrl}" alt="التوقيع" style="${img};max-height:${size}px;max-width:175px" /><img src="${a.stampDataUrl}" alt="الختم" style="${img};max-height:113px;max-width:125px;margin-right:8px" />`;
}

/** جدول بيانات الطرف الأول وتوقيعه (data-keep: لا يُقطع بين صفحتين) */
function associationHtml(a: AssociationInfo, size: number): string {
  return `
      <div data-keep style="margin-top:22px;break-inside:avoid">
        <div style="font-weight:700;color:#14453d;margin-bottom:8px;font-size:0.95em">بيانات الطرف الأول والتوقيع</div>
        <table style="width:100%;border-collapse:collapse;font-size:0.88em">
          ${tableRow("الجهة", escapeHtml(a.orgName))}
          ${tableRow("الاسم", escapeHtml(a.name))}
          ${tableRow("المسمى الوظيفي", escapeHtml(a.title))}
          ${tableRow("تاريخ الاعتماد", escapeHtml(a.date))}
          ${tableRow(a.stampDataUrl ? "التوقيع والختم" : "التوقيع", signedAndStamped(a, size))}
        </table>
      </div>`;
}

/** سطر لا يحوي إلا متغير توقيع (أو المتغيرين معاً) */
const onlySignatureTokens = (t: string) => {
  const rest = t.replace(ASSOCIATION_TOKEN, "").replace(SIGNATURE_TOKEN, "");
  return rest !== t && !rest.replace(/[\u00a0\s]+/g, "");
};

/**
 * موضع خاتمة التوقيعات في النص: متغيرا التوقيع في أسطر مستقلة يُستبدلان بخاتمة واحدة.
 * null: أحدهما داخل جملة، فيبقى التوقيع في مكانه من الجملة.
 */
function placeClosing(body: string, closing: string): string | null {
  const root = new DOMParser().parseFromString(body, "text/html").body;
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("p,div,h1,h2,h3,li")).filter(
    (e) => !e.querySelector("p,div,li") && onlySignatureTokens(e.textContent ?? ""),
  );
  const last = blocks.pop();
  const slot = root.ownerDocument.createElement("div");
  if (last) last.replaceWith(slot);
  else root.append(slot);
  blocks.forEach((b) => b.remove());
  if (root.innerHTML.search(ASSOCIATION_TOKEN) >= 0 || root.innerHTML.search(SIGNATURE_TOKEN) >= 0) return null;
  slot.outerHTML = closing;
  return root.innerHTML;
}

/** خاتمة العقد: الطرف الثاني يميناً والطرف الأول يساراً */
function closingHtml(input: RenderInput, size: number, firstParty: boolean): string {
  const { employee, signatureDataUrl, association: a } = input;
  // قبل الاعتماد: ممثل الجمعية من الإعدادات، وبعده من وقّع فعلاً
  const rep = a ?? (input.template.layout >= 3 ? input.template.representative : null);
  // قبل الاعتماد يبقى مكان الاسم والوظيفة ظاهراً ولو لم يُسجَّلا في الإعدادات
  const blank = (label: string) => (!a && input.template.layout >= 3 ? `<div style="margin:0 0 6px;color:#6b7280">${label} / ....................</div>` : "");
  const cell = "width:50%;border:0;padding:0 8px;vertical-align:top";
  const line = "margin:0 0 6px";
  const title = "font-weight:700;font-size:1.1em;margin:0 0 6px;text-align:center";
  const pending = `<span style="display:inline-flex;align-items:center;justify-content:center;height:${size}px;min-width:200px;border:1.5px dashed #9aa5b1;border-radius:8px;color:#9aa5b1;font-size:13px;padding:0 12px">توقيع الجمعية (يُضاف عند الاعتماد)</span>`;
  return `
    <table data-keep data-closing style="width:100%;border-collapse:collapse;table-layout:fixed;margin-top:26px">
      <tr>
        <td style="${cell}">
          <div style="${title}">الطرف الثاني</div>
          <div style="${line}">الاسم / ${escapeHtml(employee.name)}</div>
          <div style="${line}">التوقيع / ${signatureHtml(signatureDataUrl, size, 160)}</div>
          <div style="${line}">التاريخ / ${escapeHtml(employee.date)}</div>
        </td>
        <td style="${cell};text-align:center">
          ${
            firstParty
              ? `<div style="${title}">الطرف الأول</div>
          ${rep?.title ? `<div style="${line}">${escapeHtml(rep.title)}</div>` : blank("الوظيفة")}
          <div style="${line}">${a ? signedAndStamped(a, size) : pending}</div>
          ${rep?.name ? `<div style="${line}">${escapeHtml(rep.name)}</div>` : blank("الاسم")}`
              : ""
          }
        </td>
      </tr>
    </table>`;
}

/** هل يظهر توقيع الجمعية داخل نص العقد؟ وإلا يُضاف في صفحة اعتماد بعد آخر صفحة (قوالب PDF والموضع الحر) */
function associationInline(t: PublicTemplate): boolean {
  return t.mode === "editor" && (t.signature_placement !== "free" || t.body_html.search(ASSOCIATION_TOKEN) >= 0);
}

function logoHtml(template: PublicTemplate): string {
  return template.logo_url
    ? `<div style="text-align:center;margin-bottom:14px"><img src="${escapeHtml(template.logo_url)}" alt="الشعار" style="height:80px;max-width:60%;object-fit:contain;display:inline-block" /></div>`
    : "";
}

/** جدول بيانات الموظف وحدها، وتوقيعه في خاتمة العقد */
function employeeTable(e: EmployeeInfo): string {
  const rows: Array<[string, string | undefined]> = [
    ["الاسم", e.name],
    ["رقم الهوية / الإقامة", e.nationalId],
    ["رقم الجوال", e.phone],
    ["البريد الإلكتروني", e.email],
    ["العنوان الوطني المختصر", e.nationalAddress],
    ["الوظيفة", e.role],
  ];
  return `
      <div data-keep style="margin-top:22px">
        <div style="font-weight:700;color:#14453d;margin-bottom:8px;font-size:0.95em">بيانات الطرف الثاني</div>
        <table style="width:100%;border-collapse:collapse;font-size:0.88em">
          ${rows.map(([k, v]) => (v ? tableRow(k, escapeHtml(v)) : "")).join("")}
        </table>
      </div>`;
}

/** يبني HTML العقد النهائي (نص القالب + المتغيرات + جدول بيانات الموظف + التوقيع) */
export function buildContractHtml(input: RenderInput): string {
  const { template, vars, employee, signatureDataUrl } = input;
  let body = sanitizeHtml(fillVariables(template.body_html, vars, true));
  const free = template.signature_placement === "free";
  const size = Math.min(200, Math.max(40, template.signature_size || 90));
  // خاتمة العمودين (العقود الموقّعة قبلها يُعاد إصدارها بشكلها الأول)
  if (template.layout >= 2) {
    // {{التاريخ_الهجري}} ينتهي بـ "هـ"، وقد تُكتب بعده في النص أيضاً
    body = body.replace(/هـ(?:\s|&nbsp;)*هـ/g, "هـ");
  }
  if (template.layout >= 2 && !free) {
    const closing = closingHtml(input, size, template.layout >= 3 || Boolean(input.association) || body.search(ASSOCIATION_TOKEN) >= 0);
    const placed = placeClosing(body, (template.show_employee_block ? employeeTable(employee) : "") + closing);
    if (placed !== null) return `${logoHtml(template)}<div class="contract-body">${placed}</div>`;
  }
  const inlineSignature = !free && SIGNATURE_TOKEN.test(body);
  SIGNATURE_TOKEN.lastIndex = 0;
  if (free) body = body.replace(SIGNATURE_TOKEN, "");
  else if (inlineSignature) body = body.replace(SIGNATURE_TOKEN, signatureHtml(signatureDataUrl, size));
  const { association } = input;
  const associationInBody = body.search(ASSOCIATION_TOKEN) >= 0;
  if (associationInBody) {
    body = body.replace(ASSOCIATION_TOKEN, () =>
      association
        ? associationHtml(association, size)
        : `<span style="display:inline-flex;align-items:center;justify-content:center;height:${size}px;min-width:240px;border:1.5px dashed #9aa5b1;border-radius:8px;color:#9aa5b1;font-size:13px;padding:0 12px">توقيع الجمعية (يُضاف عند الاعتماد)</span>`,
    );
  }
  // في الوضع الحر يُرسم التوقيع لاحقاً على الصفحة الأخيرة في الموضع المحدد
  const hideSigInBlock = inlineSignature || free;

  let block = "";
  if (template.show_employee_block) {
    const row = (k: string, v: string) =>
      `<tr><th style="width:32%;text-align:right;background:#f3f6f5;border:1px solid #cfd8d5;padding:6px 10px;font-weight:600;color:#14453d">${k}</th><td style="border:1px solid #cfd8d5;padding:6px 10px">${escapeHtml(v)}</td></tr>`;
    block = `
      <div data-keep style="margin-top:22px;break-inside:avoid">
        <div style="font-weight:700;color:#14453d;margin-bottom:8px;font-size:0.95em">بيانات الطرف الثاني والتوقيع</div>
        <table style="width:100%;border-collapse:collapse;font-size:0.88em">
          ${row("الاسم", employee.name)}
          ${row("رقم الهوية / الإقامة", employee.nationalId)}
          ${row("رقم الجوال", employee.phone)}
          ${employee.email ? row("البريد الإلكتروني", employee.email) : ""}
          ${employee.nationalAddress ? row("العنوان الوطني المختصر", employee.nationalAddress) : ""}
          ${row("الوظيفة", employee.role)}
          ${row("تاريخ التوقيع", employee.date)}
          ${
            hideSigInBlock
              ? ""
              : `<tr><th style="text-align:right;background:#f3f6f5;border:1px solid #cfd8d5;padding:6px 10px;font-weight:600;color:#14453d">التوقيع</th><td style="border:1px solid #cfd8d5;padding:6px 10px">${signatureHtml(signatureDataUrl, size)}</td></tr>`
          }
        </table>
      </div>`;
  } else if (!hideSigInBlock) {
    block = `
      <div style="margin-top:28px;display:flex;justify-content:flex-start">
        <div style="text-align:center;min-width:240px">
          <div style="font-weight:600;margin-bottom:4px">الطرف الثاني: ${escapeHtml(employee.name)}</div>
          ${signatureHtml(signatureDataUrl, size)}
        </div>
      </div>`;
  }
  // بعد بيانات الموظف، فلا يتحرك شيء مما وقّع عليه
  if (association && !associationInBody && associationInline(template)) block += associationHtml(association, size);
  return `${logoHtml(template)}<div class="contract-body">${body}</div>${block}`;
}

const CONTRACT_CSS = `
  .ce-root{direction:rtl;text-align:right;color:#111827;line-height:1.9;font-family:${FONT_STACK};word-wrap:break-word;overflow-wrap:break-word;background:transparent}
  .ce-root *{box-sizing:border-box}
  .ce-root h1{font-size:1.6em;font-weight:700;margin:0 0 .5em}
  .ce-root h2{font-size:1.35em;font-weight:700;margin:.4em 0 .5em}
  .ce-root h3{font-size:1.15em;font-weight:700;margin:.4em 0 .4em}
  .ce-root p{margin:0 0 .55em}
  .ce-root ol,.ce-root ul{margin:0 0 .6em;padding-right:1.6em;padding-left:0}
  .ce-root ol{list-style:decimal}
  .ce-root ul{list-style:disc}
  .ce-root li{margin-bottom:.25em}
  .ce-root table{border-collapse:collapse;max-width:100%}
  .ce-root td,.ce-root th{vertical-align:top}
  .ce-root img{max-width:100%}
  .ce-root b,.ce-root strong{font-weight:700}
`;

/** تنسيق موحد: خط واحد، ورقم البند في عمود مستقل بجانب نصه */
const LAYOUT2_CSS = `
  .ce-root{font-family:"Noto Naskh Arabic",${FONT_STACK}}
  .ce-root .contract-body *{font-family:inherit !important}
  .ce-root h3{margin:1em 0 .35em}
  .ce-root li{position:relative;padding-right:2em}
  .ce-root ol,.ce-root ul{padding-right:0}
  .ce-root li>ol,.ce-root li>ul{margin:.25em 0 0}
  .ce-root .ce-marker{position:absolute;right:0;top:0;font-weight:600}
`;

// ---------------------------------------------------------------------------
// قوالب المحرر
// ---------------------------------------------------------------------------
/** html2canvas لا يرسم ترقيم القوائم في الاتجاه RTL بشكل موثوق، لذا نحوّل الترقيم إلى نص صريح */
function materializeListMarkers(root: HTMLElement, layout: number) {
  root.querySelectorAll("ol, ul").forEach((list) => {
    const ordered = list.tagName === "OL";
    const arabic = ordered && (list as HTMLElement).style.listStyleType === "arabic-indic";
    let n = Number(list.getAttribute("start") ?? 1) || 1;
    (list as HTMLElement).style.listStyle = "none";
    Array.from(list.children).forEach((li) => {
      if (li.tagName !== "LI") return;
      const marker = document.createElement("span");
      const digits = String(n).replace(/\d/g, (d) => (arabic ? "٠١٢٣٤٥٦٧٨٩"[Number(d)] : d));
      marker.textContent = ordered ? `${digits}. ` : "• ";
      n++;
      if (layout >= 2) marker.className = "ce-marker";
      else marker.style.cssText = "display:inline-block;min-width:1.4em;font-weight:600";
      li.insertBefore(marker, li.firstChild);
      (li as HTMLElement).style.listStyle = "none";
    });
    if (layout < 2) (list as HTMLElement).style.paddingRight = "0.6em";
  });
}
async function captureHtml(
  template: Pick<PublicTemplate, "margins" | "font_size" | "layout">,
  html: string,
  scale: number,
): Promise<{ canvas: HTMLCanvasElement; scale: number; keeps: Array<[number, number]> }> {
  const m = template.margins;
  const contentWidthPx = Math.round((A4_W_MM - m.left - m.right) * MM_TO_PX);

  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;z-index:-1;pointer-events:none";
  const style = document.createElement("style");
  style.textContent = CONTRACT_CSS + (template.layout >= 2 ? LAYOUT2_CSS : "");
  const el = document.createElement("div");
  el.className = "ce-root";
  el.dir = "rtl";
  el.style.width = `${contentWidthPx}px`;
  el.style.fontSize = `${template.font_size || 15}px`;
  el.innerHTML = html;
  materializeListMarkers(el, template.layout);
  host.appendChild(style);
  host.appendChild(el);
  document.body.appendChild(host);

  try {
    await ensureFonts();
    await Promise.all(
      Array.from(el.querySelectorAll("img")).map((img) => img.decode().catch(() => undefined)),
    );
    // ضبط الدقة حتى لا نتجاوز حدود مساحة الـ canvas على الجوال
    const h = el.scrollHeight;
    const safeScale = Math.min(scale, Math.sqrt(MAX_CANVAS_AREA / (contentWidthPx * Math.max(h, 1))));
    // مواضع الكتل التي لا تُقطع بين صفحتين
    const top0 = el.getBoundingClientRect().top;
    const keeps = Array.from(el.querySelectorAll("[data-keep]")).map((k): [number, number] => {
      const r = k.getBoundingClientRect();
      return [Math.floor((r.top - top0) * safeScale), Math.ceil((r.bottom - top0) * safeScale)];
    });
    // التوقيعان لا ينفردان بصفحة: ينتقل معهما آخر بند وعنوانه (إن كان قصيراً)
    const closing = el.querySelector("[data-closing]");
    let first = closing?.previousElementSibling;
    if (closing && first) {
      if (/^H[23]$/.test(first.previousElementSibling?.tagName ?? "")) first = first.previousElementSibling!;
      const a = first.getBoundingClientRect().top;
      const c = closing.getBoundingClientRect();
      if (c.top - a < 0.35 * A4_H_MM * MM_TO_PX) keeps.unshift([Math.floor((a - top0) * safeScale), Math.ceil((c.bottom - top0) * safeScale)]);
    }
    // العنوان لا يبقى وحده آخر الصفحة: معه سطران مما بعده
    if (template.layout >= 2) {
      const lines = 2 * 1.9 * (template.font_size || 15);
      el.querySelectorAll(".contract-body > h2, .contract-body > h3").forEach((h) => {
        const next = h.nextElementSibling;
        if (!next) return;
        const r = h.getBoundingClientRect();
        const n = next.getBoundingClientRect();
        keeps.push([Math.floor((r.top - top0) * safeScale), Math.ceil((Math.min(n.bottom, n.top + lines) - top0) * safeScale)]);
      });
    }
    const { default: html2canvas } = await import("html2canvas-pro");
    const canvas = await html2canvas(el, {
      scale: safeScale,
      backgroundColor: null,
      useCORS: true,
      logging: false,
      windowWidth: contentWidthPx + 40,
    });
    return { canvas, scale: safeScale, keeps };
  } finally {
    host.remove();
  }
}

/** يبحث عن سطر فارغ (شفاف) قريب من نقطة القطع لتجنّب قطع النص */
function findCut(ctx: CanvasRenderingContext2D, width: number, target: number, minY: number): number {
  const from = Math.max(minY, Math.floor(target - (target - minY) * 0.3));
  const h = target - from;
  if (h <= 0) return target;
  const data = ctx.getImageData(0, from, width, h).data;
  const step = 2;
  for (let row = h - 1; row >= 0; row--) {
    let blank = true;
    const off = row * width * 4;
    for (let x = 0; x < width; x += step) {
      if (data[off + x * 4 + 3] > 12) {
        blank = false;
        break;
      }
    }
    if (blank) return from + row;
  }
  return target;
}

function drawFooter(ctx: CanvasRenderingContext2D, text: string, pageW: number, y: number, pxPerMm: number) {
  ctx.save();
  ctx.direction = "rtl";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `${Math.round(3 * pxPerMm)}px ${FONT_STACK}`;
  const w = ctx.measureText(text).width + 6 * pxPerMm;
  const h = 5.5 * pxPerMm;
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.beginPath();
  ctx.roundRect(pageW / 2 - w / 2, y - h / 2, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = "#4b5563";
  ctx.fillText(text, pageW / 2, y);
  ctx.restore();
}

async function renderEditor(input: RenderInput, scale: number): Promise<RenderedPage[]> {
  const { template } = input;
  const m = template.margins;
  const bgSrc = input.overrideBackground !== undefined ? input.overrideBackground : template.background_url;
  const [{ canvas: content, scale: s, keeps }, bg] = await Promise.all([
    captureHtml(template, buildContractHtml(input), scale),
    bgSrc ? loadImage(bgSrc) : Promise.resolve(null),
  ]);
  const pxPerMm = MM_TO_PX * s;
  const pageW = Math.round(A4_W_MM * pxPerMm);
  const pageH = Math.round(A4_H_MM * pxPerMm);
  const top = Math.round(m.top * pxPerMm);
  const left = Math.round(m.left * pxPerMm);
  const avail = Math.max(50, pageH - top - Math.round(m.bottom * pxPerMm));

  const cctx = content.getContext("2d", { willReadFrequently: true })!;
  const slices: Array<[number, number]> = [];
  let y = 0;
  while (y < content.height - 1) {
    let end = y + avail;
    if (end >= content.height) end = content.height;
    else end = findCut(cctx, content.width, end, y + Math.floor(avail * 0.5));
    // نهاية الكتلة مقرّبة لأعلى، فقد تتجاوز آخر الصورة ببكسل دون أن تحتاج صفحة جديدة
    const keep = keeps.find(([a, b]) => a > y && a < end && Math.min(b, content.height) > end && b - a <= avail);
    if (keep) end = keep[0];
    slices.push([y, end]);
    y = end;
  }
  if (!slices.length) slices.push([0, Math.min(avail, content.height)]);

  const free = template.signature_placement === "free";
  const sig = free && input.signatureDataUrl ? await loadImage(input.signatureDataUrl) : null;
  const pages: RenderedPage[] = slices.map(([y0, y1], i) => {
    const page = newCanvas(pageW, pageH);
    const ctx = page.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageW, pageH);
    if (bg) ctx.drawImage(bg, 0, 0, pageW, pageH);
    ctx.drawImage(content, 0, y0, content.width, y1 - y0, left, top, content.width, y1 - y0);
    if (free && i === slices.length - 1)
      drawSignatureBox(ctx, pageW, pageH, pxPerMm, template, input.employee, sig, !template.show_employee_block);
    // مع الكليشة يُكتب رقم الصفحة فوق تذييلها مباشرة، لا فوق بياناته
    const fromBottom = template.letterhead
      ? template.letterhead.margins.bottom - 5
      : template.layout >= 2 && bg
        ? m.bottom - 5
        : m.bottom / 2;
    if (slices.length > 1) drawFooter(ctx, `صفحة ${i + 1} من ${slices.length}`, pageW, pageH - Math.max(6, fromBottom) * pxPerMm, pxPerMm);
    return { canvas: page, widthMm: A4_W_MM, heightMm: A4_H_MM };
  });
  content.width = content.height = 0;
  return pages;
}

// ---------------------------------------------------------------------------
// قوالب PDF
// ---------------------------------------------------------------------------
function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number, basePx: number) {
  let size = basePx;
  ctx.font = `600 ${size}px ${FONT_STACK}`;
  while (ctx.measureText(text).width > maxW && size > 6) {
    size -= 1;
    ctx.font = `600 ${size}px ${FONT_STACK}`;
  }
}

/** يرسم التوقيع (وبيانات الموظف اختيارياً) داخل المربع المحدد بالنسبة المئوية على الصفحة */
function drawSignatureBox(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pxPerMm: number,
  template: PublicTemplate,
  employee: EmployeeInfo,
  sig: HTMLImageElement | null,
  withInfo: boolean,
) {
  const b = template.signature_box;
  const bx = (b.x / 100) * w;
  const by = (b.y / 100) * h;
  const bw = (b.w / 100) * w;
  const bh = (b.h / 100) * h;
  const pad = bh * 0.06;
  let sigTop = by;
  if (withInfo) {
    const lines = [
      `الاسم: ${employee.name}`,
      `الهوية: ${employee.nationalId}   الجوال: ${employee.phone}`,
      ...(employee.email ? [`البريد: ${employee.email}`] : []),
      ...(employee.nationalAddress ? [`العنوان الوطني: ${employee.nationalAddress}`] : []),
      `الوظيفة: ${employee.role}   التاريخ: ${employee.date}`,
    ];
    const lineH = Math.min((bh * 0.5) / lines.length, 6 * pxPerMm);
    ctx.save();
    ctx.direction = "rtl";
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#111827";
    lines.forEach((t, k) => {
      fitText(ctx, t, bw - pad * 2, Math.round(lineH * 0.8));
      ctx.fillText(t, bx + bw - pad, by + pad + k * lineH);
    });
    ctx.restore();
    sigTop = by + pad + lines.length * lineH;
  }
  const sigH = by + bh - sigTop - pad;
  const sigW = bw - pad * 2;
  if (sig) {
    const r = Math.min(sigW / sig.naturalWidth, sigH / sig.naturalHeight);
    const dw = sig.naturalWidth * r;
    const dh = sig.naturalHeight * r;
    ctx.drawImage(sig, bx + bw - pad - dw, sigTop + (sigH - dh) / 2, dw, dh);
  } else {
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = "#9aa5b1";
    ctx.lineWidth = Math.max(1, pxPerMm * 0.3);
    ctx.strokeRect(bx + pad, sigTop, sigW, Math.max(sigH, 10));
    ctx.fillStyle = "#9aa5b1";
    ctx.direction = "rtl";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `${Math.round(4 * pxPerMm)}px ${FONT_STACK}`;
    ctx.fillText("مكان التوقيع", bx + bw / 2, sigTop + sigH / 2);
    ctx.restore();
  }
}

async function renderPdfPages(input: RenderInput, scale: number): Promise<RenderedPage[]> {
  const { template, employee, signatureDataUrl } = input;
  const urls = input.overridePages ?? template.page_urls;
  const imgs = await Promise.all(urls.map((u) => loadImage(u)));
  await ensureFonts();
  const sig = signatureDataUrl ? await loadImage(signatureDataUrl) : null;

  const pxPerMm = MM_TO_PX * Math.min(scale, 2.4);
  return imgs.map((img, i) => {
    const w = Math.round(A4_W_MM * pxPerMm);
    const h = Math.round((w * img.naturalHeight) / img.naturalWidth);
    const page = newCanvas(w, h);
    const ctx = page.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    if (i === imgs.length - 1) drawSignatureBox(ctx, w, h, pxPerMm, template, employee, sig, template.show_employee_block);
    return { canvas: page, widthMm: A4_W_MM, heightMm: (A4_W_MM * h) / w };
  });
}

// ---------------------------------------------------------------------------
// الواجهة العامة
// ---------------------------------------------------------------------------
export async function renderContractPages(input: RenderInput): Promise<RenderedPage[]> {
  const scale = input.scale ?? 2.4;
  const pages = await (input.template.mode === "pdf" ? renderPdfPages(input, scale) : renderEditor(input, scale));
  if (input.association && !associationInline(input.template)) {
    pages.push(
      await renderApprovalPage(
        input.association,
        {
          name: input.employee.name,
          nationalId: input.employee.nationalId,
          role: input.employee.role,
          year: input.vars["السنة"] ?? "",
          signedDate: input.employee.date,
        },
        input.template.logo_url,
        input.template.letterhead,
        scale,
      ),
    );
  }
  return pages;
}

export interface ApprovalPageInfo {
  name: string;
  nationalId: string;
  role: string;
  year: string | number;
  signedDate: string;
}

/** صفحة اعتماد مستقلة تحمل توقيع الجمعية، تُضاف بعد آخر صفحة من العقد */
async function renderApprovalPage(
  a: AssociationInfo,
  c: ApprovalPageInfo,
  logoUrl: string | null | undefined,
  letterhead: Letterhead | null | undefined,
  scale: number,
): Promise<RenderedPage> {
  const margins = letterhead?.margins ?? { top: 25, right: 20, bottom: 25, left: 20 };
  const bg = letterhead ? await loadImage(letterhead.url) : null;
  const html = `
    ${logoUrl && !letterhead ? `<div style="text-align:center;margin-bottom:18px"><img src="${escapeHtml(logoUrl)}" alt="الشعار" style="height:80px;max-width:60%;object-fit:contain;display:inline-block" /></div>` : ""}
    <h2 style="text-align:center">اعتماد العقد وتوقيع الطرف الأول</h2>
    <p>اعتمدت ${escapeHtml(a.orgName)} العقد المبرم مع <b>${escapeHtml(c.name)}</b>، رقم الهوية/الإقامة ${escapeHtml(c.nationalId)}، بوظيفة ${escapeHtml(c.role)} لسنة ${escapeHtml(String(c.year))}، والموقّع من الطرف الثاني بتاريخ ${escapeHtml(c.signedDate)}. وتُعد هذه الصفحة جزءاً من العقد.</p>
    ${associationHtml(a, 90)}`;
  const { canvas, scale: s } = await captureHtml({ margins, font_size: 15, layout: 1 }, html, scale);
  const pxPerMm = MM_TO_PX * s;
  const page = newCanvas(A4_W_MM * pxPerMm, A4_H_MM * pxPerMm);
  const ctx = page.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, page.width, page.height);
  if (bg) ctx.drawImage(bg, 0, 0, page.width, page.height);
  ctx.drawImage(canvas, Math.round(margins.left * pxPerMm), Math.round(margins.top * pxPerMm));
  canvas.width = canvas.height = 0;
  return { canvas: page, widthMm: A4_W_MM, heightMm: A4_H_MM };
}

/**
 * إضافة صفحة الاعتماد إلى ملف العقد الأصلي كما هو (عندما يكون نص القالب قد تغيّر بعد توقيع الموظف،
 * فلا يصح إعادة إصدار العقد من القالب الجديد).
 */
export async function appendApprovalPage(
  original: { pdf: Blob; image: Blob },
  a: AssociationInfo,
  info: ApprovalPageInfo,
  logoUrl: string | null,
  letterhead: Letterhead | null,
): Promise<{ pdf: Blob; image: Blob }> {
  const page = await renderApprovalPage(a, info, logoUrl, letterhead, 2.4);
  const jpg = await new Promise<Blob | null>((r) => page.canvas.toBlob(r, "image/jpeg", 0.92));
  if (!jpg) throw new Error("تعذر إنشاء صفحة الاعتماد");
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.load(await original.pdf.arrayBuffer());
  const img = await doc.embedJpg(await jpg.arrayBuffer());
  const w = (A4_W_MM * 72) / 25.4;
  const h = (A4_H_MM * 72) / 25.4;
  doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  const pdf = new Blob([(await doc.save()) as BlobPart], { type: "application/pdf" });

  const url = URL.createObjectURL(original.image);
  try {
    const prev = await loadImage(url);
    const prevCanvas = newCanvas(prev.naturalWidth, prev.naturalHeight);
    prevCanvas.getContext("2d")!.drawImage(prev, 0, 0);
    // بنفس عرض صورة العقد الأصلية
    const scaled = newCanvas(prev.naturalWidth, (prev.naturalWidth * page.canvas.height) / page.canvas.width);
    scaled.getContext("2d")!.drawImage(page.canvas, 0, 0, scaled.width, scaled.height);
    const pages: RenderedPage[] = [prevCanvas, scaled].map((canvas) => ({ canvas, widthMm: A4_W_MM, heightMm: A4_H_MM }));
    const image = await pagesToImage(pages);
    releasePages([...pages, page]);
    return { pdf, image };
  } finally {
    imageCache.delete(url);
    URL.revokeObjectURL(url);
  }
}

export async function pagesToPdf(pages: RenderedPage[], title = "عقد"): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const first = pages[0];
  const pdf = new jsPDF({
    unit: "mm",
    format: [first.widthMm, first.heightMm],
    orientation: "portrait",
    compress: true,
  });
  pdf.setProperties({ title, creator: "منصة توقيع العقود" });
  pages.forEach((p, i) => {
    if (i > 0) pdf.addPage([p.widthMm, p.heightMm], "portrait");
    pdf.addImage(p.canvas, "JPEG", 0, 0, p.widthMm, p.heightMm, undefined, "FAST");
  });
  return pdf.output("blob");
}

/** صورة واحدة عالية الدقة تجمع كل صفحات العقد */
export async function pagesToImage(pages: RenderedPage[], quality = 0.9): Promise<Blob> {
  const gap = 16;
  const w = Math.max(...pages.map((p) => p.canvas.width));
  const totalH = pages.reduce((s, p) => s + p.canvas.height, 0) + gap * (pages.length - 1);
  const f = Math.min(1, Math.sqrt(MAX_CANVAS_AREA / (w * totalH)));
  const out = newCanvas(w * f, totalH * f);
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(0, 0, out.width, out.height);
  let y = 0;
  for (const p of pages) {
    ctx.drawImage(p.canvas, 0, y * f, p.canvas.width * f, p.canvas.height * f);
    y += p.canvas.height + gap;
  }
  const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/jpeg", quality));
  out.width = out.height = 0;
  if (!blob) throw new Error("تعذر إنشاء صورة العقد");
  return blob;
}

export async function pagesToPreviewUrls(pages: RenderedPage[]): Promise<string[]> {
  return Promise.all(
    pages.map(
      (p) =>
        new Promise<string>((resolve, reject) =>
          p.canvas.toBlob(
            (b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error("preview failed"))),
            "image/jpeg",
            0.85,
          ),
        ),
    ),
  );
}

export function releasePages(pages: RenderedPage[]) {
  pages.forEach((p) => {
    p.canvas.width = 0;
    p.canvas.height = 0;
  });
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

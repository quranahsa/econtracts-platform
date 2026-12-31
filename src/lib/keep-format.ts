"use client";
/**
 * لصق نص منسق (Word وGoogle Docs وExcel) مع الإبقاء على تنسيقه كما هو:
 * الأحجام والعريض والألوان والمحاذاة والتباعد والمسافات والجداول وأرقام البنود.
 * نوع الخط وحده لا يُنقل: العقد كله بخط واحد مضمّن يظهر على كل الأجهزة.
 */
import { continueNumbering } from "./tidy-html";

const BLOCKS = "p,div,h1,h2,h3,h4,h5,h6,ul,ol,li,table,blockquote,pre,section,article,hr";
const BLOCK_TAG = /^(P|DIV|H[1-6]|UL|OL|LI|TABLE|BLOCKQUOTE|PRE|SECTION|ARTICLE|HR)$/;
const HEADING = /^H[1-6]$/;
/** سطر Word "المفرد" بالنسبة لحجم الخط */
const SINGLE_LINE = 1.45;

/** نص منسوخ من برنامج مكتبي: تنسيقه مقصود */
export function isOfficeHtml(html: string): boolean {
  return /class="?Mso|mso-[a-z]|urn:schemas-microsoft-com|docs-internal-guid|\bSCXW\d|name="?Generator"? content="?(Microsoft|LibreOffice)/i.test(html);
}

const isBlock = (n: Node): n is HTMLElement => n.nodeType === 1 && BLOCK_TAG.test((n as Element).tagName);
const squash = (s: string) => s.replace(/[\u00a0\s]+/g, " ").trim();

/** أي طول CSS إلى نقاط (pt)، وهي وحدة Word */
export function toPt(v: string, base = 11): number | null {
  const m = /^(-?[\d.]+)(pt|px|cm|mm|in|pc|em|rem|%)?$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const k = { pt: 1, px: 0.75, cm: 28.3465, mm: 2.83465, in: 72, pc: 12, em: base, rem: 12, "%": base / 100 }[m[2] ?? "pt"]!;
  return Number.isFinite(n) && (m[2] || n === 0) ? n * k : null;
}
const half = (n: number) => Math.round(n * 2) / 2;

// ---------------------------------------------------------------------------
// أنماط Word المكتوبة في <style>
// ---------------------------------------------------------------------------
interface Level {
  format: string;
  text: string | null;
}

/** ينقل أنماط الأصناف (p.MsoNormal…) إلى العناصر نفسها، ويعيد تعريف القوائم */
function inlineStylesheet(doc: Document): Map<string, Level> {
  const css = Array.from(doc.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .join("\n")
    .replace(/<!--|-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const levels = new Map<string, Level>();
  const inherited = new Map<Element, string>();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    const list = /^@list\s+(l\d+):level(\d+)$/.exec(selector);
    if (list) {
      levels.set(`${list[1]}:${list[2]}`, {
        format: /mso-level-number-format:\s*"?([^;"]+)/.exec(m[2])?.[1].trim() ?? "decimal",
        text: /mso-level-text:\s*"?([^;"]*)/.exec(m[2])?.[1].replace(/\\/g, "").trim() ?? null,
      });
    }
    if (selector.startsWith("@")) continue;
    for (const one of selector.split(",")) {
      if (!/^[a-z0-9]*(\.[\w-]+)?$/i.test(one.trim()) || !one.trim()) continue;
      doc.body.querySelectorAll(one.trim()).forEach((el) => inherited.set(el, `${inherited.get(el) ?? ""};${m[2]}`));
    }
  }
  inherited.forEach((style, el) => el.setAttribute("style", `${style};${el.getAttribute("style") ?? ""}`));
  return levels;
}

// ---------------------------------------------------------------------------
// تنسيق الحروف
// ---------------------------------------------------------------------------
interface Format {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  size: number | null;
  color: string;
  background: string;
  script: "" | "sub" | "sup";
}
type Run = { f: Format; text: string } | { node: Node };

const DARK = /^(black|initial|inherit|currentcolor|rgba?\((\d|1\d|2\d|3[0-3]), ?(\d|1\d|2\d|3[0-9]), ?(\d|[1-4]\d)(, ?1)?\)|#000(000)?)$/i;
const NO_FILL = /^(transparent|white|initial|inherit|none|#fff(fff)?|rgb\(255, ?255, ?255\)|rgba\(.*, ?0\))$/i;

function formatOf(node: Node): Format {
  const f: Format = { bold: false, italic: false, underline: false, size: null, color: "", background: "", script: "" };
  const chain: HTMLElement[] = [];
  for (let e = node.parentElement; e; e = e.parentElement) chain.unshift(e);
  for (const e of chain) {
    const s = e.style;
    if (/^(B|STRONG|TH)$/.test(e.tagName)) f.bold = true;
    if (/^(I|EM)$/.test(e.tagName)) f.italic = true;
    if (e.tagName === "U") f.underline = true;
    if (e.tagName === "SUB" || s.verticalAlign === "sub") f.script = "sub";
    if (e.tagName === "SUP" || s.verticalAlign === "super") f.script = "sup";
    if (s.fontWeight) f.bold = /^bold/.test(s.fontWeight) || Number(s.fontWeight) >= 600;
    if (s.fontStyle) f.italic = s.fontStyle === "italic" || s.fontStyle.startsWith("oblique");
    if (/underline/.test(s.textDecorationLine || s.textDecoration) && e.tagName !== "A") f.underline = true;
    const size = s.fontSize && toPt(s.fontSize, f.size ?? 11);
    if (size) f.size = half(size);
    if (s.color) f.color = DARK.test(s.color) ? "" : s.color;
    if (s.backgroundColor && !/^(P|DIV|LI|TD|TH|H[1-6])$/.test(e.tagName)) f.background = NO_FILL.test(s.backgroundColor) ? "" : s.backgroundColor;
  }
  return f;
}

function collectRuns(block: HTMLElement): Run[] {
  const runs: Run[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const text = (n.nodeValue ?? "").replace(/[\t\r\n ]+/g, " ");
      if (text) runs.push({ f: formatOf(n), text });
      return;
    }
    if (n.nodeType !== 1) return;
    const e = n as HTMLElement;
    if (e.tagName === "BR") return void runs.push({ node: e.ownerDocument.createElement("br") });
    if (e.tagName === "IMG") {
      if (!/^(data:image|https?:)/i.test(e.getAttribute("src") ?? "")) return;
      const img = e.ownerDocument.createElement("img");
      for (const k of ["src", "alt", "width", "height"]) if (e.getAttribute(k)) img.setAttribute(k, e.getAttribute(k)!);
      return void runs.push({ node: img });
    }
    if (isBlock(e)) {
      // فقرات داخل بند واحد: أسطر متتابعة
      if (/^(UL|OL|TABLE)$/.test(e.tagName)) return;
      if (runs.some((r) => "text" in r && r.text.trim())) runs.push({ node: e.ownerDocument.createElement("br") });
    }
    if (e.style.display === "none") return;
    e.childNodes.forEach(walk);
  };
  block.childNodes.forEach(walk);

  // {{المتغير}} المقسوم بين تنسيقين لا يُعبّأ: يأخذ تنسيق أوله
  let open: Format | null = null;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (!("text" in r)) continue;
    if (open) {
      const end = r.text.search(/\}(?!\})/);
      if (end >= 0 && end < r.text.length - 1) runs.splice(i + 1, 0, { f: r.f, text: r.text.slice(end + 1) });
      if (end >= 0) r.text = r.text.slice(0, end + 1);
      r.f = open;
      // }} نفسها قد تكون مقسومة
      const next = runs[i + 1];
      if (end >= 0 && !(!/\}\}$/.test(r.text) && next && "text" in next && next.text.startsWith("}"))) open = null;
    } else if (/\{[^{}]*\}?$/.test(r.text)) open = r.f;
  }

  const out: Run[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if ("text" in r && last && "text" in last && JSON.stringify(last.f) === JSON.stringify(r.f)) last.text += r.text;
    else out.push(r);
  }
  const blank = (r?: Run) => r && ("text" in r ? !squash(r.text) : (r.node as Element).tagName === "BR");
  while (blank(out[0])) out.shift();
  while (blank(out[out.length - 1])) out.pop();
  if (out[0] && "text" in out[0]) out[0].text = out[0].text.replace(/^[ \u00a0]+/, "");
  return out;
}

/** يعيد بناء محتوى الفقرة بوسوم بسيطة. الحجم المشترك يوضع على الفقرة ليتبعه رقم البند */
function writeRuns(target: HTMLElement, runs: Run[], heading: boolean) {
  const doc = target.ownerDocument;
  const texts = runs.filter((r): r is { f: Format; text: string } => "text" in r && Boolean(squash(r.text)));
  const sizes = new Set(texts.map((r) => r.f.size));
  const common = sizes.size === 1 ? texts[0].f.size : null;
  const plainHeading = heading && texts.length > 0 && texts.every((r) => !r.f.bold);
  if (common) target.style.fontSize = `${common}pt`;
  if (plainHeading) target.style.fontWeight = "normal";
  for (const r of runs) {
    if ("node" in r) {
      target.append(r.node);
      continue;
    }
    let n: Node = doc.createTextNode(r.text);
    const wrap = (tag: string) => {
      const e = doc.createElement(tag);
      e.append(n);
      n = e;
      return e;
    };
    if (r.f.script) wrap(r.f.script);
    if (r.f.underline) wrap("u");
    if (r.f.italic) wrap("em");
    if (r.f.bold && (!heading || plainHeading)) wrap("strong");
    const size = r.f.size && r.f.size !== common ? `${r.f.size}pt` : "";
    if (size || r.f.color || r.f.background || (heading && !plainHeading && !r.f.bold)) {
      const s = wrap("span").style;
      if (size) s.fontSize = size;
      if (r.f.color) s.color = r.f.color;
      if (r.f.background) s.backgroundColor = r.f.background;
      if (heading && !r.f.bold) s.fontWeight = "normal";
    }
    target.append(n);
  }
}

// ---------------------------------------------------------------------------
// تنسيق الفقرة
// ---------------------------------------------------------------------------
function copyParagraphStyle(from: HTMLElement, to: HTMLElement, opts: { indent: boolean }) {
  const s = from.style;
  const align = s.textAlign || from.getAttribute("align") || "";
  if (/^(center|left|justify)$/.test(align)) to.style.textAlign = align;
  const lh = s.lineHeight;
  const word = /class="Mso|mso-/.test(`class="${from.className}" ${from.getAttribute("style") ?? ""}`);
  if (lh && lh !== "normal") {
    const pt = /[a-z]$/.test(lh) ? toPt(lh) : null;
    const ratio = lh.endsWith("%") ? Number.parseFloat(lh) / 100 : Number(lh);
    if (pt) to.style.lineHeight = `${half(pt)}pt`;
    else if (ratio > 0) to.style.lineHeight = String(Math.round((word ? ratio * SINGLE_LINE : Math.max(ratio, SINGLE_LINE)) * 100) / 100);
  } else if (word) {
    to.style.lineHeight = String(SINGLE_LINE);
  }
  for (const side of ["marginTop", "marginBottom"] as const) {
    const v = s[side] === "auto" ? null : toPt(s[side] || "x");
    if (v !== null && v >= 0) to.style[side] = `${half(Math.min(v, 72))}pt`;
  }
  if (!opts.indent) return;
  const right = toPt(s.marginRight || "0") ?? 0;
  const left = toPt(s.marginLeft || "0") ?? 0;
  const first = toPt(s.textIndent || "0") ?? 0;
  if (right > 0) to.style.marginRight = `${half(Math.min(right, 200))}pt`;
  if (left > 0) to.style.marginLeft = `${half(Math.min(left, 200))}pt`;
  if (first && right + first >= 0) to.style.textIndent = `${half(Math.min(first, 100))}pt`;
}

// ---------------------------------------------------------------------------
// القوائم
// ---------------------------------------------------------------------------
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const toNumber = (s: string) => Number(s.replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d))));
const toArabic = (n: number) => String(n).replace(/\d/g, (d) => ARABIC_DIGITS[Number(d)]);
const LETTERS: Record<string, string> = {
  "arabic-alpha": "أبتثجحخدذرزسشصضطظعغفقكلمنهوي",
  "arabic-abjad": "أبجدهوزحطيكلمنسعفصقرشتثخذضظغ",
  "alpha-lower": "abcdefghijklmnopqrstuvwxyz",
  "alpha-upper": "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
};

interface WordItem {
  id: string;
  list: string;
  level: number;
  /** نص الرقم كما كتبه Word، إن وُجد */
  marker: string | null;
  start: number | null;
}
const MSO_LIST = /mso-list:\s*(l\d+)\s+level(\d+)\s+(lfo\d+)/i;

/** بنود Word فقرات تحمل رقمها نصاً، أو <ol> تُقطع عند كل فقرة بينها */
function wordItem(el: Element): WordItem | null {
  const m = MSO_LIST.exec(el.getAttribute("style") ?? "");
  if (!m) return null;
  const ignore = Array.from(el.querySelectorAll("span")).find((s) => /mso-list:\s*Ignore/i.test(s.getAttribute("style") ?? ""));
  const marker = ignore ? squash(ignore.textContent ?? "") : null;
  ignore?.remove();
  const parent = el.parentElement;
  const first = el.tagName === "LI" && parent?.querySelector(":scope > li") === el;
  const start = first && parent?.tagName === "OL" && parent.hasAttribute("start") ? Number(parent.getAttribute("start")) : null;
  return { id: `${m[1]}:${m[3]}`, list: m[1], level: Number(m[2]), marker, start };
}

class WordLists {
  private counters = new Map<string, number[]>();
  constructor(private levels: Map<string, Level>) {}

  /** نوع البند ورقمه. text: رقم بصيغة لا تعرفها قوائم المتصفح (أ- أو 1-1) فيبقى نصاً كما كُتب */
  next(it: WordItem, rtl: boolean, tag: string | null): { kind: "ul" } | { kind: "ol"; n: number; arabic: boolean } | { kind: "text"; text: string } {
    const def = this.levels.get(`${it.list}:${it.level}`);
    const digits = it.marker && /^([\d٠-٩]+)\.$/.exec(it.marker);
    if (it.marker !== null) {
      if (!digits && !/[\p{L}\p{N}]/u.test(it.marker.replace(/^[oاn§]$/i, ""))) return { kind: "ul" };
    } else if (def?.format === "bullet" || tag === "UL") return { kind: "ul" };

    const c = this.counters.get(it.id) ?? [];
    const at = it.level - 1;
    let n = (c[at] ?? 0) + 1;
    if (digits) n = toNumber(digits[1]);
    else if (it.start && it.start > n) n = it.start;
    c[at] = n;
    c.length = it.level;
    for (let i = 0; i < at; i++) c[i] ??= 1;
    this.counters.set(it.id, c);

    if (digits) return { kind: "ol", n, arabic: rtl || /[٠-٩]/.test(digits[1]) };
    if (it.marker) return { kind: "text", text: it.marker };
    const plain = !def?.text || def.text === `%${it.level}.`;
    if (plain && (!def || def.format === "decimal" || def.format === "arabic-indic" || def.format === "hindi-numbers")) return { kind: "ol", n, arabic: rtl };
    const one = (i: number) => {
      const letters = LETTERS[this.levels.get(`${it.list}:${i}`)?.format ?? ""];
      const v = c[i - 1] ?? 1;
      return letters?.[v - 1] ?? (rtl ? toArabic(v) : String(v));
    };
    return { kind: "text", text: (def?.text || `%${it.level}.`).replace(/%(\d)/g, (_, i: string) => one(Number(i))) };
  }
}

const isRtl = (el: Element) => (el.closest("[dir]")?.getAttribute("dir") ?? "").toLowerCase() === "rtl" || /[\u0600-\u06ff]/.test(el.textContent ?? "");

/** يفك قوائم Word إلى بنود متتابعة ليُعاد تركيبها بأرقامها الصحيحة */
function flattenWordLists(root: HTMLElement) {
  root.querySelectorAll("ol,ul").forEach((l) => {
    if (!l.isConnected || l.parentElement?.closest("ol,ul") || !Array.from(l.querySelectorAll("li")).some((li) => MSO_LIST.test(li.getAttribute("style") ?? ""))) return;
    const items: Element[] = [];
    const walk = (list: Element) =>
      Array.from(list.children).forEach((c) => {
        if (/^(OL|UL)$/.test(c.tagName)) return walk(c);
        const sub = Array.from(c.children).filter((x) => /^(OL|UL)$/.test(x.tagName));
        items.push(c);
        sub.forEach(walk);
      });
    walk(l);
    const flat = items.map((li) => {
      const p = l.ownerDocument.createElement("p");
      for (const a of ["style", "class", "dir", "align"]) if (li.getAttribute(a)) p.setAttribute(a, li.getAttribute(a)!);
      const it = wordItem(li);
      if (it) p.dataset.item = JSON.stringify(it);
      p.dataset.tag = li.parentElement?.tagName ?? "";
      return p;
    });
    items.forEach((li, i) => flat[i].append(...Array.from(li.childNodes).filter((c) => !/^(OL|UL)$/.test((c as Element).tagName ?? ""))));
    l.replaceWith(...flat);
  });
}

// ---------------------------------------------------------------------------
// التحويل
// ---------------------------------------------------------------------------
function convertTable(t: HTMLTableElement, convert: (from: HTMLElement, to: HTMLElement) => void): HTMLElement {
  const doc = t.ownerDocument;
  const out = doc.createElement("table");
  out.style.borderCollapse = "collapse";
  const width = t.style.width || t.getAttribute("width") || "";
  out.style.width = /%$/.test(width) ? width : "100%";
  if (/^(center|left)$/.test(t.getAttribute("align") ?? "")) out.style.margin = "0 auto";
  const body = out.appendChild(doc.createElement("tbody"));
  const total = Math.max(1, ...Array.from(t.rows).map((r) => Array.from(r.cells).reduce((n, c) => n + (c.offsetWidth || Number(c.getAttribute("width")) || 0), 0)));
  for (const row of Array.from(t.rows)) {
    const tr = body.appendChild(doc.createElement("tr"));
    for (const c of Array.from(row.cells)) {
      const td = tr.appendChild(doc.createElement(c.tagName === "TH" ? "th" : "td"));
      for (const k of ["colspan", "rowspan"]) if (Number(c.getAttribute(k)) > 1) td.setAttribute(k, c.getAttribute(k)!);
      const w = Number(c.getAttribute("width"));
      if (w && total > 1) td.style.width = `${Math.round((w / total) * 100)}%`;
      let bordered = false;
      for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
        const style = c.style[`border${side}Style`];
        if (!style || style === "none") continue;
        bordered = true;
        td.style[`border${side}`] = `${Math.max(1, Math.round((toPt(c.style[`border${side}Width`]) ?? 0.75) / 0.75))}px ${style === "solid" ? "solid" : style} ${c.style[`border${side}Color`] || "#000"}`;
      }
      if (!bordered) td.style.border = Number(t.getAttribute("border")) > 0 && !/none/.test(c.style.border) ? "1px solid #000" : "0";
      td.style.padding = "3px 7px";
      const bg = c.style.backgroundColor || c.getAttribute("bgcolor") || "";
      if (bg && !NO_FILL.test(bg)) td.style.backgroundColor = bg;
      const va = c.style.verticalAlign || c.getAttribute("valign") || "";
      if (/^(middle|bottom)$/.test(va)) td.style.verticalAlign = va;
      convert(c, td);
    }
  }
  return out;
}

/** يحوّل HTML من Word (أو أي مصدر منسق) إلى وسوم بسيطة تحمل نفس التنسيق */
export function keepFormatting(html: string): string {
  const doc = new DOMParser().parseFromString(html.replace(/windowtext/gi, "black"), "text/html");
  const levels = inlineStylesheet(doc);
  doc.querySelectorAll("style,script,meta,link,title,button,svg,xml,head").forEach((e) => e.remove());
  const lists = new WordLists(levels);
  flattenWordLists(doc.body);

  const convert = (from: HTMLElement, to: HTMLElement) => {
    let loose: Node[] = [];
    // قوائم Word المفتوحة، من الأعلى للأعمق
    let stack: Array<{ el: HTMLElement; id: string; level: number; last: number }> = [];
    const flush = () => {
      if (!loose.length) return;
      const p = doc.createElement("p");
      loose[0].parentNode!.insertBefore(p, loose[0]);
      p.append(...loose);
      loose = [];
      block(p);
    };
    const paragraph = (el: HTMLElement) => {
      const raw = el.dataset.item;
      const item: WordItem | null = raw ? JSON.parse(raw) : wordItem(el);
      const heading = HEADING.test(el.tagName);
      const runs = collectRuns(el);
      if (!runs.length) {
        // سطر فارغ مقصود في Word: مسافة بين الفقرات
        if (to.lastElementChild && /Mso|mso-/.test(el.outerHTML)) {
          const gap = to.appendChild(doc.createElement("p"));
          copyParagraphStyle(el, gap, { indent: false });
          gap.append(doc.createElement("br"));
          stack = [];
        }
        return;
      }
      const mark = item ? lists.next(item, isRtl(el), el.dataset.tag ?? null) : null;
      if (item && mark && mark.kind !== "text") {
        while (stack.length && stack[stack.length - 1].level > item.level) stack.pop();
        let top = stack[stack.length - 1];
        const n = mark.kind === "ol" ? mark.n : 0;
        const fits = top && top.level === item.level && top.id === item.id && top.el.tagName.toLowerCase() === mark.kind && (mark.kind === "ul" || top.last + 1 === n);
        if (!fits) {
          if (top && top.level === item.level) stack.pop();
          const list = doc.createElement(mark.kind);
          if (n > 1) list.setAttribute("start", String(n));
          if (mark.kind === "ol" && mark.arabic) list.style.listStyleType = "arabic-indic";
          const parent = stack[stack.length - 1]?.el.lastElementChild;
          (parent ?? to).append(list);
          if (!parent) {
            // يبدأ الرقم من موضعه في Word
            const at = (toPt(el.style.marginRight || "0") ?? 0) + (toPt(el.style.textIndent || "0") ?? 0);
            if (at > 2) list.style.marginRight = `${half(Math.min(at, 200))}pt`;
          }
          top = { el: list, id: item.id, level: item.level, last: n };
          stack.push(top);
        }
        top.last = n;
        const li = top.el.appendChild(doc.createElement("li"));
        copyParagraphStyle(el, li, { indent: false });
        writeRuns(li, runs, false);
        return;
      }
      stack = [];
      if (mark?.kind === "text") {
        const head = runs.find((r) => "text" in r) as { f: Format; text: string } | undefined;
        if (head) runs.unshift({ f: { ...head.f, underline: false, background: "" }, text: `${mark.text} ` });
      }
      const out = doc.createElement(heading ? (el.tagName === "H1" ? "h2" : "h3") : "p");
      copyParagraphStyle(el, out, { indent: true });
      writeRuns(out, runs, heading);
      to.append(out);
    };
    /** قوائم المصادر الأخرى (Google Docs وWord على الويب) تبقى بأرقامها */
    const list = (el: HTMLElement, into: HTMLElement) => {
      const out = doc.createElement(el.tagName.toLowerCase());
      const start = Number(el.getAttribute("start"));
      if (el.tagName === "OL" && start > 0) out.setAttribute("start", String(start));
      if (/arabic-indic/.test(el.style.listStyleType)) out.style.listStyleType = "arabic-indic";
      for (const c of Array.from(el.children) as HTMLElement[]) {
        if (/^(OL|UL)$/.test(c.tagName)) {
          list(c, (out.lastElementChild as HTMLElement) ?? out);
          continue;
        }
        if (c.tagName !== "LI") continue;
        const runs = collectRuns(c);
        const nested = Array.from(c.querySelectorAll<HTMLElement>("ol,ul")).filter((l) => l.parentElement?.closest("li") === c);
        if (!runs.length && !nested.length) continue;
        const li = out.appendChild(doc.createElement("li"));
        copyParagraphStyle((c.querySelector(":scope > p") as HTMLElement) ?? c, li, { indent: false });
        writeRuns(li, runs, false);
        nested.forEach((l) => list(l, li));
      }
      if (out.children.length) into.append(out);
    };
    const block = (n: HTMLElement) => {
      if (/^(P|H[1-6])$/.test(n.tagName)) return paragraph(n);
      stack = [];
      if (n.tagName === "TABLE") return void to.append(convertTable(n as HTMLTableElement, convert));
      if (/^(OL|UL)$/.test(n.tagName)) return list(n, to);
      if (n.tagName !== "HR") convertChildren(n);
    };
    const convertChildren = (parent: HTMLElement) => {
      for (const n of Array.from(parent.childNodes)) {
        if (n.nodeType === 8) continue;
        if (isBlock(n)) {
          flush();
          block(n);
        } else if (n.nodeType === 1 && (n as Element).querySelector(BLOCKS)) {
          // غلاف سطري حول فقرات كاملة
          flush();
          convertChildren(n as HTMLElement);
        } else if (loose.length || squash(n.textContent ?? "") || (n as Element).querySelector?.("img") || (n as Element).tagName === "IMG") loose.push(n);
      }
      flush();
    };
    convertChildren(from);
  };

  const out = doc.createElement("div");
  convert(doc.body, out);
  while (out.lastElementChild && !squash(out.lastElementChild.textContent ?? "") && !out.lastElementChild.querySelector("img,td")) out.lastElementChild.remove();
  continueNumbering(out);
  return out.innerHTML;
}

"use client";
/**
 * ترتيب نص العقد الملصوق (من محادثات الذكاء الاصطناعي وWord وصفحات الويب):
 * خط وحجم واحد، ترقيم بجانب النص، عناوين موحدة، وبلا خلفيات أو أسطر فارغة.
 * لا يحذف شيئاً من الكلام، ويُبقي ما يضيفه شريط الأدوات (عريض، مائل، تسطير، محاذاة، قوائم).
 */

const BLOCK = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "TABLE", "BLOCKQUOTE", "PRE", "SECTION", "ARTICLE", "HR"]);
const BLOCK_SELECTOR = [...BLOCK].join(",").toLowerCase();
const KEEP_INLINE = new Set(["STRONG", "EM", "U", "BR", "IMG", "SUB", "SUP"]);
const ARTICLE_HEADING = /^(المادة|البند|الفصل|الملحق|التمهيد|تمهيد|ملحق)(\s|:|$)/;
const ORDINAL = /^(المادة|البند|الفصل)\s*(\(|\d|[٠-٩]|ال)/;
const SIGNATURE_LINE = /^\{\{\s*(التوقيع|توقيع_الجمعية)\s*\}\}$/;
const NOTES_HEADING = /^(ملاحظات|ملاحظة)\s+(للمراجعة|المراجعة|على العقد)\s*:?$/;
/** "أولاً: الطرف الأول" في سطر وحده */
const PARTY_HEADING = /^(أولا|ثانيا|ثالثا|رابعا|خامسا|سادسا|سابعا|ثامنا|تاسعا|عاشرا)ً?\s*[:\-–]\s*[^،؛:()]{2,45}:?$/;
const TITLE = /^(عقد|اتفاقية)\s.{1,55}$/;
/** بند مكتوب ترقيمه في النص: 1-1 أو 1. أو 2) */
const NUMBERED_LINE = /^[\d٠-٩]{1,2}\s*([-./)]\s*[\d٠-٩]{1,2}\s*[-.)]?|[-.)])\s+\S/;
/** فقرة أطول من هذا ليست عنواناً */
const HEADING_MAX = 90;

const textOf = (n: Node) => (n.textContent ?? "").replace(/[\u00a0\s]+/g, " ").trim();
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
const isBlock = (n: Node): n is HTMLElement => n.nodeType === 1 && BLOCK.has((n as Element).tagName);
const isBold = (w: string) => w === "bold" || w === "bolder" || Number(w) >= 600;

function unwrap(el: Element) {
  el.replaceWith(...Array.from(el.childNodes));
}

function rename(el: Element, tag: string): HTMLElement {
  const n = el.ownerDocument.createElement(tag);
  n.append(...Array.from(el.childNodes));
  el.replaceWith(n);
  return n;
}

/** العناصر داخل السطر: يبقى العريض والمائل والتسطير فقط */
function cleanInline(body: HTMLElement) {
  for (const el of Array.from(body.querySelectorAll<HTMLElement>("*"))) {
    if (BLOCK.has(el.tagName) || el.closest("table") === el || /^(TBODY|THEAD|TFOOT|TR|TD|TH|COL|COLGROUP|CAPTION)$/.test(el.tagName)) continue;
    const s = el.style;
    const w = s.fontWeight;
    const bold = w ? isBold(w) : el.tagName === "B" || el.tagName === "STRONG";
    const italic = s.fontStyle ? s.fontStyle === "italic" : el.tagName === "I" || el.tagName === "EM";
    const underline = el.tagName === "U" || (el.tagName !== "A" && /underline/.test(s.textDecorationLine || s.textDecoration));
    if (el.tagName === "BR" || el.tagName === "IMG" || el.tagName === "SUB" || el.tagName === "SUP") continue;
    // عنصر سطري يحيط بفقرات كاملة (مثل Google Docs) لا يحمل تنسيقاً مقصوداً
    if (!el.querySelector(BLOCK_SELECTOR)) {
      for (const [on, tag] of [[bold, "strong"], [italic, "em"], [underline, "u"]] as const) {
        if (!on) continue;
        const wrap = el.ownerDocument.createElement(tag);
        wrap.append(...Array.from(el.childNodes));
        el.append(wrap);
      }
    }
    unwrap(el);
  }
}

function cleanAttributes(body: HTMLElement) {
  for (const el of Array.from(body.querySelectorAll<HTMLElement>("*"))) {
    const align = el.style.textAlign || el.getAttribute("align") || "";
    const keep: Record<string, string> = {};
    const names = el.tagName === "IMG" ? ["src", "alt", "width", "height"] : el.tagName === "OL" ? ["start"] : ["colspan", "rowspan"];
    for (const k of names) if (el.getAttribute(k)) keep[k] = el.getAttribute(k)!;
    const cell = el.tagName === "TD" || el.tagName === "TH";
    const border = cell ? el.style.border : "";
    const arabicDigits = el.tagName === "OL" && el.style.listStyleType === "arabic-indic";
    for (const a of Array.from(el.attributes)) el.removeAttribute(a.name);
    for (const [k, v] of Object.entries(keep)) el.setAttribute(k, v);
    if (/^(center|left|justify)$/.test(align) && (isBlock(el) || cell)) el.style.textAlign = align;
    if (arabicDigits) el.style.listStyleType = "arabic-indic";
    if (cell && (border || el.closest("table")?.querySelector("th"))) {
      el.style.border = border || "1px solid #cfd8d5";
      el.style.padding = "6px 10px";
    }
  }
}

/** النص السائب والأسطر المفصولة بـ br بين الفقرات يصبح فقرات */
function wrapLoose(parent: HTMLElement) {
  let run: Node[] = [];
  const flush = (before: Node | null) => {
    if (run.some((n) => textOf(n) || (n as Element).tagName === "IMG" || (n as Element).querySelector?.("img"))) {
      const p = parent.ownerDocument.createElement("p");
      parent.insertBefore(p, before);
      p.append(...run);
    } else run.forEach((n) => (n as ChildNode).remove());
    run = [];
  };
  for (const n of Array.from(parent.childNodes)) {
    if (isBlock(n)) flush(n);
    else run.push(n);
  }
  flush(null);
}

/** يفكّ الأغلفة (div وsection) إلى فقرات متتابعة */
function flatten(parent: HTMLElement) {
  for (let el = parent.querySelector("div,section,article,blockquote,pre"); el; el = parent.querySelector("div,section,article,blockquote,pre")) {
    if (Array.from(el.childNodes).some(isBlock)) {
      wrapLoose(el as HTMLElement);
      unwrap(el);
    } else {
      const align = (el as HTMLElement).style.textAlign;
      const p = rename(el, "p");
      if (align) p.style.textAlign = align;
    }
  }
}

/** بند القائمة سطر واحد يبدأ بجانب رقمه: تُفك الفقرات داخله وتبقى القوائم الفرعية */
function cleanLists(body: HTMLElement) {
  body.querySelectorAll("li").forEach((li) => {
    const blocks = Array.from(li.children).filter((c) => /^(P|H[1-6])$/.test(c.tagName));
    blocks.forEach((b) => {
      let prev = b.previousSibling;
      while (prev && !textOf(prev) && (prev as Element).tagName !== "IMG") prev = prev.previousSibling;
      if (prev && !/^(UL|OL)$/.test((prev as Element).tagName ?? "")) b.before(li.ownerDocument.createElement("br"));
      unwrap(b);
    });
    while (li.firstChild && !textOf(li.firstChild) && (li.firstChild as Element).tagName !== "IMG" && !(li.firstChild as Element).querySelector?.("img")) {
      li.firstChild.remove();
    }
  });
  body.querySelectorAll("li").forEach((li) => {
    if (!textOf(li) && !li.querySelector("img")) li.remove();
  });
  body.querySelectorAll("ul,ol").forEach((l) => {
    if (!l.children.length) l.remove();
  });
}

/** فقرة فيها سطر فارغ (br مكرر) أو متغير توقيع في سطر مستقل: تُقسم فقرات */
function splitParagraphs(body: HTMLElement) {
  body.querySelectorAll("p").forEach((p) => {
    if (p.closest("li,table")) return;
    const lines: Node[][] = [[]];
    for (const n of Array.from(p.childNodes)) {
      if ((n as Element).tagName === "BR") lines.push([]);
      else lines[lines.length - 1].push(n);
    }
    if (lines.length < 2) return;
    const txt = lines.map((l) => l.map((n) => n.textContent ?? "").join("").replace(/[\u00a0\s]+/g, " ").trim());
    const lone = (i: number) => SIGNATURE_LINE.test(txt[i]) || isHeading(txt[i]) || NOTES_HEADING.test(txt[i]) || (i === 0 && TITLE.test(txt[i]));
    const out: Node[][] = [];
    let open = false;
    lines.forEach((l, i) => {
      if (!txt[i] && !l.some((n) => (n as Element).tagName === "IMG")) {
        open = false;
        return;
      }
      if (open && !lone(i) && !NUMBERED_LINE.test(txt[i])) out[out.length - 1].push(p.ownerDocument.createElement("br"), ...l);
      else out.push(l);
      open = !lone(i);
    });
    const align = p.style.textAlign;
    p.replaceWith(
      ...out.map((nodes) => {
        const q = p.ownerDocument.createElement("p");
        if (align) q.style.textAlign = align;
        q.append(...nodes);
        return q;
      }),
    );
  });
}

function isHeading(t: string): boolean {
  if (!t || t.length > HEADING_MAX || /[.،؛]$/.test(t)) return false;
  if (PARTY_HEADING.test(t)) return true;
  if (!ARTICLE_HEADING.test(t)) return false;
  // "المادة الأولى: …" أو "التمهيد:" أو "الملحق"، لا جملة تبدأ بالكلمة نفسها
  return ORDINAL.test(t) || /^(الملحق|التمهيد|تمهيد|ملحق)(\s*(رقم)?\s*\(?[\d٠-٩]*\)?)?\s*(:.*)?$/.test(t);
}

function unboldAll(el: Element) {
  el.querySelectorAll("strong").forEach(unwrap);
}

const boldLength = (el: Element) => Array.from(el.querySelectorAll("strong")).reduce((n, b) => n + textOf(b).length, 0);

function headingsAndWeight(body: HTMLElement) {
  body.querySelectorAll("h1").forEach((h) => {
    const align = h.style.textAlign;
    const n = rename(h, "h2");
    if (align) n.style.textAlign = align;
  });
  body.querySelectorAll("h4,h5,h6").forEach((h) => rename(h, "h3"));
  Array.from(body.children).forEach((el, i) => {
    if (el.tagName !== "P") return;
    const t = textOf(el);
    if (i === 0 && TITLE.test(t)) rename(el, "h2").style.textAlign = "center";
    else if (isHeading(t) || NOTES_HEADING.test(t)) rename(el, "h3");
  });
  body.querySelectorAll("h2,h3").forEach(unboldAll);
  // متن أغلبه عريض: العريض هنا أثر من اللصق لا تمييز مقصود
  const texts = Array.from(body.querySelectorAll("p,li")).filter((e) => !e.closest("table"));
  const total = texts.reduce((n, e) => n + textOf(e).length, 0);
  if (total > 200 && texts.reduce((n, e) => n + boldLength(e), 0) > total * 0.6) {
    texts.forEach((e) => {
      const t = textOf(e).length;
      if (t > 40 && boldLength(e) >= t * 0.9) unboldAll(e);
    });
  }
}

function dropEmpty(body: HTMLElement) {
  body.querySelectorAll("strong,em,u,sub,sup").forEach((e) => {
    if (!(e.textContent ?? "") && !e.querySelector("img,br")) e.remove();
  });
  body.querySelectorAll("p,h2,h3").forEach((e) => {
    if (!textOf(e) && !e.querySelector("img")) e.remove();
  });
  // مسافات مكررة وغير منقسمة
  const w = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) w.currentNode.nodeValue = (w.currentNode.nodeValue ?? "").replace(/[\u00a0\t\r\n ]+/g, " ");
}

const BULLET_LINE = /^[•●▪◦*\-–]\s*\S/;

/**
 * قائمة مرقمة قطعتها نقاط فرعية (1، ثم نقاط، ثم 1 من جديد): تكمل رقم ما قبلها.
 * الرقم المكتوب صراحة في القائمة (start) لا يتغير.
 */
export function continueNumbering(body: HTMLElement) {
  let last = 0;
  let between = false;
  for (const el of Array.from(body.children)) {
    if (el.tagName === "OL") {
      if (between && last && !el.hasAttribute("start")) el.setAttribute("start", String(last + 1));
      last = (Number(el.getAttribute("start")) || 1) + Array.from(el.children).filter((c) => c.tagName === "LI").length - 1;
      between = false;
    } else if (el.tagName === "UL" || (el.tagName === "P" && (BULLET_LINE.test(textOf(el)) || (between && !textOf(el))))) between = true;
    else last = 0;
  }
}

export function tidyContractHtml(html: string): string {
  const doc = parse(html);
  const body = doc.body;
  doc.querySelectorAll("style,script,meta,link,title,button,svg").forEach((e) => e.remove());
  const c = doc.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
  const comments: Comment[] = [];
  while (c.nextNode()) comments.push(c.currentNode as Comment);
  comments.forEach((x) => x.remove());

  cleanInline(body);
  flatten(body);
  cleanAttributes(body);
  body.querySelectorAll("hr").forEach((e) => e.remove());
  wrapLoose(body);
  // عنوان طويل = فقرات لُصقت داخل سطر عنوان
  body.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6").forEach((h) => {
    if (textOf(h).length > HEADING_MAX * 1.5) rename(h, "p");
  });
  splitParagraphs(body);
  cleanLists(body);
  headingsAndWeight(body);
  dropEmpty(body);
  continueNumbering(body);
  body.normalize();
  return body.innerHTML.replace(/> (?=<(p|h2|h3|ol|ul|li|table)\b)/g, ">").replace(/ (<\/(p|h2|h3|li)>)/g, "$1");
}

/** نص عادي (بما فيه رموز Markdown التي تنسخها بعض التطبيقات) إلى HTML */
export function plainToHtml(text: string): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "$1");
  const out: string[] = [];
  const stack: Array<{ tag: "ol" | "ul"; indent: number }> = [];
  const close = (to = 0) => {
    while (stack.length > to) out.push(`</li></${stack.pop()!.tag}>`);
  };
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line || /^([-*_])\1{2,}$/.test(line)) continue;
    const m = /^(?:([\d٠-٩]{1,3})[.)-]|[*•●▪◦-])\s+(.+)$/.exec(line);
    if (m) {
      const indent = raw.length - raw.trimStart().length;
      const tag = m[1] ? "ol" : "ul";
      while (stack.length && stack[stack.length - 1].indent > indent) close(stack.length - 1);
      const top = stack[stack.length - 1];
      if (top && top.indent === indent && top.tag === tag) out.push("</li>");
      else {
        if (top && top.indent === indent) close(stack.length - 1);
        const n = m[1] ? Number(m[1].replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))) : 1;
        out.push(n > 1 ? `<ol start="${n}">` : `<${tag}>`);
        stack.push({ tag, indent });
      }
      out.push(`<li>${esc(m[2])}`);
      continue;
    }
    close();
    const h = /^(#{1,6})\s+(.+)$/.exec(line);
    out.push(h ? `<h${h[1].length === 1 ? 2 : 3}>${esc(h[2])}</h${h[1].length === 1 ? 2 : 3}>` : `<p>${esc(line)}</p>`);
  }
  close();
  return out.join("");
}

/** هل في النص آثار لصق تحتاج ترتيباً؟ */
export function looksUntidy(html: string): boolean {
  // الأحجام بالنقاط (pt) اختارها المستخدم أو جاءت من Word، وليست أثر لصق
  return /style="[^"]*(font-family|font-size:\s*[\d.]+(px|r?em|%))|<(code|font|pre)\b|<li[^>]*>\s*<(p|div|h\d)\b/i.test(html);
}

function notesStart(body: HTMLElement): Element | null {
  return Array.from(body.children).find((e) => NOTES_HEADING.test(textOf(e))) ?? null;
}

/** ملاحظات الذكاء الاصطناعي في آخر النص، وليست من العقد */
export function hasReviewNotes(html: string): boolean {
  return /ملاحظ/.test(html) && notesStart(parse(html).body) !== null;
}

export function removeReviewNotes(html: string): string {
  const body = parse(html).body;
  const start = notesStart(body);
  if (!start) return html;
  // ما بعد عنوان الملاحظات، ما عدا متغيرات التوقيع إن جاءت بعدها
  for (let n: ChildNode | null = start; n; ) {
    const next: ChildNode | null = n.nextSibling;
    if (!SIGNATURE_LINE.test(textOf(n))) n.remove();
    n = next;
  }
  return body.innerHTML;
}

/** الفراغات التي تركها الذكاء الاصطناعي: [يحتاج تحديد: …] */
export function openPlaceholders(html: string): string[] {
  if (!html.includes("[")) return [];
  return [...textOf(parse(html).body).matchAll(/\[\s*يحتاج[^\]]*\]/g)].map((m) => m[0]);
}

const BLANK_RUN = /[_ـ]{3,}|[.…]{4,}|…{2,}/;
const PARTY_ONLY = /^(التوقيعات?|(ال)?طرف\s+(ال)?(أول|اول|ثاني|ثانٍ))\s*:?$/;

/** أسطر التوقيع المكتوبة يدوياً آخر النص، مثل «الطرف الأول: … — التوقيع: ____» */
function manualSignatureBlocks(body: HTMLElement): Element[] {
  const found: Element[] = [];
  let signed = false;
  for (const el of Array.from(body.children).reverse()) {
    const t = textOf(el);
    const rest = t.replace(new RegExp(BLANK_RUN.source, "g"), "").replace(/\s+/g, " ").trim();
    const blank = BLANK_RUN.test(t);
    const line = blank && (!rest || (rest.length <= 140 && /(التوقيع|الختم|الاسم|التاريخ|الصفة|الطرف)/.test(rest)));
    if (t && !SIGNATURE_LINE.test(t) && !line && !PARTY_ONLY.test(t)) break;
    if (blank && /التوقيع/.test(rest)) signed = true;
    found.unshift(el);
  }
  return signed ? found : [];
}

export function manualSignatureLines(html: string): string[] {
  if (!BLANK_RUN.test(html)) return [];
  return manualSignatureBlocks(parse(html).body)
    .map(textOf)
    .filter((t) => t && !SIGNATURE_LINE.test(t));
}

/** يضع خاتمة الطرفين مكان أسطر التوقيع اليدوية */
export function replaceManualSignatures(html: string): string {
  const body = parse(html).body;
  const blocks = manualSignatureBlocks(body);
  if (!blocks.length) return html;
  blocks.forEach((b) => b.remove());
  return `${body.innerHTML}<p>{{توقيع_الجمعية}}</p><p>{{التوقيع}}</p>`;
}

/** بيانات الموظف وتوقيعه مكتوبة في النص، فجدول البيانات أسفل العقد تكرار لها */
export function statesEmployee(html: string): boolean {
  return ["الاسم", "الهوية", "التوقيع"].every((k) => new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`).test(html));
}

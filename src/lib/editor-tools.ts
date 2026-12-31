"use client";
/** عمليات التحديد والتنسيق في محرر العقد (RichEditor) */
import { toPt } from "./keep-format";

const TEXT_BLOCK = "p,h1,h2,h3,h4,h5,h6,li,div,td,th";
const PX_PER_PT = 96 / 72;

const elementOf = (n: Node | null) => (n && n.nodeType !== 1 ? n.parentElement : (n as Element | null));

export function currentRange(root: HTMLElement): Range | null {
  const sel = window.getSelection();
  return sel?.rangeCount && root.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0) : null;
}

/** الفقرة أو البند الذي فيه النقطة */
export function blockAt(root: HTMLElement, node: Node | null): HTMLElement | null {
  const b = elementOf(node)?.closest<HTMLElement>(TEXT_BLOCK);
  return b && b !== root && root.contains(b) ? b : null;
}

function textNodes(root: HTMLElement, range: Range): Text[] {
  const out: Text[] = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const t = w.currentNode as Text;
    if (!range.intersectsNode(t) || !t.data) continue;
    if (t === range.endContainer && range.endOffset === 0) continue;
    if (t === range.startContainer && range.startOffset === t.length) continue;
    out.push(t);
  }
  return out;
}

export function selectedBlocks(root: HTMLElement, range: Range): HTMLElement[] {
  const found = new Set<HTMLElement>();
  if (range.collapsed) {
    const b = blockAt(root, range.startContainer);
    if (b) found.add(b);
  } else
    for (const t of textNodes(root, range)) {
      const b = t.data.trim() ? blockAt(root, t) : null;
      if (b) found.add(b);
    }
  return [...found];
}

/** نص الفقرة دون قوائمها الفرعية */
function ownTexts(block: HTMLElement): Text[] {
  const r = document.createRange();
  r.selectNodeContents(block);
  return textNodes(block, r).filter((t) => t.data.trim() && blockAt(block.parentElement!, t) === block);
}

/** المؤشر بلا تحديد يعني الفقرة كلها */
export function selectParagraph(root: HTMLElement): Range | null {
  const range = currentRange(root);
  if (!range?.collapsed) return range;
  const block = blockAt(root, range.startContainer);
  const texts = block ? ownTexts(block) : [];
  if (!texts.length) return range;
  const r = document.createRange();
  r.setStart(texts[0], 0);
  r.setEnd(texts[texts.length - 1], texts[texts.length - 1].length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  return r;
}

export const sizeAt = (node: Node | null): number | null => {
  const e = elementOf(node);
  return e ? Math.round((Number.parseFloat(getComputedStyle(e).fontSize) / PX_PER_PT) * 2) / 2 : null;
};

const inlineSize = (e: HTMLElement) => (e.style.fontSize ? toPt(e.style.fontSize) : null);

/** حجم واحد لكل نص الفقرة يوضع على الفقرة نفسها، ليأخذه رقم البند أيضاً */
function hoistSize(block: HTMLElement) {
  const texts = ownTexts(block);
  if (!texts.length) return;
  const sizes = new Set(
    texts.map((t) => {
      for (let e = t.parentElement; e && e !== block; e = e.parentElement) if (inlineSize(e)) return inlineSize(e);
      return null;
    }),
  );
  const [size] = sizes;
  if (sizes.size !== 1 || !size) return;
  // القوائم الفرعية ترث حجم البند، فيثبت حجمها قبل تغييره
  block.querySelectorAll<HTMLElement>("li").forEach((li) => {
    if (!li.style.fontSize) li.style.fontSize = `${sizeAt(li)}pt`;
  });
  for (const t of texts)
    for (let e = t.parentElement; e && e !== block; ) {
      const up: HTMLElement | null = e.parentElement;
      if (e.style.fontSize) {
        e.style.fontSize = "";
        if (!e.getAttribute("style")) e.removeAttribute("style");
        if (e.tagName === "SPAN" && !e.attributes.length) e.replaceWith(...Array.from(e.childNodes));
      }
      e = up;
    }
  block.style.fontSize = `${size}pt`;
}

/** execCommand لا يعرف إلا سبعة أحجام: يُستخدم علامة ثم تُستبدل بالحجم المطلوب */
export function applySize(root: HTMLElement, pt: number) {
  const range = selectParagraph(root);
  if (!range) return;
  const blocks = selectedBlocks(root, range);
  document.execCommand("styleWithCSS", false, "false");
  document.execCommand("fontSize", false, "7");
  root.querySelectorAll("font[size='7']").forEach((f) => {
    const s = document.createElement("span");
    s.style.fontSize = `${pt}pt`;
    const color = f.getAttribute("color");
    if (color) s.style.color = color;
    s.append(...Array.from(f.childNodes));
    s.querySelectorAll<HTMLElement>("[style*='font-size']").forEach((e) => (e.style.fontSize = ""));
    f.replaceWith(s);
    reselect(range, s);
  });
  blocks.forEach((b) => b.isConnected && hoistSize(b));
}

/** استبدال العناصر قد يُفقد التحديد */
function reselect(range: Range, el: Element) {
  const sel = window.getSelection()!;
  if (sel.rangeCount && el.isConnected && !sel.isCollapsed) return;
  if (range.startContainer.isConnected && !range.collapsed) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

// ---------------------------------------------------------------------------
// نسخ التنسيق
// ---------------------------------------------------------------------------
export interface CopiedFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  size: number;
  color: string;
  background: string;
  /** تنسيق الفقرة، إن كان المنسوخ منه فقرة كاملة أو مجرد مؤشر داخلها */
  block: { tag: string; css: Record<string, string> } | null;
}
const PARAGRAPH_CSS = ["textAlign", "lineHeight", "marginTop", "marginBottom", "marginRight", "marginLeft", "textIndent"] as const;

const coversBlock = (block: HTMLElement, range: Range) => {
  const texts = ownTexts(block);
  return texts.length > 0 && texts.every((t) => range.intersectsNode(t)) && range.comparePoint(texts[0], texts[0].data.search(/\S/)) >= 0 &&
    range.comparePoint(texts[texts.length - 1], texts[texts.length - 1].data.trimEnd().length) <= 0;
};

export function copyFormat(root: HTMLElement): CopiedFormat | null {
  const range = currentRange(root);
  if (!range) return null;
  const first = range.collapsed ? range.startContainer : (textNodes(root, range).find((t) => t.data.trim()) ?? range.startContainer);
  const el = elementOf(first)!;
  const block = blockAt(root, first);
  const cs = getComputedStyle(el);
  const f: CopiedFormat = {
    bold: Number(cs.fontWeight) >= 600,
    italic: cs.fontStyle === "italic",
    underline: false,
    size: sizeAt(el) ?? 12,
    color: "",
    background: "",
    block: null,
  };
  for (let e: HTMLElement | null = el as HTMLElement; e && e !== root; e = e.parentElement) {
    if (e.tagName === "U" || /underline/.test(e.style.textDecorationLine)) f.underline = true;
    f.color ||= e.style.color || e.getAttribute("color") || "";
    if (e !== block) f.background ||= e.style.backgroundColor;
    if (e === block) break;
  }
  if (block && (range.collapsed || coversBlock(block, range))) {
    f.block = { tag: block.tagName, css: Object.fromEntries(PARAGRAPH_CSS.map((k) => [k, block.style[k]])) };
  }
  return f;
}

export function applyFormat(root: HTMLElement, f: CopiedFormat) {
  const wholeParagraph = currentRange(root)?.collapsed;
  const range = selectParagraph(root);
  if (!range) return;
  let blocks = selectedBlocks(root, range);
  if (f.block) {
    const { tag, css } = f.block;
    const targets = blocks.filter((b) => wholeParagraph || blocks.length > 1 || coversBlock(b, range));
    blocks = blocks.map((b) => {
      if (!targets.includes(b)) return b;
      let to = b;
      // البند يبقى بنداً برقمه، والفقرة تصبح عنواناً أو العكس
      if (/^(P|DIV|H\d)$/.test(b.tagName) && /^(P|H\d)$/.test(tag) && b.tagName !== tag) {
        to = document.createElement(tag);
        if (b.getAttribute("style")) to.setAttribute("style", b.getAttribute("style")!);
        to.append(...Array.from(b.childNodes));
        b.replaceWith(to);
      }
      const sameKind = (to.tagName === "LI") === (tag === "LI");
      for (const k of PARAGRAPH_CSS) {
        if (!sameKind && /^(margin(Left|Right)|textIndent)$/.test(k)) continue;
        to.style[k] = css[k] ?? "";
      }
      to.style.fontWeight = "";
      return to;
    });
    const sel = window.getSelection()!;
    const texts = blocks.flatMap(ownTexts);
    if (targets.length && !range.startContainer.isConnected && texts.length) sel.setBaseAndExtent(texts[0], 0, texts[texts.length - 1], texts[texts.length - 1].length);
    else if (sel.isCollapsed) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  document.execCommand("styleWithCSS", false, "true");
  // إزالة لون النص وتظليله السابقين، ثم وضع المنسوخ
  const base = getComputedStyle(root).color;
  document.execCommand("foreColor", false, f.color || base);
  document.execCommand("hiliteColor", false, f.background || "transparent");
  document.execCommand("styleWithCSS", false, "false");
  for (const [cmd, on] of [["bold", f.bold], ["italic", f.italic], ["underline", f.underline]] as const) {
    if (document.queryCommandState(cmd) !== on) document.execCommand(cmd);
    if (document.queryCommandState(cmd) !== on) document.execCommand(cmd);
  }
  applySize(root, f.size);
  root.querySelectorAll<HTMLElement>("span[style]").forEach((s) => {
    if (!f.color && s.style.color === base) s.style.color = "";
    if (s.style.backgroundColor === "transparent" || s.style.backgroundColor === "rgba(0, 0, 0, 0)") s.style.backgroundColor = "";
    if (!s.getAttribute("style")) s.replaceWith(...Array.from(s.childNodes));
  });
}

// ---------------------------------------------------------------------------
// أرقام البنود
// ---------------------------------------------------------------------------
const items = (l: Element) => Array.from(l.children).filter((c) => c.tagName === "LI");
const startOf = (l: Element) => Number(l.getAttribute("start") ?? 1) || 1;
export const endOf = (l: Element) => startOf(l) + items(l).length - 1;

export function numberedItem(root: HTMLElement, node: Node | null): HTMLLIElement | null {
  const li = elementOf(node)?.closest("li");
  return li && root.contains(li) && li.parentElement?.tagName === "OL" ? li : null;
}
export const itemNumber = (li: HTMLLIElement) => startOf(li.parentElement!) + items(li.parentElement!).indexOf(li);
export const hasArabicDigits = (li: HTMLLIElement) => li.parentElement!.style.listStyleType === "arabic-indic";

/** يغيّر رقم البند ويكمل ما بعده من الرقم الجديد؛ ما قبله لا يتغير */
export function setItemNumber(li: HTMLLIElement, n: number) {
  const list = li.parentElement as HTMLElement;
  const all = items(list);
  const at = all.indexOf(li);
  if (itemNumber(li) === n) return;
  if (at > 0) {
    const rest = list.cloneNode(false) as HTMLElement;
    rest.append(...all.slice(at));
    list.after(rest);
    list.style.marginBottom = "0.25em";
    rest.setAttribute("start", String(n));
  } else list.setAttribute("start", String(n));
}

/** آخر رقم في القائمة المرقمة السابقة من نفس المستوى */
export function previousNumber(root: HTMLElement, li: HTMLLIElement): number | null {
  const list = li.parentElement!;
  const depth = (e: Element) => {
    let d = 0;
    for (let p = e.parentElement; p && p !== root; p = p.parentElement) if (/^(OL|UL)$/.test(p.tagName)) d++;
    return d;
  };
  const all = Array.from(root.querySelectorAll("ol")).filter((l) => depth(l) === depth(list));
  const prev = all[all.indexOf(list as HTMLOListElement) - 1];
  return prev ? endOf(prev) : null;
}

// ---------------------------------------------------------------------------
// النسخ واللصق داخل المحرر
// ---------------------------------------------------------------------------
export const OWN_MARK = "data-econtracts-copy";

/** المنسوخ من المحرر نفسه يحمل وسومه كما هي، لا الأنماط المحسوبة التي يضيفها المتصفح */
export function selectionHtml(root: HTMLElement, range: Range): string {
  const box = document.createElement("div");
  box.append(range.cloneContents());
  for (let e = elementOf(range.commonAncestorContainer); e && e !== root; e = e.parentElement) {
    const block = /^(P|DIV|H\d|LI|TD|TH|TR|TBODY|TABLE)$/.test(e.tagName);
    if (block && !(/^(P|H\d)$/.test(e.tagName) && coversBlock(e as HTMLElement, range))) continue;
    const w = e.cloneNode(false) as Element;
    w.append(...Array.from(box.childNodes));
    box.append(w);
  }
  return `<div ${OWN_MARK}="1">${box.innerHTML}</div>`;
}

/** يدرج فقرات كاملة عند المؤشر دون أن يضيف المتصفح عليها أنماطاً */
export function insertBlocks(root: HTMLElement, html: string) {
  const box = document.createElement("template");
  box.innerHTML = html;
  const nodes = Array.from(box.content.childNodes);
  if (!nodes.length) return;
  const last = nodes[nodes.length - 1];
  const range = currentRange(root);
  if (!range) {
    root.append(...nodes);
  } else {
    const replaced = !range.collapsed;
    if (replaced) range.deleteContents();
    const cell = elementOf(range.startContainer)?.closest("td,th");
    const box2: Element = cell && root.contains(cell) ? cell : root;
    let top: Node | null = range.startContainer;
    if (top === box2) top = box2.childNodes[range.startOffset - 1] ?? null;
    while (top && top.parentNode !== box2) top = top.parentNode;
    if (!top) box2.prepend(...nodes);
    else {
      const el = top as HTMLElement;
      const inside = top.contains(range.startContainer);
      if (inside && /^(OL|UL)$/.test(el.tagName)) {
        let li: Node | null = range.startContainer;
        while (li && li.parentNode !== el) li = li.parentNode;
        const all = items(el);
        const after = li ? all.slice(all.indexOf(li as HTMLElement) + 1) : [];
        if (after.length) {
          const rest = el.cloneNode(false) as HTMLElement;
          if (el.tagName === "OL") rest.setAttribute("start", String(startOf(el) + all.length - after.length));
          rest.append(...after);
          el.after(rest);
        }
        if (li && !li.textContent?.trim()) (li as Element).remove();
      } else if (inside && !/^(TABLE|HR|IMG|BR)$/.test(el.tagName ?? "")) {
        const tail = document.createRange();
        tail.setStart(range.startContainer, range.startOffset);
        tail.setEndAfter(top);
        const rest = tail.extractContents();
        if (rest.textContent?.trim()) el.after(rest);
      }
      // ما بقي فارغاً من آخر المحدد
      const tailEnd = replaced ? el.nextElementSibling : null;
      if (tailEnd && !tailEnd.textContent?.trim() && !tailEnd.querySelector("img,td")) tailEnd.remove();
      el.after(...nodes);
      if (!el.textContent?.trim() && !el.querySelector?.("img,td")) el.remove();
    }
  }
  const r = document.createRange();
  r.selectNodeContents(last);
  r.collapse(false);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  elementOf(last)?.scrollIntoView({ block: "nearest" });
}

// ---------------------------------------------------------------------------
// التراجع: تعديلات المحرر المباشرة لا يعرفها تراجع المتصفح
// ---------------------------------------------------------------------------
export interface Snapshot {
  html: string;
  caret: [number, number] | null;
}

export function takeSnapshot(root: HTMLElement): Snapshot {
  const r = currentRange(root);
  const at = (node: Node, offset: number) => {
    const c = document.createRange();
    c.setStart(root, 0);
    c.setEnd(node, offset);
    return c.toString().length;
  };
  return { html: root.innerHTML, caret: r ? [at(r.startContainer, r.startOffset), at(r.endContainer, r.endOffset)] : null };
}

export function restoreSnapshot(root: HTMLElement, s: Snapshot) {
  root.innerHTML = s.html;
  if (!s.caret) return;
  const find = (offset: number): [Node, number] => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let left = offset;
    let last: Text | null = null;
    while (w.nextNode()) {
      last = w.currentNode as Text;
      if (left <= last.length) return [last, left];
      left -= last.length;
    }
    return last ? [last, last.length] : [root, 0];
  };
  const [a, b] = [find(s.caret[0]), find(s.caret[1])];
  window.getSelection()?.setBaseAndExtent(a[0], a[1], b[0], b[1]);
}

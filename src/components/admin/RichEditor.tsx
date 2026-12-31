"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Heading2,
  Heading3,
  Italic,
  Paintbrush,
  List,
  ListOrdered,
  Pilcrow,
  Plus,
  Redo2,
  RemoveFormatting,
  Underline,
  Undo2,
  WandSparkles,
} from "lucide-react";
import { cn, CONTRACT_VARIABLES } from "@/lib/utils";
import { sanitizeHtml } from "@/lib/contract-engine";
import { plainToHtml, tidyContractHtml } from "@/lib/tidy-html";
import { isOfficeHtml, keepFormatting } from "@/lib/keep-format";
import {
  applyFormat,
  applySize,
  copyFormat,
  currentRange,
  hasArabicDigits,
  insertBlocks,
  itemNumber,
  numberedItem,
  OWN_MARK,
  previousNumber,
  restoreSnapshot,
  selectedBlocks,
  selectionHtml,
  setItemNumber,
  sizeAt,
  takeSnapshot,
  type CopiedFormat,
  type Snapshot,
} from "@/lib/editor-tools";
import { REPRESENTATIVE_VARIABLES } from "@/lib/custom-variables";
import CustomVariablesModal from "./CustomVariablesModal";
import { useAdmin } from "./AdminShell";

/** أحجام Word بالنقاط */
const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36];

interface Props {
  value: string;
  onChange: (html: string) => void;
  /** بعد لصق نص من عدة فقرات أو الضغط على «ترتيب النص» */
  onTidied: (html: string) => void;
  fontSize?: number;
}

/**
 * محرر نصوص متقدم (contentEditable) مع شريط أدوات وإدراج المتغيرات الديناميكية.
 * يحفظ HTML يتم دمج المتغيرات فيه وقت التوقيع.
 */
export default function RichEditor({ value, onChange, onTidied, fontSize = 15 }: Props) {
  const { settings } = useAdmin();
  const [managing, setManaging] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const lastHtml = useRef<string>("");
  const savedRange = useRef<Range | null>(null);
  /** ما عند المؤشر: حجم الخط ورقم البند */
  const [at, setAt] = useState<{ size: number | null; number: number | null; arabic: boolean; previous: number | null }>({ size: null, number: null, arabic: false, previous: null });
  const [painter, setPainter] = useState<{ format: CopiedFormat; sticky: boolean } | null>(null);
  /** آخر لصق بالطريقتين، ليبدّل المستخدم بينهما */
  const [pasted, setPasted] = useState<{ source: string; kept: boolean; before: Snapshot } | null>(null);

  // ----------------------------------------------------------------- التراجع
  const history = useRef<{ list: Snapshot[]; at: number; typing: number }>({ list: [], at: -1, typing: 0 });
  const record = useCallback((typing = false) => {
    const h = history.current;
    const el = ref.current;
    if (!el) return;
    const s = takeSnapshot(el);
    if (h.list[h.at]?.html === s.html) return;
    const now = Date.now();
    const merge = typing && h.at > 0 && h.at === h.list.length - 1 && now - h.typing < 900;
    h.list = h.list.slice(0, merge ? h.at : h.at + 1).concat(s).slice(-100);
    h.at = h.list.length - 1;
    h.typing = typing ? now : 0;
  }, []);

  useEffect(() => {
    document.execCommand("defaultParagraphSeparator", false, "p");
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (el && value !== lastHtml.current) {
      el.innerHTML = sanitizeHtml(value);
      lastHtml.current = value;
      record();
    }
  }, [value, record]);

  const readCaret = useCallback(() => {
    const el = ref.current;
    const r = el && currentRange(el);
    if (!el || !r) return;
    savedRange.current = r.cloneRange();
    const node = r.collapsed ? r.startContainer : (r.startContainer.nodeType === 1 ? r.startContainer.childNodes[r.startOffset] : null) ?? r.startContainer;
    const li = numberedItem(el, r.startContainer);
    setAt({ size: sizeAt(node), number: li ? itemNumber(li) : null, arabic: li ? hasArabicDigits(li) : false, previous: li ? previousNumber(el, li) : null });
  }, []);

  useEffect(() => {
    document.addEventListener("selectionchange", readCaret);
    return () => document.removeEventListener("selectionchange", readCaret);
  }, [readCaret]);

  useEffect(() => {
    if (!painter) return;
    const cancel = (e: KeyboardEvent) => e.key === "Escape" && setPainter(null);
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [painter]);

  const emit = (typing = false) => {
    const html = ref.current?.innerHTML ?? "";
    if (html === lastHtml.current) return;
    record(typing);
    lastHtml.current = html;
    onChange(html);
  };

  const travel = (step: -1 | 1) => {
    const h = history.current;
    const s = h.list[h.at + step];
    if (!s || !ref.current) return;
    h.at += step;
    h.typing = 0;
    ref.current.focus();
    restoreSnapshot(ref.current, s);
    lastHtml.current = ref.current.innerHTML;
    setPasted(null);
    onChange(lastHtml.current);
    readCaret();
  };

  const restoreSelection = () => {
    ref.current?.focus();
    const sel = window.getSelection();
    if (savedRange.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
  };

  /** تعديل على مكان المؤشر أو النص المحدد */
  const edit = (fn: (root: HTMLElement) => void) => {
    restoreSelection();
    fn(ref.current!);
    emit();
    readCaret();
  };
  const exec = (cmd: string, arg?: string) => edit(() => document.execCommand(cmd, false, arg));
  const insertVariable = (key: string) => exec("insertText", `{{${key}}}`);

  const clearFormat = () =>
    edit((root) => {
      const r = currentRange(root);
      const blocks = r ? selectedBlocks(root, r) : [];
      document.execCommand("removeFormat");
      blocks.forEach((b) => b.removeAttribute("style"));
    });

  const tidyAll = () => {
    const before = ref.current?.innerHTML ?? "";
    setPasted(null);
    onTidied(tidyContractHtml(before));
  };

  // ----------------------------------------------------------------- رقم البند
  const editItem = (fn: (li: HTMLLIElement) => void) =>
    edit((root) => {
      const li = numberedItem(root, savedRange.current?.startContainer ?? null);
      if (li) fn(li);
    });
  const changeNumber = (n: number) => {
    if (Number.isInteger(n) && n > 0 && n < 1000) editItem((li) => setItemNumber(li, n));
  };
  const changeDigits = (arabic: boolean) =>
    editItem((li) => {
      const list = li.parentElement as HTMLElement;
      list.style.listStyleType = arabic ? "arabic-indic" : "";
      if (!list.getAttribute("style")) list.removeAttribute("style");
    });

  // ----------------------------------------------------------------- نسخ التنسيق
  const pickFormat = (sticky: boolean) => {
    if (painter && !sticky) return setPainter(null);
    restoreSelection();
    const format = ref.current && copyFormat(ref.current);
    if (format) setPainter({ format, sticky });
  };
  const paint = () => {
    if (!painter || !ref.current || !currentRange(ref.current)) return;
    applyFormat(ref.current, painter.format);
    emit();
    readCaret();
    if (!painter.sticky) setPainter(null);
  };

  // ----------------------------------------------------------------- اللصق
  /** kept: بتنسيق المصدر. وإلا بنية النص فقط بخط وحجم واحد */
  const paste = (source: string, kept: boolean) => {
    const el = ref.current!;
    const own = source.includes(OWN_MARK);
    const clean = own
      ? sanitizeHtml(new DOMParser().parseFromString(source, "text/html").querySelector(`[${OWN_MARK}]`)?.innerHTML ?? "")
      : kept
        ? sanitizeHtml(keepFormatting(source))
        : tidyContractHtml(sanitizeHtml(source));
    if (!clean) return;
    const before = takeSnapshot(el);
    const box = new DOMParser().parseFromString(clean, "text/html").body;
    const first = box.firstElementChild as HTMLElement | null;
    const inline = !box.querySelector("p,h1,h2,h3,ul,ol,li,table,div");
    const single = inline || (box.children.length === 1 && first !== null && /^(P|H[1-3])$/.test(first.tagName));
    const host = selectedBlocks(el, currentRange(el) ?? document.createRange())[0];
    if (single && (inline || host?.textContent?.trim())) {
      // سطر واحد يدخل في مكان المؤشر دون فقرة جديدة، ومعه حجمه
      const r = currentRange(el);
      if (!r) return;
      const piece = document.createElement("span");
      if (!inline && first!.style.fontSize) piece.style.fontSize = first!.style.fontSize;
      piece.append(...Array.from((inline ? box : first!).childNodes));
      const nodes = piece.getAttribute("style") ? [piece] : Array.from(piece.childNodes);
      r.deleteContents();
      const frag = document.createDocumentFragment();
      frag.append(...nodes);
      r.insertNode(frag);
      r.collapse(false);
      emit();
    } else {
      const all = !el.textContent?.trim() || (currentRange(el)?.toString() ?? "").replace(/\s+/g, "") === (el.textContent ?? "").replace(/\s+/g, "");
      if (all) el.innerHTML = clean;
      else insertBlocks(el, clean);
      record();
      lastHtml.current = el.innerHTML;
      onTidied(el.innerHTML);
    }
    setPasted(own || inline ? null : { source, kept, before });
    readCaret();
  };

  const repaste = () => {
    if (!pasted || !ref.current) return;
    ref.current.focus();
    restoreSnapshot(ref.current, pasted.before);
    paste(pasted.source, !pasted.kept);
  };

  const copy = (e: React.ClipboardEvent, cut: boolean) => {
    const el = ref.current;
    const r = el && currentRange(el);
    if (!el || !r || r.collapsed) return;
    e.preventDefault();
    e.clipboardData.setData("text/html", selectionHtml(el, r));
    e.clipboardData.setData("text/plain", window.getSelection()!.toString());
    if (cut) document.execCommand("delete");
    if (cut) emit();
  };

  const tools: Array<[typeof Bold, string, () => void]> = [
    [Undo2, "تراجع", () => travel(-1)],
    [Redo2, "إعادة", () => travel(1)],
    [Heading2, "عنوان رئيسي", () => exec("formatBlock", "<h2>")],
    [Heading3, "عنوان فرعي", () => exec("formatBlock", "<h3>")],
    [Pilcrow, "فقرة", () => exec("formatBlock", "<p>")],
    [Bold, "عريض", () => exec("bold")],
    [Italic, "مائل", () => exec("italic")],
    [Underline, "تسطير", () => exec("underline")],
    [ListOrdered, "قائمة مرقمة", () => exec("insertOrderedList")],
    [List, "قائمة نقطية", () => exec("insertUnorderedList")],
    [AlignRight, "محاذاة لليمين", () => exec("justifyRight")],
    [AlignCenter, "توسيط", () => exec("justifyCenter")],
    [AlignLeft, "محاذاة لليسار", () => exec("justifyLeft")],
    [AlignJustify, "ضبط", () => exec("justifyFull")],
    [RemoveFormatting, "إزالة التنسيق", clearFormat],
    [WandSparkles, "ترتيب النص: خط وحجم واحد لكل العقد", tidyAll],
  ];
  const sizes = at.size && !FONT_SIZES.includes(at.size) ? [...FONT_SIZES, at.size].sort((a, b) => a - b) : FONT_SIZES;
  const control = "h-8 rounded-lg border border-gray-300 bg-white px-1.5 text-sm text-gray-800 disabled:opacity-40";

  return (
    <div className="rounded-xl border border-gray-300 focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100">
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-0.5 rounded-t-xl border-b border-gray-200 bg-gray-50 p-1.5 max-lg:top-16">
        {tools.map(([Icon, title, fn]) => (
          <button
            key={title}
            type="button"
            title={title}
            aria-label={title}
            className="rounded-lg p-2 text-gray-600 hover:bg-white hover:text-gray-900"
            onMouseDown={(e) => e.preventDefault()}
            onClick={fn}
          >
            <Icon className="size-4" />
          </button>
        ))}
        <button
          type="button"
          title="نسخ التنسيق: ضع المؤشر على النص المنسق واضغط هنا، ثم حدد النص الآخر. ضغطتان للتطبيق على أكثر من نص"
          aria-label="نسخ التنسيق"
          aria-pressed={Boolean(painter)}
          className={cn("rounded-lg p-2", painter ? "bg-brand-600 text-white" : "text-gray-600 hover:bg-white hover:text-gray-900")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => pickFormat(e.detail > 1)}
        >
          <Paintbrush className="size-4" />
        </button>
        <select
          aria-label="حجم الخط"
          title="حجم خط النص المحدد، أو الفقرة التي فيها المؤشر"
          className={cn(control, "mx-1")}
          value={at.size ?? ""}
          onChange={(e) => edit((root) => applySize(root, Number(e.target.value)))}
        >
          {!at.size && <option value="">الحجم</option>}
          {sizes.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <span className="flex items-center gap-1 border-r border-gray-200 pr-2 text-xs text-gray-500">
          رقم البند
          <input
            // يتبع المؤشر، ويُعتمد عند الضغط على Enter أو الخروج من الخانة
            key={`${at.number}`}
            type="number"
            min={1}
            max={999}
            aria-label="رقم البند"
            title={at.number ? "غيّر الرقم وتكمل البنود بعده" : "ضع المؤشر داخل بند مرقم لتغيير رقمه"}
            className={cn(control, "w-14")}
            defaultValue={at.number ?? ""}
            disabled={!at.number}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), e.currentTarget.blur())}
            onBlur={(e) => Number(e.target.value) !== at.number && changeNumber(Number(e.target.value))}
          />
          <select aria-label="شكل الأرقام" className={control} disabled={!at.number} value={at.arabic ? "ar" : "en"} onChange={(e) => changeDigits(e.target.value === "ar")}>
            <option value="ar">١ ٢ ٣</option>
            <option value="en">1 2 3</option>
          </select>
          {at.number !== null && at.previous !== null && at.previous + 1 !== at.number && (
            <button
              type="button"
              className="rounded-md border border-gray-300 bg-white px-2 py-1 font-medium text-gray-700 hover:bg-gray-100"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => changeNumber(at.previous! + 1)}
            >
              متابعة الترقيم ({at.previous + 1})
            </button>
          )}
        </span>
      </div>
      {painter && (
        <p className="border-b border-brand-100 bg-brand-50 px-3 py-1.5 text-xs font-medium text-brand-700">
          نُسخ التنسيق. حدد النص الذي تريده بنفس التنسيق، أو اضغط على فقرته. {painter.sticky && "يبقى مفعّلاً حتى تضغط Esc أو زر الفرشاة."}
        </p>
      )}
      {pasted && (
        <div className="flex flex-wrap items-center gap-2 border-b border-brand-100 bg-brand-50 px-3 py-1.5 text-xs text-brand-700">
          <span>{pasted.kept ? "لُصق النص بتنسيقه الأصلي." : "لُصق النص بخط وحجم واحد."}</span>
          <button type="button" className="font-semibold underline" onMouseDown={(e) => e.preventDefault()} onClick={repaste}>
            {pasted.kept ? "توحيد الخط والحجم بدلاً من ذلك" : "الإبقاء على التنسيق الأصلي"}
          </button>
          <button type="button" className="mr-auto text-gray-500 hover:text-gray-800" onClick={() => setPasted(null)}>
            إخفاء
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-gray-200 bg-gold-100/40 px-2 py-2">
        <span className="text-xs font-semibold text-gold-700">إدراج متغير:</span>
        {[...CONTRACT_VARIABLES, ...REPRESENTATIVE_VARIABLES.filter((v) => !(settings.contract_variables ?? []).some((c) => c.key === v.key)), { key: "التوقيع", label: "موضع التوقيع" }, { key: "توقيع_الجمعية", label: "موضع بيانات الجمعية وتوقيعها (يُعبّأ عند الاعتماد)" }].map((v) => (
          <button
            key={v.key}
            type="button"
            title={v.label}
            className="rounded-md border border-gold-300 bg-white px-2 py-0.5 text-xs font-medium text-gold-700 hover:bg-gold-100"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertVariable(v.key)}
          >
            {`{{${v.key}}}`}
          </button>
        ))}
        {(settings.contract_variables ?? []).map((v) => (
          <button
            key={"c:" + v.key}
            type="button"
            title={v.value}
            className="rounded-md border border-brand-300 bg-white px-2 py-0.5 text-xs font-medium text-brand-700 hover:bg-brand-50"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertVariable(v.key)}
          >
            {`{{${v.key}}}`}
          </button>
        ))}
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-2 py-0.5 text-xs font-medium text-white hover:bg-brand-700"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setManaging(true)}
        >
          <Plus className="size-3.5" /> متغيراتي
        </button>
      </div>
      <div
        ref={ref}
        dir="rtl"
        contentEditable
        suppressContentEditableWarning
        className={cn("rich-content min-h-[420px] rounded-b-xl bg-white px-5 py-4 text-gray-900 outline-none", painter && "cursor-copy")}
        style={{ fontSize }}
        onInput={() => {
          setPasted(null);
          emit(true);
        }}
        onBlur={() => emit()}
        onMouseUp={() => painter && setTimeout(paint)}
        onKeyDown={(e) => {
          if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
          const undo = e.code === "KeyZ" && !e.shiftKey;
          if (!undo && !(e.code === "KeyY" || (e.code === "KeyZ" && e.shiftKey))) return;
          e.preventDefault();
          travel(undo ? -1 : 1);
        }}
        onCopy={(e) => copy(e, false)}
        onCut={(e) => copy(e, true)}
        onPaste={(e) => {
          const html = e.clipboardData.getData("text/html");
          const text = e.clipboardData.getData("text/plain");
          if (!html && !text) return;
          e.preventDefault();
          // Word وما شابهه: التنسيق مقصود فيبقى. المحادثات وصفحات الويب: يُرتَّب
          paste(html || plainToHtml(text), isOfficeHtml(html));
        }}
      />
      {managing && <CustomVariablesModal currentHtml={value} onClose={() => setManaging(false)} />}
    </div>
  );
}

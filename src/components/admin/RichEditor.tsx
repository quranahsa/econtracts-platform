"use client";
import { useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Heading2,
  Heading3,
  Italic,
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
import { CONTRACT_VARIABLES } from "@/lib/utils";
import { sanitizeHtml } from "@/lib/contract-engine";
import { looksUntidy, plainToHtml, tidyContractHtml } from "@/lib/tidy-html";
import { REPRESENTATIVE_VARIABLES } from "@/lib/custom-variables";
import CustomVariablesModal from "./CustomVariablesModal";
import { useAdmin } from "./AdminShell";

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

  useEffect(() => {
    const el = ref.current;
    if (el && value !== lastHtml.current) {
      el.innerHTML = sanitizeHtml(value);
      lastHtml.current = value;
    }
  }, [value]);

  const emit = () => {
    const html = ref.current?.innerHTML ?? "";
    lastHtml.current = html;
    onChange(html);
  };

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && ref.current?.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0);
  };

  const restoreSelection = () => {
    ref.current?.focus();
    const sel = window.getSelection();
    if (savedRange.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
  };

  const exec = (cmd: string, arg?: string) => {
    restoreSelection();
    document.execCommand(cmd, false, arg);
    emit();
  };

  const insertVariable = (key: string) => {
    restoreSelection();
    document.execCommand("insertText", false, `{{${key}}}`);
    emit();
  };

  /** لصق نظيف: بنية النص فقط (عناوين وقوائم وعريض) دون خطوط المصدر وألوانه */
  const paste = (html: string) => {
    const clean = tidyContractHtml(sanitizeHtml(html));
    const blocks = clean.match(/<(p|h2|h3|li|table)\b/g)?.length ?? 0;
    if (blocks <= 1) {
      // سطر واحد يدخل في مكان المؤشر دون فقرة جديدة
      document.execCommand("insertHTML", false, clean.replace(/^<(p|h2|h3)\b[^>]*>([\s\S]*)<\/\1>$/, "$2"));
      return emit();
    }
    const el = ref.current!;
    const sel = window.getSelection();
    const all = !el.textContent?.trim() || (sel?.toString().trim() ?? "") === el.innerText.trim();
    if (all) el.innerHTML = clean;
    else {
      document.execCommand("insertHTML", false, clean);
      // المتصفح يضيف خطوطاً وأحجاماً للحفاظ على شكل السطر الذي لُصق فيه
      if (looksUntidy(el.innerHTML)) el.innerHTML = tidyContractHtml(el.innerHTML);
    }
    lastHtml.current = el.innerHTML;
    onTidied(el.innerHTML);
  };

  const tools: Array<[typeof Bold, string, () => void]> = [
    [Undo2, "تراجع", () => exec("undo")],
    [Redo2, "إعادة", () => exec("redo")],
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
    [RemoveFormatting, "إزالة التنسيق", () => exec("removeFormat")],
    [WandSparkles, "ترتيب النص", () => onTidied(tidyContractHtml(ref.current?.innerHTML ?? ""))],
  ];

  return (
    <div className="overflow-hidden rounded-xl border border-gray-300 focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-gray-200 bg-gray-50 p-1.5">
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
      </div>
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
        className="rich-content min-h-[420px] bg-white px-5 py-4 text-gray-900 outline-none"
        style={{ fontSize }}
        onInput={emit}
        onBlur={() => {
          saveSelection();
          emit();
        }}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        onPaste={(e) => {
          // لصق نص منسق بشكل آمن
          const html = e.clipboardData.getData("text/html");
          const text = e.clipboardData.getData("text/plain");
          if (!html && !text) return;
          e.preventDefault();
          paste(html || plainToHtml(text));
        }}
      />
      {managing && <CustomVariablesModal currentHtml={value} onClose={() => setManaging(false)} />}
    </div>
  );
}

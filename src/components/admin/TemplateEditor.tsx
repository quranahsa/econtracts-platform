"use client";
import { logoUrl, marginsWithin, templateLetterhead } from "@/lib/template-public";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowRight,
  Eye,
  FileText,
  FileType2,
  ImagePlus,
  Loader2,
  Move,
  Save,
  Trash2,
  Upload,
} from "lucide-react";
import { PageHeader, useAdmin } from "./AdminShell";
import RepresentativeFields from "./RepresentativeFields";
import RichEditor from "./RichEditor";
import MissingVariables from "./MissingVariables";
import ContractPreview from "@/components/ContractPreview";
import { toast } from "./toast";
import { confirmDialog } from "./confirm";
import {
  hasReviewNotes,
  looksUntidy,
  manualSignatureLines,
  openPlaceholders,
  removeReviewNotes,
  replaceManualSignatures,
  statesEmployee,
  tidyContractHtml,
} from "@/lib/tidy-html";
import { compressImage, docxToHtml, fileExt, pdfToImages } from "@/lib/file-tools";
import {
  BUCKET_TEMPLATES,
  LAYOUT,
  type ContractTemplate,
  type JobRole,
  type Margins,
  type PublicTemplate,
  type Representative,
  type SignatureBox,
} from "@/lib/types";
import { loadSignatory } from "@/lib/admin-actions";
import { expandCustomVariables, unknownVariables, usedVariables, variableLabel, withRepresentative } from "@/lib/custom-variables";
import { buildContractVars, cn, CONTRACT_TYPES, contractTypeLabel, type Gender } from "@/lib/utils";

interface LocalPdf {
  source: File;
  pages: Blob[];
  urls: string[];
}

const SAMPLE = {
  name: "أحمد محمد عبدالله العلي",
  nationalId: "1012345672",
  phone: "966501234567",
  email: "ahmad@example.com",
  nationalAddress: "RRRD2929",
};

export default function TemplateEditor() {
  const { supabase, settings, access } = useAdmin();
  const roleId = useSearchParams().get("role");
  const [role, setRole] = useState<JobRole | null>(null);
  const [tpl, setTpl] = useState<ContractTemplate | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<"edit" | "preview">("edit");

  // ملفات محلية لم تُحفظ بعد
  const [bgLocal, setBgLocal] = useState<{ blob: Blob; url: string } | null>(null);
  const [removeBg, setRemoveBg] = useState(false);
  const [pdfLocal, setPdfLocal] = useState<LocalPdf | null>(null);
  const [docxSource, setDocxSource] = useState<File | null>(null);
  const [processing, setProcessing] = useState<string | null>(null);

  // ممثل الجمعية (undefined: لم يُحمَّل بعد)
  const [savedRep, setSavedRep] = useState<Representative | null | undefined>(undefined);
  const [hasSignature, setHasSignature] = useState(false);
  useEffect(() => {
    loadSignatory()
      .then((s) => {
        setSavedRep({ name: s.name, title: s.title });
        setHasSignature(Boolean(s.signature_data_url));
      })
      .catch((e) => toast("تعذر تحميل بيانات ممثل الجمعية: " + (e as Error).message, "error"));
  }, []);
  const contractVars = useMemo(() => withRepresentative(settings.contract_variables, savedRep ?? null), [settings.contract_variables, savedRep]);

  const load = useCallback(async () => {
    if (!roleId) return;
    const [{ data: r }, { data: t }] = await Promise.all([
      supabase.from("job_roles").select("*").eq("id", roleId).maybeSingle(),
      supabase.from("contract_templates").select("*").eq("role_id", roleId).maybeSingle(),
    ]);
    setRole(r as JobRole);
    let template = t as ContractTemplate | null;
    if (!template && r) {
      const { data: created } = await supabase
        .from("contract_templates")
        .insert({ role_id: roleId, title: `عقد عمل — ${r.name}`, body_html: "" })
        .select("*")
        .single();
      template = created as ContractTemplate;
    }
    setTpl(template);
    setLoading(false);
  }, [roleId, supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = <K extends keyof ContractTemplate>(k: K, v: ContractTemplate[K]) => {
    setTpl((t) => (t ? { ...t, [k]: v } : t));
    setDirty(true);
  };

  /** نوع العقد يُحفظ مباشرة على الوظيفة، ويحدد قسم موظفيها */
  const changeType = async (gender: Gender | null) => {
    if (!role) return;
    const ok = await confirmDialog({
      title: "تغيير نوع العقد",
      message: gender ? (
        <>
          يصبح عقد <b>{role.name}</b> {contractTypeLabel(gender)}، ويُسجَّل جميع موظفي الوظيفة في قسم {gender === "male" ? "الرجال" : "النساء"}.
        </>
      ) : (
        <>
          يصبح عقد <b>{role.name}</b> مشتركاً للرجال والنساء. الموظفون الحاليون يبقون في أقسامهم المسجلة.
        </>
      ),
      confirmText: "نعم، غيّره",
    });
    if (!ok) return;
    const { error } = await supabase.from("job_roles").update({ gender }).eq("id", role.id);
    if (error) return toast(error.message, "error");
    setRole({ ...role, gender });
    toast("تم حفظ نوع العقد");
  };

  // ----------------------------------------------------------------- ترتيب النص الملصوق
  /** نص مرتب يدخل المحرر: إن ذكر بيانات الموظف وتوقيعه فلا حاجة لتكرارها في جدول */
  const applyTidied = (html: string) => {
    if (!tpl) return;
    const dropTable = tpl.show_employee_block && statesEmployee(html);
    setTpl({ ...tpl, body_html: html, ...(dropTable ? { show_employee_block: false } : {}) });
    setDirty(true);
    if (dropTable) toast("بيانات الموظف مكتوبة في نص العقد، فأُوقف جدول البيانات المكرر أسفله", "info");
  };
  const html = tpl?.mode === "editor" ? tpl.body_html : "";
  const checks = useMemo(() => {
    return {
      untidy: looksUntidy(html),
      notes: hasReviewNotes(html),
      open: openPlaceholders(html),
      manual: manualSignatureLines(html),
      unknown: savedRep === undefined ? [] : unknownVariables(expandCustomVariables(html, contractVars.contract_variables), contractVars.contract_variables),
      perEmployee: usedVariables(html, contractVars.contract_variables).filter((v) => v.source),
      noRep: Boolean(html) && savedRep !== undefined && !(contractVars.representative?.name && contractVars.representative.title),
    };
  }, [html, savedRep, contractVars]);
  const hasChecks = checks.untidy || checks.notes || checks.noRep || checks.open.length + checks.manual.length + checks.unknown.length > 0;

  // ----------------------------------------------------------------- رفع الملفات
  const onBackground = async (file: File) => {
    try {
      setProcessing("جارٍ تجهيز الكليشة…");
      const blob =
        fileExt(file.name) === "pdf" || file.type === "application/pdf"
          ? (await pdfToImages(file, { width: 2480, maxPages: 1 }))[0]
          : await compressImage(file);
      if (bgLocal) URL.revokeObjectURL(bgLocal.url);
      setBgLocal({ blob, url: URL.createObjectURL(blob) });
      setRemoveBg(false);
      setDirty(true);
    } catch (e) {
      toast("تعذر معالجة الصورة: " + (e as Error).message, "error");
    } finally {
      setProcessing(null);
    }
  };

  const onDocx = async (file: File) => {
    try {
      setProcessing("جارٍ تحويل ملف Word…");
      const { html, warnings } = await docxToHtml(file);
      if (!html.trim()) throw new Error("الملف فارغ");
      setTpl((t) => (t ? { ...t, mode: "editor", body_html: html } : t));
      setDocxSource(file);
      setDirty(true);
      toast(
        warnings.length ? `تم التحويل مع ${warnings.length} ملاحظة تنسيق — راجع النص` : "تم تحويل ملف Word. إن أردت التنسيق كاملاً بأحجامه فانسخ النص من Word والصقه هنا",
        warnings.length ? "info" : "success",
      );
    } catch (e) {
      toast("تعذر قراءة ملف Word: " + (e as Error).message, "error");
    } finally {
      setProcessing(null);
    }
  };

  const onPdf = async (file: File) => {
    try {
      setProcessing("جارٍ تحويل صفحات PDF…");
      const pages = await pdfToImages(file, {
        width: 1654,
        onProgress: (d, t) => setProcessing(`جارٍ تحويل صفحات PDF (${d}/${t})…`),
      });
      pdfLocal?.urls.forEach((u) => URL.revokeObjectURL(u));
      setPdfLocal({ source: file, pages, urls: pages.map((b) => URL.createObjectURL(b)) });
      setTpl((t) => (t ? { ...t, mode: "pdf" } : t));
      setDirty(true);
    } catch (e) {
      toast("تعذر قراءة ملف PDF: " + (e as Error).message, "error");
    } finally {
      setProcessing(null);
    }
  };

  // ----------------------------------------------------------------- الحفظ
  const save = async () => {
    if (!tpl || !role) return;
    if (tpl.mode === "pdf" && !pdfLocal && !tpl.pdf_page_paths.length) return toast("ارفع ملف PDF للعقد أولاً", "error");
    if (tpl.mode === "editor" && !tpl.body_html.replace(/<[^>]*>/g, "").trim()) return toast("نص العقد فارغ", "error");
    const ok = await confirmDialog({
      title: "تأكيد تعديل قالب العقد",
      message: (
        <>
          سيتم اعتماد التعديلات على عقد وظيفة <b>{role.name}</b>، وتظهر للموظفين الذين لم يوقّعوا بعد. العقود الموقّعة سابقاً يبقى نصها كما وُقّع، ويُحدَّث شكلها من صفحة الأرشيف.
        </>
      ),
    });
    if (!ok) return;
    const store = supabase.storage.from(BUCKET_TEMPLATES);
    const ts = Date.now();
    const oldPaths: string[] = [];
    try {
      const patch: Partial<ContractTemplate> & { updated_by?: string } = {
        mode: tpl.mode,
        title: tpl.title,
        body_html: tpl.body_html,
        margins: tpl.margins,
        font_size: tpl.font_size,
        signature_box: tpl.signature_box,
        show_employee_block: tpl.show_employee_block,
        signature_placement: tpl.signature_placement,
        signature_size: tpl.signature_size,
      };
      if (bgLocal) {
        setSaving("جارٍ رفع الكليشة…");
        const path = `backgrounds/${role.slug}-${ts}.jpg`;
        const { error } = await store.upload(path, bgLocal.blob, { contentType: "image/jpeg", upsert: true });
        if (error) throw error;
        if (tpl.background_path) oldPaths.push(tpl.background_path);
        patch.background_path = path;
      } else if (removeBg) {
        if (tpl.background_path) oldPaths.push(tpl.background_path);
        patch.background_path = null;
      }
      if (docxSource && tpl.mode === "editor") {
        setSaving("جارٍ حفظ ملف Word الأصلي…");
        const path = `sources/${role.slug}-${ts}.docx`;
        const { error } = await store.upload(path, docxSource, { upsert: true });
        if (error) throw error;
        if (tpl.source_file_path) oldPaths.push(tpl.source_file_path);
        patch.source_file_path = path;
        patch.source_file_type = "docx";
      }
      if (pdfLocal && tpl.mode === "pdf") {
        const src = `sources/${role.slug}-${ts}.pdf`;
        setSaving("جارٍ رفع ملف PDF…");
        const { error } = await store.upload(src, pdfLocal.source, { contentType: "application/pdf", upsert: true });
        if (error) throw error;
        const pagePaths: string[] = [];
        for (let i = 0; i < pdfLocal.pages.length; i++) {
          setSaving(`جارٍ رفع الصفحات (${i + 1}/${pdfLocal.pages.length})…`);
          const p = `pages/${role.slug}-${ts}/${i + 1}.jpg`;
          const { error: e2 } = await store.upload(p, pdfLocal.pages[i], { contentType: "image/jpeg", upsert: true });
          if (e2) throw e2;
          pagePaths.push(p);
        }
        if (tpl.source_file_path) oldPaths.push(tpl.source_file_path);
        oldPaths.push(...tpl.pdf_page_paths);
        patch.source_file_path = src;
        patch.source_file_type = "pdf";
        patch.pdf_page_paths = pagePaths;
      }
      setSaving("جارٍ حفظ القالب…");
      const { data: u } = await supabase.auth.getUser();
      patch.updated_by = u.user?.id;
      const { data, error } = await supabase.from("contract_templates").update(patch).eq("id", tpl.id).select("*").single();
      if (error) throw error;
      if (oldPaths.length) void store.remove(oldPaths);
      setTpl(data as ContractTemplate);
      if (bgLocal) URL.revokeObjectURL(bgLocal.url);
      pdfLocal?.urls.forEach((x) => URL.revokeObjectURL(x));
      setBgLocal(null);
      setPdfLocal(null);
      setDocxSource(null);
      setRemoveBg(false);
      setDirty(false);
      toast("تم حفظ قالب العقد بنجاح");
    } catch (e) {
      toast("فشل الحفظ: " + (e as Error).message, "error");
    } finally {
      setSaving(null);
    }
  };

  const deleteTemplate = async () => {
    if (!tpl || !role) return;
    const ok = await confirmDialog({
      title: "تأكيد حذف قالب العقد",
      message: (
        <>
          سيتم حذف نص عقد وظيفة <b>{role.name}</b> والكليشة والملفات المرفوعة، ولن يتمكن الموظفون من التوقيع حتى تُعدّ عقداً جديداً. العقود الموقّعة تبقى في الأرشيف.
        </>
      ),
      danger: true,
    });
    if (!ok) return;
    try {
      setSaving("جارٍ حذف القالب…");
      const files = [tpl.background_path, tpl.source_file_path, ...(tpl.pdf_page_paths ?? [])].filter(Boolean) as string[];
      const { error } = await supabase.from("contract_templates").delete().eq("id", tpl.id);
      if (error) throw error;
      if (files.length) await supabase.storage.from(BUCKET_TEMPLATES).remove(files);
      setBgLocal(null);
      setPdfLocal(null);
      setDocxSource(null);
      setRemoveBg(false);
      setDirty(false);
      toast("تم حذف قالب العقد");
      setLoading(true);
      await load();
    } catch (e) {
      toast("تعذر الحذف: " + (e as Error).message, "error");
    } finally {
      setSaving(null);
    }
  };

  // ----------------------------------------------------------------- المعاينة
  const v = tpl ? encodeURIComponent(tpl.updated_at) : "";
  const bgUrl = removeBg ? null : bgLocal?.url ?? (tpl?.background_path ? `/api/sign/asset?template=${tpl.id}&kind=bg&v=${v}` : null);
  const pageUrls = useMemo(
    () => pdfLocal?.urls ?? (tpl?.pdf_page_paths ?? []).map((_, i) => `/api/sign/asset?template=${tpl!.id}&kind=page&i=${i}&v=${v}`),
    [pdfLocal, tpl, v],
  );

  // الكليشة العامة تظهر ما لم تكن للعقد كليشة خاصة
  const letterhead = useMemo(
    () => (tpl ? templateLetterhead({ mode: tpl.mode, background_path: bgUrl }, settings) : null),
    [tpl, bgUrl, settings],
  );

  // معاينة مؤجلة لتخفيف الحمل أثناء الكتابة
  const [previewTpl, setPreviewTpl] = useState<PublicTemplate | null>(null);
  const [previewPages, setPreviewPages] = useState<string[]>([]);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!tpl) return;
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      setPreviewTpl({
        id: tpl.id,
        mode: tpl.mode,
        title: tpl.title,
        // ما يختلف من موظف لآخر يظهر في المعاينة باسمه
        body_html: expandCustomVariables(
          tpl.body_html,
          contractVars.contract_variables.map((v) => (v.source ? { key: v.key, value: `[${variableLabel(v.key)}]` } : v)),
        ),
        margins: marginsWithin(tpl.margins, letterhead),
        font_size: tpl.font_size,
        signature_box: tpl.signature_box,
        show_employee_block: tpl.show_employee_block,
        signature_placement: tpl.signature_placement ?? "table",
        signature_size: tpl.signature_size ?? 90,
        background_url: bgUrl ?? letterhead?.url ?? null,
        letterhead,
        layout: LAYOUT,
        representative: contractVars.representative,
        page_urls: pageUrls,
        version: tpl.updated_at,
        logo_url:
          settings.logo_on_contract !== false && tpl.mode === "editor" && !bgUrl && !letterhead ? logoUrl(settings) : null,
      });
    }, 900);
  }, [tpl, bgUrl, letterhead, pageUrls, settings.logo_path, settings.logo_on_contract, contractVars]);

  const vars = useMemo(
    () =>
      buildContractVars({
        ...SAMPLE,
        role: role?.name ?? "",
        year: settings.contract_year,
        orgName: settings.org_name,
        countryCode: settings.default_country_code,
      }),
    [role, settings],
  );
  const employee = useMemo(
    () => ({ name: SAMPLE.name, nationalId: SAMPLE.nationalId, phone: "0501234567", email: SAMPLE.email, nationalAddress: SAMPLE.nationalAddress, role: role?.name ?? "", date: vars["التاريخ"] }),
    [role, vars],
  );

  if (!roleId) return <p className="p-6 text-sm text-gray-500">لم يتم تحديد الوظيفة.</p>;
  if (loading || !tpl || !role) {
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="size-6 animate-spin text-gray-400" />
      </div>
    );
  }

  const setMargin = (k: keyof Margins, val: number) => update("margins", { ...tpl.margins, [k]: val });

  return (
    <div>
      <Link href="/admin/roles" className="mb-2 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800">
        <ArrowRight className="size-4" /> الوظائف
      </Link>
      <PageHeader
        title={`عقد وظيفة: ${role.name}`}
        subtitle="صمّم نص العقد أو ارفع ملفاً جاهزاً، وأضف الكليشة الرسمية"
        actions={
          <>
            {!access.gender_scope && (
              <label className="flex items-center gap-2 text-sm font-semibold text-gray-700">
                نوع العقد
                <select className="input w-auto" value={role.gender ?? ""} onChange={(e) => void changeType((e.target.value || null) as Gender | null)}>
                  {CONTRACT_TYPES.map((t) => (
                    <option key={t.label} value={t.value ?? ""}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="btn-outline text-red-600 hover:bg-red-50"
              onClick={deleteTemplate}
              disabled={Boolean(saving) || Boolean(processing)}
            >
              <Trash2 className="size-4" /> حذف القالب
            </button>
            <button className="btn-primary" onClick={save} disabled={Boolean(saving) || Boolean(processing)}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
              {saving ?? (dirty ? "حفظ التغييرات" : "حفظ")}
            </button>
          </>
        }
      />

      {processing && (
        <div className="mb-3 flex items-center gap-2 rounded-xl bg-blue-50 p-3 text-sm text-blue-700">
          <Loader2 className="size-4 animate-spin" /> {processing}
        </div>
      )}

      {/* طريقة الإنشاء */}
      <div className="card mb-4 grid gap-2 p-2 sm:grid-cols-2">
        {(
          [
            ["editor", FileText, "محرر نصوص متقدم", "كتابة النص مع المتغيرات + كليشة + استيراد Word"],
            ["pdf", FileType2, "رفع ملف PDF جاهز", "يُعرض كما هو ويُضاف التوقيع في الموضع المحدد"],
          ] as const
        ).map(([mode, Icon, title, desc]) => (
          <button
            key={mode}
            type="button"
            onClick={() => update("mode", mode)}
            className={cn(
              "flex items-start gap-3 rounded-xl p-3 text-right transition",
              tpl.mode === mode ? "bg-brand-50 ring-2 ring-brand-500" : "hover:bg-gray-50",
            )}
          >
            <Icon className={cn("mt-0.5 size-6 shrink-0", tpl.mode === mode ? "text-brand-600" : "text-gray-400")} />
            <span>
              <span className="block font-bold text-gray-900">{title}</span>
              <span className="block text-xs text-gray-500">{desc}</span>
            </span>
          </button>
        ))}
      </div>

      {/* تبويب الجوال */}
      <div className="mb-3 grid grid-cols-2 rounded-xl bg-gray-100 p-1 text-sm lg:hidden">
        {(["edit", "preview"] as const).map((k) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={cn("rounded-lg py-2 font-medium", tab === k ? "bg-white shadow-sm" : "text-gray-500")}
          >
            {k === "edit" ? "التحرير" : "المعاينة"}
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* التحرير */}
        <div className={cn("space-y-4", tab !== "edit" && "hidden lg:block")}>
          <div className="card space-y-4 p-4">
            <div>
              <label className="label">عنوان العقد</label>
              <input className="input" value={tpl.title} onChange={(e) => update("title", e.target.value)} />
            </div>

            {tpl.mode === "editor" ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="label mb-0">نص العقد</label>
                  <FileButton accept=".docx" icon={Upload} label="استيراد من Word (.docx)" onFile={onDocx} />
                </div>
                <RichEditor
                  value={tpl.body_html}
                  onChange={(h) => update("body_html", h)}
                  onTidied={applyTidied}
                  fontSize={tpl.font_size}
                />
                {hasChecks && (
                  <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    {checks.untidy && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>في النص تنسيق ملصوق يجعل العقد غير مرتب.</span>
                        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => applyTidied(tidyContractHtml(tpl.body_html))}>
                          ترتيب النص
                        </button>
                      </div>
                    )}
                    {checks.notes && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>آخر النص «ملاحظات للمراجعة»، وستظهر للموظف داخل العقد.</span>
                        <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => applyTidied(removeReviewNotes(tpl.body_html))}>
                          حذف الملاحظات
                        </button>
                      </div>
                    )}
                    {checks.manual.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          آخر النص أسطر توقيع مكتوبة يدوياً، وتتكرر مع خاتمة الطرفين:
                          <ul className="mt-1 list-disc pr-5 text-xs">
                            {checks.manual.map((p, i) => (
                              <li key={i} className="break-words">{p}</li>
                            ))}
                          </ul>
                        </div>
                        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => applyTidied(replaceManualSignatures(tpl.body_html))}>
                          استبدالها بالخاتمة
                        </button>
                      </div>
                    )}
                    {checks.noRep && (
                      <div>
                        لم يُسجَّل اسم ممثل الجمعية ووظيفته، فمكانهما فارغ في خاتمة العقد. اكتبهما في{" "}
                        <a href="#representative" className="font-semibold underline">
                          خانة ممثل الجمعية
                        </a>{" "}
                        أسفل هذه البطاقة.
                      </div>
                    )}
                    {checks.unknown.length > 0 && (
                      <MissingVariables keys={checks.unknown} />
                    )}
                    {checks.open.length > 0 && (
                      <div>
                        فراغات لم تُكتب قيمتها بعد:
                        <ul className="mt-1 list-disc pr-5 text-xs">
                          {checks.open.map((p, i) => (
                            <li key={i}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
                {(["employee", "admin"] as const).map((s) => {
                  const keys = checks.perEmployee.filter((v) => v.source === s).map((v) => variableLabel(v.key));
                  return keys.length ? (
                    <p key={s} className="text-xs font-medium text-brand-700">
                      {s === "employee" ? "يكتبها الموظف في صفحة التوقيع: " : "تُدخل لكل موظف من صفحة «الموظفون» أو ملف Excel: "}
                      {keys.join("، ")}
                    </p>
                  ) : null;
                })}
                <p className="text-xs text-gray-500">
                  المتغيرات بين {"{{ }}"} تُستبدل تلقائياً ببيانات الموظف. لإضافة متغير بقيمة تحددها أنت اضغط «متغيراتي». خاتمة الطرفين (الاسم ومكان التوقيع لكل طرف) تُضاف آخر العقد تلقائياً. لتغيير مكانها ضع {"{{توقيع_الجمعية}}"} و{"{{التوقيع}}"} في سطرين.
                </p>
              </>
            ) : (
              <div>
                <label className="label">ملف العقد (PDF)</label>
                <FileButton accept="application/pdf,.pdf" icon={Upload} label={tpl.pdf_page_paths.length || pdfLocal ? "استبدال ملف PDF" : "رفع ملف PDF"} onFile={onPdf} primary />
                <p className="mt-2 text-xs text-gray-500">
                  {pdfLocal
                    ? `تم تجهيز ${pdfLocal.pages.length} صفحة — احفظ لتطبيق التغيير`
                    : tpl.pdf_page_paths.length
                      ? `الملف الحالي: ${tpl.pdf_page_paths.length} صفحة`
                      : "لم يتم رفع ملف بعد"}
                  . لتحويل ملف Word إلى PDF احفظه كـ PDF من Word، أو استخدم خيار المحرر لاستيراده كنص قابل للتعديل.
                </p>
                {pageUrls.length > 0 && (
                  <SignatureBoxEditor
                    pageUrl={pageUrls[pageUrls.length - 1]}
                    box={tpl.signature_box}
                    onChange={(b) => update("signature_box", b)}
                  />
                )}
              </div>
            )}

            <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
              <input
                type="checkbox"
                className="size-4 accent-brand-600"
                checked={tpl.show_employee_block}
                onChange={(e) => update("show_employee_block", e.target.checked)}
              />
              {tpl.mode === "pdf" ? "طباعة بيانات الموظف (الاسم، الهوية، الجوال، البريد، التاريخ) مع التوقيع" : "إضافة جدول بيانات الموظف أسفل العقد"}
            </label>
          </div>

          {tpl.mode === "editor" && (
            <div className="card space-y-4 p-4">
              <div>
                <h3 className="font-bold text-gray-900">موضع التوقيع</h3>
                <p className="text-xs text-gray-500">حدد أين يظهر توقيع الموظف في العقد.</p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ["table", "خاتمة العقد", "الطرف الثاني يميناً والطرف الأول يساراً، أسفل العقد أو مكان متغيرات التوقيع في النص"],
                    ["free", "موضع حر على الصفحة", "اسحب مربع التوقيع إلى أي مكان في الصفحة الأخيرة"],
                  ] as const
                ).map(([k, t, d]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => update("signature_placement", k)}
                    className={cn(
                      "rounded-xl p-3 text-right transition",
                      (tpl.signature_placement ?? "table") === k ? "bg-brand-50 ring-2 ring-brand-500" : "border border-gray-200 hover:bg-gray-50",
                    )}
                  >
                    <span className="block text-sm font-bold text-gray-900">{t}</span>
                    <span className="block text-xs text-gray-500">{d}</span>
                  </button>
                ))}
              </div>
              {savedRep !== undefined && (
                <RepresentativeFields initial={savedRep ?? { name: "", title: "" }} hasSignature={hasSignature} onSaved={setSavedRep} />
              )}
              {(tpl.signature_placement ?? "table") === "table" ? (
                <label className="block text-xs text-gray-500">
                  حجم التوقيع: <b className="text-gray-800">{tpl.signature_size ?? 90}px</b>
                  <input
                    type="range"
                    min={40}
                    max={200}
                    step={5}
                    value={tpl.signature_size ?? 90}
                    onChange={(e) => update("signature_size", Number(e.target.value))}
                    className="mt-1 w-full accent-brand-600"
                  />
                </label>
              ) : previewPages.length ? (
                <SignatureBoxEditor
                  pageUrl={previewPages[previewPages.length - 1]}
                  box={tpl.signature_box}
                  onChange={(b) => update("signature_box", b)}
                />
              ) : (
                <p className="text-xs text-gray-500">جارٍ تجهيز معاينة الصفحة الأخيرة…</p>
              )}
            </div>
          )}

          {tpl.mode === "editor" && (
            <div className="card space-y-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-gray-900">كليشة خاصة بهذا العقد</h3>
                  <p className="text-xs text-gray-500">
                    {letterhead
                      ? "كليشة الجمعية العامة مطبّقة على هذا العقد. ارفع صورة هنا فقط إن أردت كليشة مختلفة له."
                      : "صورة بحجم A4 (أو PDF من صفحة واحدة) تُطبع فوقها نصوص العقد والتوقيع في كل صفحة."}
                  </p>
                </div>
                <div className="flex gap-2">
                  <FileButton accept="image/*,.pdf,application/pdf" icon={ImagePlus} label={bgUrl ? "تغيير" : "رفع الكليشة"} onFile={onBackground} />
                  {bgUrl && (
                    <button
                      className="btn-outline px-3 text-red-600"
                      onClick={() => {
                        setBgLocal(null);
                        setRemoveBg(true);
                        setDirty(true);
                      }}
                      aria-label="إزالة الكليشة"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </div>
              </div>
              <div>
                <p className="label">هوامش منطقة النص (مم) — لضبط النص داخل الكليشة</p>
                {letterhead && (
                  <p className="mb-2 text-xs text-gray-500">
                    لا تقل الهوامش عن مساحة الكليشة العامة: أعلى {letterhead.margins.top}، أسفل {letterhead.margins.bottom}، يمين {letterhead.margins.right}، يسار {letterhead.margins.left}.
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      ["top", "أعلى"],
                      ["bottom", "أسفل"],
                      ["right", "يمين"],
                      ["left", "يسار"],
                    ] as Array<[keyof Margins, string]>
                  ).map(([k, l]) => (
                    <label key={k} className="text-xs text-gray-500">
                      {l}
                      <input
                        type="number"
                        min={5}
                        max={120}
                        className="input mt-1"
                        value={tpl.margins[k]}
                        onChange={(e) => setMargin(k, Math.max(0, Number(e.target.value)))}
                      />
                    </label>
                  ))}
                </div>
              </div>
              <label className="block text-xs text-gray-500">
                حجم الخط الأساسي: <b className="text-gray-800">{Math.round(tpl.font_size * 0.75 * 2) / 2} نقطة</b> (للنص الذي لم تحدد حجمه من شريط الأدوات)
                <input
                  type="range"
                  min={11}
                  max={22}
                  value={tpl.font_size}
                  onChange={(e) => update("font_size", Number(e.target.value))}
                  className="mt-1 w-full accent-brand-600"
                />
              </label>
            </div>
          )}
        </div>

        {/* المعاينة */}
        <div className={cn(tab !== "preview" && "hidden lg:block")}>
          <div className="card sticky top-4 overflow-hidden">
            <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-3 text-sm font-bold text-gray-800">
              <Eye className="size-4 text-brand-600" /> معاينة ببيانات تجريبية
            </div>
            {previewTpl && (tpl.mode === "editor" || pageUrls.length > 0) ? (
              <ContractPreview template={previewTpl} vars={vars} employee={employee} allowTextMode={false} onRendered={setPreviewPages} />
            ) : (
              <p className="p-8 text-center text-sm text-gray-500">ارفع ملف العقد لعرض المعاينة</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function FileButton({
  accept,
  icon: Icon,
  label,
  onFile,
  primary,
}: {
  accept: string;
  icon: typeof Upload;
  label: string;
  onFile: (f: File) => void;
  primary?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={primary ? "btn-primary" : "btn-outline"} onClick={() => ref.current?.click()}>
        <Icon className="size-4" /> {label}
      </button>
      <input
        ref={ref}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
    </>
  );
}

/** تحديد موضع التوقيع على آخر صفحة من ملف PDF بالسحب */
function SignatureBoxEditor({ pageUrl, box, onChange }: { pageUrl: string; box: SignatureBox; onChange: (b: SignatureBox) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: "move" | "resize"; sx: number; sy: number; start: SignatureBox } | null>(null);

  const onDown = (mode: "move" | "resize") => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { mode, sx: e.clientX, sy: e.clientY, start: box };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    const r = el.getBoundingClientRect();
    const dx = ((e.clientX - d.sx) / r.width) * 100;
    const dy = ((e.clientY - d.sy) / r.height) * 100;
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    if (d.mode === "move") {
      onChange({ ...d.start, x: clamp(d.start.x + dx, 0, 100 - d.start.w), y: clamp(d.start.y + dy, 0, 100 - d.start.h) });
    } else {
      onChange({ ...d.start, w: clamp(d.start.w + dx, 10, 100 - d.start.x), h: clamp(d.start.h + dy, 5, 100 - d.start.y) });
    }
  };
  const onUp = () => (drag.current = null);

  return (
    <div className="mt-4">
      <p className="label flex items-center gap-1">
        <Move className="size-4" /> موضع التوقيع على الصفحة الأخيرة (اسحب المربع وغيّر حجمه من الزاوية)
      </p>
      <div
        ref={ref}
        className="relative mx-auto w-full max-w-sm touch-none select-none overflow-hidden rounded border border-gray-200 bg-white shadow"
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={pageUrl} alt="الصفحة الأخيرة" className="block w-full" draggable={false} />
        <div
          className="absolute cursor-move rounded border-2 border-brand-600 bg-brand-500/15"
          style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.w}%`, height: `${box.h}%` }}
          onPointerDown={onDown("move")}
        >
          <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-brand-800">التوقيع</span>
          <span
            className="absolute -bottom-1.5 -right-1.5 size-4 cursor-nwse-resize rounded-full border-2 border-white bg-brand-600"
            onPointerDown={onDown("resize")}
          />
        </div>
      </div>
    </div>
  );
}

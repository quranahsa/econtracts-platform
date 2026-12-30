"use client";
import { useState } from "react";
import { FileImage, ImagePlus, Loader2, RotateCcw, Save } from "lucide-react";
import { compressImage, fileExt, pdfToImages } from "@/lib/file-tools";
import { DEFAULT_LETTERHEAD_MARGINS, LETTERHEAD_DIR, settingsLetterhead } from "@/lib/template-public";
import { BUCKET_TEMPLATES, type AppSettings, type Margins } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAdmin } from "./AdminShell";
import { confirmDialog } from "./confirm";
import { toast } from "./toast";

const SIDES: Array<[keyof Margins, string]> = [
  ["top", "أعلى"],
  ["bottom", "أسفل"],
  ["right", "يمين"],
  ["left", "يسار"],
];

/** الكليشة العامة: خلفية كل صفحات عقود المحرر، ما لم تُرفع للعقد كليشة خاصة */
export default function LetterheadCard() {
  const { supabase, settings, reloadSettings } = useAdmin();
  const [busy, setBusy] = useState(false);
  const enabled = settings.letterhead_enabled !== false;
  const current = settingsLetterhead({ ...settings, letterhead_enabled: true })!;
  const [margins, setMargins] = useState<Margins>(current.margins);
  const changed = SIDES.some(([k]) => margins[k] !== current.margins[k]);

  const save = async (patch: Partial<AppSettings>, done: string) => {
    setBusy(true);
    try {
      const { error } = await supabase.from("app_settings").update(patch).eq("id", 1);
      if (error) throw new Error(error.message);
      await reloadSettings();
      toast(done);
      return true;
    } catch (e) {
      toast("تعذر حفظ الكليشة: " + (e as Error).message, "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  // لا تُحذف الكليشة السابقة من التخزين: العقود الموقّعة عليها يُعاد إصدارها بها
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const pdf = fileExt(file.name) === "pdf" || file.type === "application/pdf";
      if (!pdf && !file.type.startsWith("image/")) throw new Error("اختر صورة أو ملف PDF");
      const blob = pdf ? (await pdfToImages(file, { width: 2480, maxPages: 1 }))[0] : await compressImage(file);
      const path = `${LETTERHEAD_DIR}${Date.now()}.jpg`;
      const { error } = await supabase.storage.from(BUCKET_TEMPLATES).upload(path, blob, { contentType: "image/jpeg", upsert: true });
      if (error) throw error;
      await save({ letterhead_path: path }, "تم تغيير الكليشة، راجع معاينة أحد العقود");
    } catch (e) {
      toast("تعذر رفع الكليشة: " + (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    const ok = await confirmDialog({ title: "استعادة الكليشة الأساسية", message: "تعود الكليشة المضمّنة في المنصة ومساحاتها إلى العقود الجديدة." });
    if (ok && (await save({ letterhead_path: null, letterhead_margins: null }, "تمت استعادة الكليشة الأساسية"))) setMargins(DEFAULT_LETTERHEAD_MARGINS);
  };

  const saveMargins = () => {
    if (SIDES.some(([k]) => !(margins[k] >= 5 && margins[k] <= 100))) return toast("المساحة بين 5 و100 مم", "error");
    void save({ letterhead_margins: margins }, "تم حفظ مساحات الكليشة");
  };

  return (
    <div className="card mb-4 space-y-4 p-4 sm:p-5">
      <h2 className="flex items-center gap-2 font-bold text-gray-900">
        <FileImage className="size-5 text-brand-600" /> كليشة العقود
      </h2>
      <div className="flex flex-wrap items-start gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={current.url} alt="كليشة العقود" className={cn("aspect-[210/297] w-32 rounded-lg bg-white ring-1 ring-gray-200", !enabled && "opacity-40")} />
        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-xs text-gray-500">
            تظهر خلف كل صفحة من العقود المكتوبة بالمحرر، في المعاينة وملف PDF. العقود الموقّعة سابقاً يُحدَّث شكلها بزر «تحديث شكل كل العقود الموقّعة»، والعقد الذي له كليشة خاصة يبقى عليها.
          </p>
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
            <input
              type="checkbox"
              className="size-4 accent-brand-600"
              checked={enabled}
              disabled={busy}
              onChange={(e) => void save({ letterhead_enabled: e.target.checked }, e.target.checked ? "تم تفعيل الكليشة" : "تم إيقاف الكليشة")}
            />
            تطبيق الكليشة على العقود
          </label>
          <div className="flex flex-wrap gap-2">
            <label className={cn("btn-outline cursor-pointer px-3 py-1.5 text-xs", busy && "pointer-events-none opacity-50")}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />} تغيير الكليشة
              <input
                type="file"
                accept="image/*,.pdf,application/pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void upload(f);
                }}
              />
            </label>
            {(settings.letterhead_path || settings.letterhead_margins) && (
              <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={reset} disabled={busy}>
                <RotateCcw className="size-3.5" /> استعادة الأساسية
              </button>
            )}
          </div>
        </div>
      </div>
      <div>
        <p className="label">المساحة المحجوزة لرأس الكليشة وتذييلها (مم)</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {SIDES.map(([k, l]) => (
            <label key={k} className="text-xs text-gray-500">
              {l}
              <input
                type="number"
                min={5}
                max={100}
                className="input mt-1"
                value={margins[k]}
                onChange={(e) => setMargins({ ...margins, [k]: Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
        {changed && (
          <button type="button" className="btn-primary mt-3 px-3 py-1.5 text-xs" onClick={saveMargins} disabled={busy}>
            <Save className="size-3.5" /> حفظ المساحات
          </button>
        )}
      </div>
    </div>
  );
}

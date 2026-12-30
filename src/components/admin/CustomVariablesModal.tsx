"use client";
import { useState } from "react";
import { Loader2, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { createPortal } from "react-dom";
import { useAdmin } from "./AdminShell";
import Modal from "./Modal";
import { confirmDialog } from "./confirm";
import { toast } from "./toast";
import { useChangeVariables } from "./useContractVariables";
import { makeVariable, SOURCE_LABEL, SourceSelect, type SourceChoice } from "./VariableSource";
import { normalizeVariableKey, unknownVariables, usedVariables, validateVariableKey } from "@/lib/custom-variables";
import type { ContractVariable } from "@/lib/types";

/** إدارة المتغيرات الخاصة (مشتركة بين عقود كل الوظائف) */
export default function CustomVariablesModal({ currentHtml, onClose }: { currentHtml: string; onClose: () => void }) {
  const { supabase, settings } = useAdmin();
  const change = useChangeVariables();
  const list = settings.contract_variables ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [source, setSource] = useState<SourceChoice>("fixed");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setEditing(null);
    setName("");
    setValue("");
    setSource("fixed");
    setError(null);
  };

  /** أسماء الوظائف التي يستخدم عقدها المحفوظ هذا المتغير */
  const rolesUsing = async (v: ContractVariable): Promise<string[]> => {
    const { data, error: e } = await supabase.from("contract_templates").select("body_html,job_roles(name)");
    if (e) throw new Error(e.message);
    return ((data ?? []) as Array<{ body_html: string; job_roles: { name: string } | null }>)
      .filter((t) => usedVariables(t.body_html, [v]).length)
      .map((t) => t.job_roles?.name ?? "");
  };

  const submit = async () => {
    const key = editing ?? normalizeVariableKey(name);
    const val = value.trim();
    const err = (editing ? null : validateVariableKey(key, list)) ?? (source !== "fixed" || val ? null : "اكتب قيمة المتغير");
    const nested = source === "fixed" ? unknownVariables(val, []) : [];
    if (err) return setError(err);
    if (nested.length) return setError(`القيمة فيها متغير غير معروف: ${nested.join("، ")}`);
    setError(null);
    setBusy(true);
    try {
      if (editing) {
        const roles = await rolesUsing(makeVariable(key, source, val));
        if (
          roles.length &&
          !(await confirmDialog({
            title: "تأكيد تعديل المتغير",
            message: `ستتغير القيمة في عقود: ${roles.join("، ")}، لمن لم يوقّع بعد. العقود الموقّعة لا تتأثر.`,
          }))
        )
          return;
      }
      await change((cur) => {
        if (editing) return cur.map((v) => (v.key === key ? makeVariable(key, source, val) : v));
        const dup = validateVariableKey(key, cur);
        if (dup) throw new Error(dup);
        return [...cur, makeVariable(key, source, val)];
      });
      toast(editing ? "تم تعديل المتغير" : "تمت إضافة المتغير، ويظهر الآن في شريط «إدراج متغير»");
      reset();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (v: ContractVariable) => {
    setBusy(true);
    try {
      const roles = await rolesUsing(v);
      if (roles.length) return toast(`المتغير مستخدم في عقود: ${roles.join("، ")}. احذفه من نص العقد أولاً`, "error");
      if (usedVariables(currentHtml, [v]).length) return toast("المتغير مستخدم في النص المفتوح أمامك، احذفه من النص أولاً", "error");
      if (!(await confirmDialog({ title: `حذف المتغير ${v.key}؟`, danger: true }))) return;
      await change((cur) => cur.filter((x) => x.key !== v.key));
      if (editing === v.key) reset();
      toast("تم حذف المتغير");
    } catch (e) {
      toast("تعذر الحذف: " + (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <Modal title="متغيراتي" onClose={onClose}>
      <p className="mb-4 text-sm leading-6 text-gray-600">
        أضف متغيراً بقيمة تحددها أنت، مثل اسم المدير أو مدة العقد، وأدرجه في عقد أي وظيفة. عند تعديل القيمة هنا تتغير في كل العقود التي لم تُوقّع.
      </p>
      {list.length > 0 && (
        <ul className="mb-4 divide-y divide-gray-100 rounded-xl border border-gray-200">
          {list.map((v) => (
            <li key={v.key} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-brand-700">{`{{${v.key}}}`}</p>
                <p className="truncate text-sm text-gray-600">{v.source ? SOURCE_LABEL[v.source] : v.value}</p>
              </div>
              <button
                className="btn-ghost p-2"
                aria-label={`تعديل ${v.key}`}
                disabled={busy}
                onClick={() => {
                  setEditing(v.key);
                  setName(v.key);
                  setValue(v.value);
                  setSource(v.source ?? "fixed");
                  setError(null);
                }}
              >
                <Pencil className="size-4" />
              </button>
              <button className="btn-ghost p-2 text-red-600" aria-label={`حذف ${v.key}`} disabled={busy} onClick={() => void remove(v)}>
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div>
          <label className="label" htmlFor="cv-name">اسم المتغير</label>
          <input id="cv-name" className="input" value={name} disabled={Boolean(editing)} placeholder="مثال: مدة العقد" onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="cv-source">نوع القيمة</label>
          <SourceSelect id="cv-source" value={source} onChange={setSource} />
          {source === "admin" && <p className="mt-1 text-xs text-gray-500">تُدخل القيمة في ملف كل موظف من صفحة «الموظفون»، أو بعمود يحمل اسم المتغير في ملف Excel.</p>}
        </div>
        <div className={source === "fixed" ? "" : "hidden"}>
          <label className="label" htmlFor="cv-value">القيمة التي تظهر في العقد</label>
          <textarea id="cv-value" className="input" rows={2} value={value} placeholder="مثال: سنة ميلادية واحدة" onChange={(e) => setValue(e.target.value)} />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2">
          <button type="submit" className="btn-primary flex-1 py-2.5" disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : editing ? <Save className="size-4" /> : <Plus className="size-4" />}
            {editing ? "حفظ القيمة" : "إضافة المتغير"}
          </button>
          {editing && (
            <button type="button" className="btn-outline px-4" onClick={reset} disabled={busy}>
              إلغاء
            </button>
          )}
        </div>
      </form>
    </Modal>,
    document.body,
  );
}

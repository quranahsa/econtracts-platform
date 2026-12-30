"use client";
import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "./toast";
import { useChangeVariables } from "./useContractVariables";
import { makeVariable, SourceSelect, type SourceChoice } from "./VariableSource";
import { normalizeVariableKey, REPRESENTATIVE_KEYS, unknownVariables, validateVariableKey, variableLabel } from "@/lib/custom-variables";

/** متغيرات النص التي لا قيمة لها: تُكتب قيمها كلها هنا وتُحفظ دفعة واحدة */
export default function MissingVariables({ keys }: { keys: string[] }) {
  const change = useChangeVariables();
  const [rows, setRows] = useState<Record<string, { source: SourceChoice; value: string }>>({});
  const [busy, setBusy] = useState(false);
  const rep = keys.filter((k) => REPRESENTATIVE_KEYS.includes(k));
  const rest = keys.filter((k) => !rep.includes(k));
  // اسم فيه مسافات أو رموز لا يُحفظ كمتغير، ويُصحَّح في النص
  const invalid = rest.filter((k) => normalizeVariableKey(k) !== k || validateVariableKey(k, []));
  const list = rest.filter((k) => !invalid.includes(k));
  const row = (k: string) => rows[k] ?? { source: "fixed" as const, value: "" };
  const ready = list.filter((k) => row(k).source !== "fixed" || row(k).value.trim());

  const save = async () => {
    const nested = ready.find((k) => row(k).source === "fixed" && unknownVariables(row(k).value, []).length);
    if (nested) return toast(`قيمة «${variableLabel(nested)}» فيها متغير غير معروف`, "error");
    setBusy(true);
    try {
      await change((cur) => [...cur, ...ready.filter((k) => !cur.some((v) => v.key === k)).map((k) => makeVariable(k, row(k).source, row(k).value))]);
      toast(ready.length === 1 ? "تم حفظ المتغير" : `تم حفظ ${ready.length} متغيرات`);
    } catch (e) {
      toast("تعذر الحفظ: " + (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="font-semibold">
        في النص {keys.length === 1 ? "متغير" : `متغيرات (${keys.length})`} بلا قيمة. لن يتمكن الموظفون من توقيع هذا العقد حتى تكتمل.
      </p>
      {rep.length > 0 && (
        <p>
          {rep.map(variableLabel).join("، ")}: تُكتب في{" "}
          <a href="#representative" className="font-semibold underline">
            خانة ممثل الجمعية
          </a>
          .
        </p>
      )}
      {invalid.length > 0 && <p>صحّح كتابة هذه المتغيرات في النص (حروف وأرقام وشرطة سفلية فقط): {invalid.map((k) => `{{${k}}}`).join("، ")}</p>}
      {list.length > 0 && (
        <>
          <ul className="space-y-2">
            {list.map((k) => (
              <li key={k} className="grid gap-1.5 rounded-lg bg-white p-2 sm:grid-cols-[8rem_1fr_1fr] sm:items-center">
                <span className="text-xs font-bold text-gray-800">{variableLabel(k)}</span>
                <SourceSelect
                  className="input px-2 py-1.5 text-xs"
                  label={`نوع ${variableLabel(k)}`}
                  value={row(k).source}
                  onChange={(source) => setRows((r) => ({ ...r, [k]: { ...row(k), source } }))}
                />
                {row(k).source === "fixed" ? (
                  <input
                    className="input px-2 py-1.5 text-xs"
                    aria-label={`قيمة ${variableLabel(k)}`}
                    placeholder="القيمة"
                    value={row(k).value}
                    onChange={(e) => setRows((r) => ({ ...r, [k]: { ...row(k), value: e.target.value } }))}
                  />
                ) : (
                  <span className="text-xs text-gray-500">
                    {row(k).source === "admin" ? "تُدخل في ملف كل موظف أو من Excel" : "تظهر له خانة في صفحة التوقيع"}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={busy || !ready.length} onClick={() => void save()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
            حفظ المتغيرات المكتملة ({ready.length} من {list.length})
          </button>
        </>
      )}
    </div>
  );
}

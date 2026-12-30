"use client";
import type { ContractVariable } from "@/lib/types";

export type SourceChoice = "fixed" | NonNullable<ContractVariable["source"]>;

export const SOURCE_LABEL: Record<SourceChoice, string> = {
  fixed: "قيمة واحدة لكل العقود",
  admin: "تختلف لكل موظف، تدخلها الإدارة",
  employee: "يكتبها الموظف قبل التوقيع",
};

export function makeVariable(key: string, source: SourceChoice, value: string): ContractVariable {
  return source === "fixed" ? { key, value: value.trim() } : { key, value: "", source };
}

export function SourceSelect({ id, value, onChange, label, className }: { id?: string; value: SourceChoice; onChange: (v: SourceChoice) => void; label?: string; className?: string }) {
  return (
    <select id={id} aria-label={label} className={className ?? "input"} value={value} onChange={(e) => onChange(e.target.value as SourceChoice)}>
      {(Object.keys(SOURCE_LABEL) as SourceChoice[]).map((k) => (
        <option key={k} value={k}>
          {SOURCE_LABEL[k]}
        </option>
      ))}
    </select>
  );
}

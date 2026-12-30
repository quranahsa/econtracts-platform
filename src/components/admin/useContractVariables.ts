"use client";
import { useAdmin } from "./AdminShell";
import type { ContractVariable } from "@/lib/types";

/** حفظ المتغيرات: تُقرأ القائمة الحالية من الخادم ثم تُعدَّل، حتى لا تضيع إضافات مستخدم آخر */
export function useChangeVariables() {
  const { supabase, reloadSettings } = useAdmin();
  return async (fn: (cur: ContractVariable[]) => ContractVariable[]) => {
    const { data, error: e1 } = await supabase.from("app_settings").select("contract_variables").eq("id", 1).single();
    if (e1) throw new Error(e1.message);
    const next = fn((data?.contract_variables ?? []) as ContractVariable[]);
    const { error: e2 } = await supabase.from("app_settings").update({ contract_variables: next }).eq("id", 1);
    if (e2) throw new Error(e2.message);
    await reloadSettings();
  };
}

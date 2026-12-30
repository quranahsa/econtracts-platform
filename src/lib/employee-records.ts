import "server-only";
import { isUuid } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { normalizeNationalId } from "@/lib/utils";

/** من يطلب: رقم الهوية أو الرابط الشخصي، ومعه العقد المختار (record) إن كان للشخص أكثر من وظيفة */
export interface PersonRef {
  national_id?: string;
  token?: string;
  record?: string;
  role_id?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

/**
 * صفوف الشخص الواحد: صف لكل وظيفة، ولكل صف عقده.
 * الرابط الشخصي لأي صف يفتح كل عقود صاحبه.
 */
export async function personRecords(ref: PersonRef, columns: string): Promise<{ rows: Row[]; byToken: boolean; tokenRecord?: string }> {
  const sb = getServiceSupabase();
  let nid = normalizeNationalId(ref.national_id ?? "");
  let tokenRecord: string | undefined;
  const byToken = isUuid(ref.token);
  if (byToken) {
    const { data } = await sb.from("employees").select("id,national_id").eq("invite_token", ref.token!).maybeSingle();
    if (!data) return { rows: [], byToken };
    nid = data.national_id;
    tokenRecord = data.id;
  }
  if (!nid) return { rows: [], byToken };
  const { data, error } = await sb.from("employees").select(columns).eq("national_id", nid).order("created_at").order("id");
  if (error) throw new Error(error.message);
  return { rows: (data as Row[]) ?? [], byToken, tokenRecord };
}

/** الصف المقصود: المختار صراحة، ثم صاحب الرابط، ثم صاحب الوظيفة المرسلة، ثم الأول */
export function pickRecord(rows: Row[], ref: PersonRef, tokenRecord?: string): Row | null {
  if (ref.record) return rows.find((r) => r.id === ref.record) ?? null;
  return rows.find((r) => r.id === tokenRecord) ?? (ref.role_id ? rows.find((r) => r.role_id === ref.role_id) : undefined) ?? rows[0] ?? null;
}

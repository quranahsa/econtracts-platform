import "server-only";
import type { PoolClient } from "pg";
import type { Gender } from "@/lib/utils";

/** صف من ملف الاستيراد بعد تنظيفه */
export interface ImportRow {
  line: number;
  national_id: string;
  full_name: string;
  phone: string;
  phone2: string;
  email: string;
  national_address: string;
  gender: Gender | null;
  id_confirmed: boolean;
  /** معرّف الوظيفة، أو new:اسمها لوظيفة لم تُنشأ بعد (للمعاينة)، أو فارغ */
  role: string;
  extra: Record<string, string>;
}

/**
 * ما سيحدث لكل صف:
 *  - new: شخص جديد، update: تحديث صف الوظيفة نفسها
 *  - extra: وظيفة أخرى للشخص نفسه، فيُضاف له عقد آخر
 *  - role: تتغير وظيفته المسجلة (لم يوقّع عقدها بعد)
 *  - merged: وظيفة مكررة أو فارغة، تُؤخذ منه بيانات الشخص فقط
 *  - skipped: مسجل خارج نطاق المستخدم (رجال/نساء)
 */
export type ImportAction = "new" | "update" | "extra" | "role" | "merged" | "skipped";

export interface ImportPlanRow {
  line: number;
  action: ImportAction;
  /** وظيفته المسجلة قبل الاستيراد (في role) أو وظائفه الأخرى (في extra) */
  roles?: string[];
  id_confirmed?: boolean;
}

interface Existing {
  id: string;
  national_id: string;
  role_id: string | null;
  role_name: string | null;
  full_name: string;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  national_address: string | null;
  gender: Gender | null;
  id_confirmed: boolean;
  extra: Record<string, string> | null;
  signed: boolean;
}

export async function importEmployees(
  c: Pick<PoolClient, "query">,
  rows: ImportRow[],
  opts: { scope: Gender | null; year: number; apply: boolean },
): Promise<ImportPlanRow[]> {
  const people = new Map<string, ImportRow[]>();
  for (const r of rows) people.set(r.national_id, [...(people.get(r.national_id) ?? []), r]);
  const found = await c.query(
    `select e.id, e.national_id, e.role_id, r.name as role_name, e.full_name, e.phone, e.phone2, e.email, e.national_address,
            e.gender, e.id_confirmed, e.extra,
            exists (select 1 from contracts k where k.employee_id = e.id and k.status = 'signed' and k.contract_year = $2) as signed
       from employees e left join job_roles r on r.id = e.role_id
      where e.national_id = any($1) order by e.created_at, e.id${opts.apply ? " for update of e" : ""}`,
    [[...people.keys()], opts.year],
  );
  const existing = new Map<string, Existing[]>();
  for (const e of found.rows as Existing[]) existing.set(e.national_id, [...(existing.get(e.national_id) ?? []), e]);

  const plan: ImportPlanRow[] = [];
  for (const [nid, list] of people) {
    const recs = existing.get(nid) ?? [];
    if (opts.scope && recs.some((e) => e.gender !== opts.scope)) {
      plan.push(...list.map((r) => ({ line: r.line, action: "skipped" as const })));
      continue;
    }
    // بيانات الشخص واحدة لكل عقوده: أول قيمة مكتوبة في الملف، ثم المحفوظ. الخانة الفارغة لا تمسح شيئاً
    const first = <K extends "full_name" | "phone" | "phone2" | "email" | "national_address" | "gender">(k: K) =>
      list.map((r) => r[k]).find(Boolean) || recs.map((r) => r[k]).find(Boolean) || null;
    const id_confirmed = list.some((r) => r.id_confirmed) || recs.some((r) => r.id_confirmed);
    const phone = first("phone") ?? first("phone2");
    // رقمان مختلفان في صفّي الشخص نفسه: الآخر جواله الثاني
    const phone2 = [...list.map((r) => r.phone2), ...list.map((r) => r.phone), ...recs.map((r) => r.phone2)].find((p) => p && p !== phone) ?? null;
    const person = {
      full_name: first("full_name") ?? "",
      phone,
      phone2,
      email: first("email"),
      national_address: first("national_address"),
      gender: first("gender") ?? opts.scope,
      id_confirmed,
    };

    const targets = new Map<ImportRow, Existing | null>(); // null: صف جديد
    const seen = new Set<string>();
    const withRole = list.filter((r) => r.role && !seen.has(r.role) && seen.add(r.role));
    for (const r of withRole) {
      const same = recs.find((e) => e.role_id === r.role);
      if (same) targets.set(r, same);
    }
    let rest = withRole.filter((r) => !targets.has(r));
    // وظيفة واحدة مسجلة لم ترد في الملف ولم يُوقَّع عقدها: تصحيح للوظيفة لا عقد إضافي
    if (rest.length && recs.length === 1 && !targets.size && (!recs[0].role_id || !recs[0].signed)) {
      targets.set(rest[0], recs[0]);
      rest = rest.slice(1);
    }
    rest.forEach((r) => targets.set(r, null));
    // صف بلا وظيفة لشخص غير مسجل
    if (!recs.length && !targets.size) targets.set(list[0], null);

    let known = recs.length > 0;
    for (const r of list) {
      const t = targets.get(r);
      const base = { line: r.line, id_confirmed };
      if (t === undefined) plan.push({ ...base, action: recs.length && !r.role ? "update" : "merged" });
      else if (t) {
        const moved = Boolean(r.role && t.role_id && t.role_id !== r.role);
        plan.push(moved ? { ...base, action: "role", roles: [t.role_name ?? ""] } : { ...base, action: "update" });
      } else {
        plan.push(known ? { ...base, action: "extra", roles: recs.map((e) => e.role_name ?? "").filter(Boolean) } : { ...base, action: "new" });
        known = true;
      }
    }
    if (!opts.apply) continue;

    const values = [person.full_name, person.phone, person.phone2, person.email, person.national_address, person.gender, person.id_confirmed];
    // المحفّز employee_person_sync ينشر بيانات الشخص على بقية صفوفه
    if (recs.length && ![...targets.values()].some(Boolean)) {
      await c.query(
        `update employees set full_name = $2, phone = $3, phone2 = $4, email = $5, national_address = $6, gender = $7, id_confirmed = $8 where id = $1`,
        [recs[0].id, ...values],
      );
    }
    for (const [r, t] of targets) {
      if (t) {
        await c.query(
          `update employees set full_name = $2, phone = $3, phone2 = $4, email = $5, national_address = $6, gender = $7, id_confirmed = $8,
                  role_id = $9, extra = extra || $10::jsonb where id = $1`,
          [t.id, ...values, r.role || t.role_id, JSON.stringify(r.extra)],
        );
      } else {
        await c.query(
          `insert into employees (full_name, phone, phone2, email, national_address, gender, id_confirmed, role_id, extra, national_id, source)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, 'import')`,
          [...values, r.role || null, JSON.stringify(r.extra), nid],
        );
      }
    }
  }
  return plan;
}

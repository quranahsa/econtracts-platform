import { query, withTransaction } from "@/lib/db/sql";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";
import { putObject } from "@/lib/storage/server";

/**
 * نقل البيانات والملفات من Supabase إلى قاعدة CranL (مرة واحدة).
 * يتطلب ضبط SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY مؤقتاً في متغيرات التطبيق.
 */

const TABLES = ["job_roles", "contract_templates", "app_settings", "employees", "contracts", "edit_requests", "whatsapp_logs"];

function src() {
  const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY ?? "";
  if (!url || !key) throw new Error("أضف SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY إلى متغيرات التطبيق أولاً");
  return { url, headers: { apikey: key, Authorization: `Bearer ${key}` } };
}

async function fetchTable(table: string): Promise<Record<string, unknown>[]> {
  const { url, headers } = src();
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(`${url}/rest/v1/${table}?select=*`, {
      signal: AbortSignal.timeout(30_000),
      headers: { ...headers, Range: `${from}-${from + 999}`, "Range-Unit": "items" },
      cache: "no-store",
    });
    if (!r.ok) {
      const t = await r.text();
      // جدول غير موجود في المصدر (ترحيل لم يُطبَّق) — نتخطاه
      if (r.status === 404 || /does not exist|schema cache/.test(t)) return out;
      throw new Error(`تعذر قراءة ${table} من Supabase: ${r.status} ${t.slice(0, 200)}`);
    }
    const rows = (await r.json()) as Record<string, unknown>[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function filePaths(): Promise<Array<[string, string]>> {
  const list: Array<[string, string]> = [];
  const c = await query<{ pdf_path: string | null; image_path: string | null; signature_path: string | null }>(
    `select pdf_path, image_path, signature_path from contracts order by created_at, id`,
  );
  for (const r of c) for (const p of [r.pdf_path, r.image_path, r.signature_path]) if (p) list.push(["signed-contracts", p]);
  const t = await query<{ background_path: string | null; source_file_path: string | null; pdf_page_paths: string[] | null }>(
    `select background_path, source_file_path, pdf_page_paths from contract_templates order by id`,
  );
  for (const r of t)
    for (const p of [r.background_path, r.source_file_path, ...(r.pdf_page_paths ?? [])]) if (p) list.push(["templates", p]);
  const s = await query<{ logo_path: string | null }>(`select logo_path from app_settings`);
  for (const r of s) if (r.logo_path) list.push(["templates", r.logo_path]);
  return [...new Map(list.map((x) => [x.join("|"), x])).values()];
}

export async function POST(req: Request) {
  if (!(await requireAdmin())) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  const b = (await req.json().catch(() => ({}))) as { step?: string; offset?: number; force?: boolean };
  try {
    if (b.step === "tables") {
      const existing = await query<{ n: number }>(`select count(*) as n from contracts`);
      if ((existing[0]?.n ?? 0) > 0 && !b.force) {
        return errorJson("قاعدة CranL تحتوي عقوداً بالفعل. النقل يستبدل كل البيانات الحالية.", 409, { needs_force: true });
      }
      const data: Record<string, Record<string, unknown>[]> = {};
      for (const t of TABLES) data[t] = await fetchTable(t);
      const counts: Record<string, number> = {};
      await withTransaction(async (c) => {
        await c.query(
          `truncate whatsapp_logs, edit_requests, contracts, employees, contract_templates, job_roles, app_settings restart identity cascade`,
        );
        for (const t of TABLES) {
          const rows = data[t];
          counts[t] = rows.length;
          if (!rows.length) continue;
          const colsRes = await c.query<{ column_name: string }>(
            `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`,
            [t],
          );
          const have = new Set(colsRes.rows.map((r) => r.column_name));
          const cols = Object.keys(rows[0]).filter((k) => have.has(k));
          const list = cols.map((k) => `"${k}"`).join(", ");
          for (let i = 0; i < rows.length; i += 500) {
            await c.query(
              `insert into "${t}" (${list}) select ${list} from jsonb_populate_recordset(null::"${t}", $1::jsonb)`,
              [JSON.stringify(rows.slice(i, i + 500))],
            );
          }
        }
        // صف الإعدادات مطلوب دائماً
        await c.query(`insert into app_settings (id) values (1) on conflict (id) do nothing`);
      });
      const files = await filePaths();
      return json({ ok: true, counts, files: files.length });
    }

    if (b.step === "files") {
      const { url, headers } = src();
      const files = await filePaths();
      const offset = Math.max(0, Number(b.offset ?? 0));
      const batch = files.slice(offset, offset + 10);
      const failed: string[] = [];
      await Promise.all(
        batch.map(async ([bucket, path]) => {
          try {
            const r = await fetch(`${url}/storage/v1/object/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`, {
              signal: AbortSignal.timeout(60_000),
              headers,
              cache: "no-store",
            });
            if (!r.ok) throw new Error(String(r.status));
            await putObject(bucket, path, new Uint8Array(await r.arrayBuffer()), r.headers.get("content-type"));
          } catch (e) {
            failed.push(`${bucket}/${path} (${(e as Error).message})`);
          }
        }),
      );
      return json({ ok: true, total: files.length, next: offset + batch.length, done: offset + batch.length >= files.length, failed });
    }
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
  return errorJson("خطوة غير معروفة");
}

import "server-only";
import { Pool, types, type PoolClient } from "pg";
import { SCHEMA_SQL } from "./schema";
import type { DbResult, Filter, QueryPlan } from "./query";
import { invalidateTable } from "@/lib/cache";
import type { Gender } from "@/lib/utils";

// التواريخ تُعاد كنص ISO (مثل Supabase) بدل كائنات Date
const g = globalThis as unknown as { __ecPool?: Pool; __ecReady?: Promise<void>; __ecMeta?: Promise<Meta>; __ecTypes?: boolean };

// مرة واحدة فقط لكل عملية (الوحدة قد تُحمَّل أكثر من مرة: الخادم + عامل المهام)
if (!g.__ecTypes) {
  g.__ecTypes = true;
  const parseTz = types.getTypeParser(1184);
  const parseTs = types.getTypeParser(1114);
  const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d);
  types.setTypeParser(1184, (v) => iso(parseTz(v)));
  types.setTypeParser(1114, (v) => iso(parseTs(v)));
  types.setTypeParser(20, (v) => Number(v)); // count(*)
}

function sslOption(url: string) {
  const mode = process.env.DATABASE_SSL ?? (/sslmode=(require|verify)/.test(url) ? "true" : "false");
  if (mode === "false" || mode === "0") return undefined;
  return { rejectUnauthorized: mode === "verify" };
}

export function getPool(): Pool {
  if (!g.__ecPool) {
    const url = process.env.DATABASE_URL ?? "";
    if (!url) throw new Error("قاعدة البيانات غير مضبوطة (DATABASE_URL)");
    // Connection pooling: عدد ثابت من الاتصالات يُعاد استخدامها بين كل الطلبات
    //  - max: أقصى عدد اتصالات من هذه النسخة (اجعل مجموعها لكل النسخ أقل من max_connections في قاعدة البيانات)
    //  - connectionTimeoutMillis: لا ينتظر الطلب اتصالاً متاحاً أكثر من 10 ثوانٍ (بدل الانتظار للأبد تحت الضغط)
    //  - statement_timeout: يُلغى أي استعلام يتجاوز 15 ثانية حتى لا يحجز اتصالاً ويوقف البقية
    g.__ecPool = new Pool({
      connectionString: url.replace(/[?&]sslmode=[^&]*/, ""),
      ssl: sslOption(url),
      max: Number(process.env.DATABASE_POOL_MAX ?? 20),
      min: 0,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: Number(process.env.DATABASE_CONNECT_TIMEOUT_MS ?? 10_000),
      statement_timeout: Number(process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? 15_000),
      idle_in_transaction_session_timeout: 30_000,
      keepAlive: true,
      application_name: "econtracts",
    });
    // بدون هذا المستمع: انقطاع اتصال خامل (إعادة تشغيل قاعدة البيانات مثلاً) يُسقط الخادم بالكامل
    g.__ecPool.on("error", (err) => {
      console.error("[db] idle client error:", err.message);
    });
  }
  return g.__ecPool;
}

/** ينشئ الجداول تلقائياً عند أول اتصال (آمن لإعادة التشغيل) */
export function ensureSchema(): Promise<void> {
  if (!g.__ecReady) {
    g.__ecReady = (async () => {
      const c = await getPool().connect();
      try {
        await c.query("select pg_advisory_lock(727001)");
        await c.query(SCHEMA_SQL);
      } finally {
        await c.query("select pg_advisory_unlock(727001)").catch(() => {});
        c.release();
      }
    })().catch((e) => {
      g.__ecReady = undefined;
      throw e;
    });
  }
  return g.__ecReady;
}

export async function query<R = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<R[]> {
  await ensureSchema();
  const r = await getPool().query(text, params);
  return r.rows as R[];
}

export async function withTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const c = await getPool().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// ---------------------------------------------------------------------------
// بيانات الجداول (الأعمدة وأنواعها والمفاتيح) — للتحقق من الأسماء وتحويل القيم
// ---------------------------------------------------------------------------
interface Meta {
  cols: Map<string, Map<string, string>>; // table -> column -> udt_name
  pk: Map<string, string[]>;
}

async function meta(): Promise<Meta> {
  if (!g.__ecMeta) {
    g.__ecMeta = (async () => {
      const rows = await query<{ table_name: string; column_name: string; udt_name: string }>(
        `select table_name, column_name, udt_name from information_schema.columns where table_schema = 'public'`,
      );
      const cols = new Map<string, Map<string, string>>();
      for (const r of rows) {
        if (!cols.has(r.table_name)) cols.set(r.table_name, new Map());
        cols.get(r.table_name)!.set(r.column_name, r.udt_name);
      }
      const pks = await query<{ table_name: string; column_name: string }>(
        `select tc.table_name, kcu.column_name
           from information_schema.table_constraints tc
           join information_schema.key_column_usage kcu
             on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
          where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'`,
      );
      const pk = new Map<string, string[]>();
      for (const r of pks) pk.set(r.table_name, [...(pk.get(r.table_name) ?? []), r.column_name]);
      return { cols, pk };
    })().catch((e) => {
      g.__ecMeta = undefined;
      throw e;
    });
  }
  return g.__ecMeta;
}

/** جداول غير مسموح بالوصول لها عبر باني الاستعلامات (كلمات المرور والملفات) */
const PRIVATE_TABLES = new Set(["admins", "storage_objects"]);

// علاقات التضمين المستخدمة في select("*, rel(cols)")
const RELATIONS: Record<string, { local: string; foreign: string }> = {
  "job_roles.contract_templates": { local: "id", foreign: "role_id" },
  "employees.job_roles": { local: "role_id", foreign: "id" },
  "contracts.employees": { local: "employee_id", foreign: "id" },
  "contracts.job_roles": { local: "role_id", foreign: "id" },
  "contracts.contract_templates": { local: "template_id", foreign: "id" },
  "contract_templates.job_roles": { local: "role_id", foreign: "id" },
  "edit_requests.employees": { local: "employee_id", foreign: "id" },
  "edit_requests.contracts": { local: "contract_id", foreign: "id" },
  "whatsapp_logs.employees": { local: "employee_id", foreign: "id" },
  "whatsapp_logs.contracts": { local: "contract_id", foreign: "id" },
};

class QueryError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

const q = (id: string) => `"${id.replace(/"/g, '""')}"`;

function tableCols(m: Meta, table: string): Map<string, string> {
  const c = m.cols.get(table);
  if (!c || PRIVATE_TABLES.has(table)) throw new QueryError(`relation "public.${table}" does not exist`, "42P01");
  return c;
}

function checkCol(cols: Map<string, string>, table: string, col: string) {
  if (!cols.has(col)) throw new QueryError(`column ${table}.${col} does not exist`, "42703");
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** يحوّل نص select إلى أعمدة SQL مع دعم العلاقات المتداخلة */
function selectList(m: Meta, table: string, alias: string, columns: string): string {
  const cols = tableCols(m, table);
  const parts: string[] = [];
  for (const item of splitTop(columns || "*")) {
    const emb = item.match(/^([a-z_][a-z0-9_]*)(?:!inner)?\(([\s\S]*)\)$/);
    if (emb) {
      const [, rel, inner] = emb;
      const r = RELATIONS[`${table}.${rel}`];
      if (!r) throw new QueryError(`Could not find a relationship between '${table}' and '${rel}'`, "PGRST200");
      const relCols = tableCols(m, rel);
      checkCol(cols, table, r.local);
      checkCol(relCols, rel, r.foreign);
      const sub = selectList(m, rel, "e_" + rel, inner);
      parts.push(
        `(select row_to_json(x) from (select ${sub} from ${q(rel)} as ${q("e_" + rel)} where ${q("e_" + rel)}.${q(r.foreign)} = ${q(alias)}.${q(r.local)} limit 1) x) as ${q(rel)}`,
      );
    } else if (item === "*") {
      parts.push(`${q(alias)}.*`);
    } else {
      const col = item.replace(/::.*$/, "");
      if (!/^[a-z_][a-z0-9_]*$/.test(col)) throw new QueryError(`invalid column "${item}"`);
      checkCol(cols, table, col);
      parts.push(`${q(alias)}.${q(col)}`);
    }
  }
  return parts.join(", ");
}

function toDb(udt: string | undefined, v: unknown): unknown {
  if (v === undefined) return null;
  if ((udt === "jsonb" || udt === "json") && v !== null) return JSON.stringify(v);
  return v;
}

function whereClause(m: Meta, table: string, alias: string, filters: Filter[], params: unknown[]): string {
  if (!filters.length) return "";
  const cols = tableCols(m, table);
  const conds = filters.map(({ col, op, value }) => {
    checkCol(cols, table, col);
    const c = `${q(alias)}.${q(col)}`;
    const udt = cols.get(col);
    const p = (v: unknown) => {
      params.push(toDb(udt, v));
      return `$${params.length}`;
    };
    switch (op) {
      case "eq":
        return `${c} = ${p(value)}`;
      case "neq":
        return `${c} <> ${p(value)}`;
      case "gt":
        return `${c} > ${p(value)}`;
      case "gte":
        return `${c} >= ${p(value)}`;
      case "lt":
        return `${c} < ${p(value)}`;
      case "lte":
        return `${c} <= ${p(value)}`;
      case "like":
        return `${c} like ${p(value)}`;
      case "ilike":
        return `${c} ilike ${p(value)}`;
      case "in": {
        const arr = Array.isArray(value) ? value : [];
        if (!arr.length) return "false";
        return `${c} = any(${p(arr)})`;
      }
      case "is":
        if (value === null) return `${c} is null`;
        return `${c} is ${value ? "true" : "false"}`;
      default:
        throw new QueryError(`unsupported filter ${op as string}`);
    }
  });
  return " where " + conds.join(" and ");
}

function orderClause(m: Meta, table: string, alias: string, order: QueryPlan["order"]): string {
  if (!order.length) return "";
  const cols = tableCols(m, table);
  return (
    " order by " +
    order
      .map((o) => {
        checkCol(cols, table, o.col);
        return `${q(alias)}.${q(o.col)} ${o.ascending ? "asc" : "desc"}`;
      })
      .join(", ")
  );
}

function finish(rows: Record<string, unknown>[], plan: QueryPlan, count: number | null, wantRows: boolean): DbResult {
  if (!wantRows) return { data: null, error: null, count };
  if (plan.single) {
    if (rows.length === 1) return { data: rows[0], error: null, count };
    if (rows.length === 0 && plan.single === "maybe") return { data: null, error: null, count };
    return {
      data: null,
      error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" },
      count,
    };
  }
  return { data: rows, error: null, count };
}

/** شرط النطاق (رجال/نساء) لكل جدول فيه بيانات أشخاص */
function scopeCondition(table: string, scope: Gender, params: unknown[]): string | null {
  if (table === "employees" || table === "employee_status" || table === "license_applications") {
    params.push(scope);
    return `"t"."gender" = $${params.length}`;
  }
  if (table === "contracts" || table === "edit_requests" || table === "whatsapp_logs") {
    params.push(scope);
    return `exists (select 1 from employees as se where se.id = "t"."employee_id" and se.gender = $${params.length})`;
  }
  // الوظائف وعقودها: يرى نوعه والمشترك
  if (table === "job_roles") {
    params.push(scope);
    return `("t"."gender" is null or "t"."gender" = $${params.length})`;
  }
  if (table === "contract_templates") {
    params.push(scope);
    return `exists (select 1 from job_roles as sr where sr.id = "t"."role_id" and (sr.gender is null or sr.gender = $${params.length}))`;
  }
  return null;
}

const OUT_OF_SCOPE = "خارج نطاق صلاحيتك (رجال/نساء)";

/** قيود الكتابة لمن حُدّد نطاقه: لا ينشئ ولا ينقل شيئاً خارج نطاقه، والوظائف المشتركة للقراءة فقط */
async function scopeWrite(plan: QueryPlan, scope: Gender): Promise<QueryPlan> {
  const deny = () => new QueryError(OUT_OF_SCOPE, "42501");
  const { table, action } = plan;
  const inserting = action === "insert" || action === "upsert";
  const rows = (Array.isArray(plan.values) ? plan.values : [plan.values ?? {}]) as Record<string, unknown>[];
  const ownsGender = table === "employees" || table === "job_roles";
  // هوية مسجلة خارج النطاق (أو لم يُحدَّد جنسها): لا يُضاف لها عقد ولا تُمس بياناتها
  if (table === "employees" && inserting) {
    const nids = rows.map((r) => r.national_id).filter(Boolean);
    const other = await query(`select 1 from employees where national_id = any($1::text[]) and gender is distinct from $2 limit 1`, [nids, scope]);
    if (other.length) throw new QueryError("رقم الهوية مسجل خارج نطاق صلاحيتك", "42501");
  }
  if (ownsGender && rows.some((r) => (inserting ? r.gender != null : r.gender !== undefined) && r.gender !== scope)) throw deny();
  if ((table === "job_roles" || table === "contract_templates") && action === "upsert") throw deny();
  if (table === "contract_templates" && action === "update" && rows.some((r) => r.role_id !== undefined)) throw deny();
  if ((table === "employees" || table === "contract_templates") && action !== "delete") {
    const ids = [...new Set(rows.map((r) => r.role_id).filter(Boolean))];
    if (ids.length) {
      // الموظف: وظيفة من نطاقه أو مشتركة. القالب: وظيفة من نطاقه فقط
      const ok = await query<{ n: number }>(
        `select count(*) as n from job_roles where id = any($1::uuid[]) and (gender = $2 or ($3 and gender is null))`,
        [ids, scope, table === "employees"],
      );
      if (ok[0].n !== ids.length) throw deny();
    }
  }
  if (inserting && ownsGender) return { ...plan, values: rows.map((r) => ({ ...r, gender: scope })) };
  return plan;
}

/**
 * ينفّذ خطة استعلام على PostgreSQL ويعيد النتيجة بصيغة supabase-js.
 * scope: يقصر القراءة والكتابة على بيانات الرجال أو النساء (لمستخدمي لوحة التحكم محدودي النطاق)
 */
export async function executePlan(plan: QueryPlan, scope: Gender | null = null): Promise<DbResult> {
  try {
    const m = await meta();
    if (scope && plan.action !== "select") plan = await scopeWrite(plan, scope);
    const table = plan.table;
    const cols = tableCols(m, table);
    const params: unknown[] = [];
    const scopedWhere = () => {
      const where = whereClause(m, table, "t", plan.filters, params);
      let cond = scope && scopeCondition(table, scope, params);
      // تعديل الوظائف وعقودها وحذفها: نوع المستخدم فقط دون المشترك
      if (cond && plan.action !== "select") cond = cond.replace(/("t"|sr)\."?gender"? is null or /, "");
      return cond ? `${where ? `${where} and` : " where"} ${cond}` : where;
    };
    const scopedEmployees = scope && table === "employees";

    if (plan.action === "select") {
      const where = scopedWhere();
      let count: number | null = null;
      if (plan.count) {
        const r = await query<{ n: number }>(`select count(*) as n from ${q(table)} as t${where}`, params);
        count = r[0]?.n ?? 0;
        if (plan.head) return { data: null, error: null, count };
      }
      let sql = `select ${selectList(m, table, "t", plan.columns ?? "*")} from ${q(table)} as t${where}`;
      sql += orderClause(m, table, "t", plan.order);
      if (plan.limit != null) sql += ` limit ${Math.max(0, Math.floor(plan.limit))}`;
      if (plan.offset != null) sql += ` offset ${Math.max(0, Math.floor(plan.offset))}`;
      const rows = await query(sql, params);
      return finish(rows, plan, count, true);
    }

    let mutation: string;
    if (plan.action === "insert" || plan.action === "upsert") {
      const rowsIn = (Array.isArray(plan.values) ? plan.values : [plan.values ?? {}]) as Record<string, unknown>[];
      if (!rowsIn.length) return { data: plan.returning ? [] : null, error: null, count: null };
      const keys = [...new Set(rowsIn.flatMap((r) => Object.keys(r)))];
      keys.forEach((k) => checkCol(cols, table, k));
      const valuesSql = rowsIn
        .map(
          (r) =>
            "(" +
            keys
              .map((k) => {
                if (!(k in r) || r[k] === undefined) return "default";
                params.push(toDb(cols.get(k), r[k]));
                return `$${params.length}`;
              })
              .join(", ") +
            ")",
        )
        .join(", ");
      mutation = `insert into ${q(table)} (${keys.map(q).join(", ")}) values ${valuesSql}`;
      if (plan.action === "upsert") {
        const conflict = plan.onConflict ? plan.onConflict.split(",").map((s) => s.trim()) : (m.pk.get(table) ?? ["id"]);
        conflict.forEach((k) => checkCol(cols, table, k));
        const upd = keys.filter((k) => !conflict.includes(k));
        mutation +=
          ` on conflict (${conflict.map(q).join(", ")}) ` +
          (plan.ignoreDuplicates || !upd.length
            ? "do nothing"
            : "do update set " + upd.map((k) => `${q(k)} = excluded.${q(k)}`).join(", "));
        if (scopedEmployees && !plan.ignoreDuplicates && upd.length) {
          // رقم هوية موجود خارج النطاق (أو لم يُحدَّد جنسه): لا يُمس
          params.push(scope);
          mutation += ` where "employees"."gender" = $${params.length}`;
        }
      }
    } else if (plan.action === "update") {
      const vals = plan.values as Record<string, unknown>;
      const keys = Object.keys(vals ?? {}).filter((k) => vals[k] !== undefined);
      if (!keys.length) throw new QueryError("no values to update");
      keys.forEach((k) => checkCol(cols, table, k));
      const set = keys
        .map((k) => {
          params.push(toDb(cols.get(k), vals[k]));
          return `${q(k)} = $${params.length}`;
        })
        .join(", ");
      // تحديث بدون شروط ممنوع لتجنّب تعديل كل الصفوف بالخطأ
      if (!plan.filters.length) throw new QueryError("UPDATE requires a WHERE clause", "21000");
      mutation = `update ${q(table)} as t set ${set}${scopedWhere()}`;
    } else {
      if (!plan.filters.length) throw new QueryError("DELETE requires a WHERE clause", "21000");
      mutation = `delete from ${q(table)} as t${scopedWhere()}`;
    }

    if (!plan.returning) {
      await query(mutation, params);
      invalidateTable(table);
      return { data: null, error: null, count: null };
    }
    const sql = `with t as (${mutation} returning *) select ${selectList(m, table, "t", plan.returning)} from t`;
    const rows = await query(sql, params);
    invalidateTable(table);
    return finish(rows, plan, null, true);
  } catch (e) {
    const err = e as { message?: string; code?: string; detail?: string };
    return { data: null, error: { message: err.message ?? String(e), code: err.code, details: err.detail }, count: null };
  }
}

/** حالة مجمع الاتصالات (لصفحة Health check) */
export function poolStats() {
  const p = g.__ecPool;
  return p ? { total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount, max: p.options.max ?? 0 } : null;
}

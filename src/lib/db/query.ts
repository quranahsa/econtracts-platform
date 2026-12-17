/**
 * باني استعلامات بسيط بنفس واجهة supabase-js (الجزء الذي تستخدمه المنصة فقط)
 * يعمل في المتصفح والخادم: يبني "خطة" استعلام ثم يمررها إلى منفّذ
 *  - في الخادم: تُنفَّذ مباشرة على PostgreSQL (src/lib/db/sql.ts)
 *  - في المتصفح: تُرسل إلى /api/db بعد التحقق من جلسة المشرف
 */

export type FilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "is" | "like" | "ilike";

export interface Filter {
  col: string;
  op: FilterOp;
  value: unknown;
}

export interface QueryPlan {
  table: string;
  action: "select" | "insert" | "update" | "upsert" | "delete";
  columns?: string; // نص select (قد يحتوي علاقات مثل job_roles(name))
  returning?: string; // select() بعد insert/update/delete
  values?: Record<string, unknown> | Record<string, unknown>[];
  onConflict?: string;
  ignoreDuplicates?: boolean;
  filters: Filter[];
  order: Array<{ col: string; ascending: boolean }>;
  limit?: number;
  offset?: number;
  single?: "single" | "maybe";
  count?: boolean;
  head?: boolean;
}

export interface DbError {
  message: string;
  code?: string;
  details?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface DbResult<T = any> {
  data: T;
  error: DbError | null;
  count: number | null;
}

export type Executor = (plan: QueryPlan) => Promise<DbResult>;

export class QueryBuilder<T = any[]> implements PromiseLike<DbResult<T>> {
  private plan: QueryPlan;

  constructor(
    table: string,
    private exec: Executor,
  ) {
    this.plan = { table, action: "select", filters: [], order: [] };
  }

  select(columns = "*", opts?: { count?: "exact" | "planned" | "estimated"; head?: boolean }): this {
    if (this.plan.action === "select") {
      this.plan.columns = columns;
      if (opts?.count) this.plan.count = true;
      if (opts?.head) this.plan.head = true;
    } else {
      this.plan.returning = columns;
    }
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.plan.action = "insert";
    this.plan.values = values;
    return this;
  }

  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    opts?: { onConflict?: string; ignoreDuplicates?: boolean },
  ): this {
    this.plan.action = "upsert";
    this.plan.values = values;
    this.plan.onConflict = opts?.onConflict;
    this.plan.ignoreDuplicates = opts?.ignoreDuplicates;
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.plan.action = "update";
    this.plan.values = values;
    return this;
  }

  delete(): this {
    this.plan.action = "delete";
    return this;
  }

  private f(col: string, op: FilterOp, value: unknown): this {
    this.plan.filters.push({ col, op, value });
    return this;
  }
  eq(col: string, v: unknown) {
    return this.f(col, "eq", v);
  }
  neq(col: string, v: unknown) {
    return this.f(col, "neq", v);
  }
  gt(col: string, v: unknown) {
    return this.f(col, "gt", v);
  }
  gte(col: string, v: unknown) {
    return this.f(col, "gte", v);
  }
  lt(col: string, v: unknown) {
    return this.f(col, "lt", v);
  }
  lte(col: string, v: unknown) {
    return this.f(col, "lte", v);
  }
  in(col: string, v: readonly unknown[]) {
    return this.f(col, "in", [...v]);
  }
  is(col: string, v: null | boolean) {
    return this.f(col, "is", v);
  }
  like(col: string, v: string) {
    return this.f(col, "like", v);
  }
  ilike(col: string, v: string) {
    return this.f(col, "ilike", v);
  }
  match(obj: Record<string, unknown>): this {
    for (const [k, v] of Object.entries(obj)) this.f(k, "eq", v);
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.plan.order.push({ col, ascending: opts?.ascending ?? true });
    return this;
  }
  limit(n: number): this {
    this.plan.limit = n;
    return this;
  }
  range(from: number, to: number): this {
    this.plan.offset = from;
    this.plan.limit = to - from + 1;
    return this;
  }
  single(): QueryBuilder<any> {
    this.plan.single = "single";
    return this as QueryBuilder<any>;
  }
  maybeSingle(): QueryBuilder<any> {
    this.plan.single = "maybe";
    return this as QueryBuilder<any>;
  }

  then<R1 = DbResult<T>, R2 = never>(
    onfulfilled?: ((value: DbResult<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    const p = this.exec(this.plan).catch(
      (e): DbResult => ({ data: null, error: { message: e instanceof Error ? e.message : String(e) }, count: null }),
    );
    return p.then(onfulfilled as never, onrejected);
  }
}

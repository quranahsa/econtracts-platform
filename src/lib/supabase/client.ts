"use client";
import { QueryBuilder, type DbResult, type QueryPlan } from "@/lib/db/query";
import { fetchJson } from "@/lib/fetch-json";
import type { Channel, DbClient, StorageApi } from "@/lib/db/client-types";

/**
 * عميل المتصفح: كل الاستعلامات تمر عبر /api/db (للمشرف فقط)،
 * والملفات عبر /api/storage، والتحديث المباشر عبر استطلاع دوري.
 */

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await r.json().catch(() => ({ error: { message: `HTTP ${r.status}` } }));
  if (!r.ok && !data?.error) throw new Error(`HTTP ${r.status}`);
  return data as T;
}

async function execRemote(plan: QueryPlan): Promise<DbResult> {
  const res = await postJson<DbResult & { error: { message: string } | string | null }>("/api/db", plan);
  if (typeof res.error === "string") return { data: null, error: { message: res.error }, count: null };
  return { data: res.data ?? null, error: res.error ?? null, count: res.count ?? null };
}

type StorageRes<T> = { data: T | null; error: { message: string } | null };

async function storageAction<T>(body: Record<string, unknown>): Promise<StorageRes<T>> {
  try {
    const r = await fetchJson(
      "/api/storage/admin",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin",
      },
      { retry: body.action === "sign" },
    );
    if (!r.ok || r.data.error) return { data: null, error: { message: String(r.data.error ?? `HTTP ${r.status}`) } };
    return { data: (r.data.data ?? null) as T | null, error: null };
  } catch (e) {
    return { data: null, error: { message: (e as Error).message } };
  }
}

async function putTo(url: string, body: Blob | ArrayBuffer | Uint8Array, contentType?: string) {
  try {
    const blob = body instanceof Blob ? body : new Blob([body as BlobPart]);
    const r = await fetch(url, {
      method: "PUT",
      body: blob,
      headers: { "Content-Type": contentType || blob.type || "application/octet-stream" },
      credentials: "same-origin",
    });
    if (!r.ok) {
      const j = await r.json().catch(() => null);
      return { data: null, error: { message: j?.error ?? `HTTP ${r.status}` } };
    }
    return { data: { path: "" }, error: null };
  } catch (e) {
    return { data: null, error: { message: (e as Error).message } };
  }
}

function browserStorage(bucket: string): StorageApi {
  return {
    createSignedUrl: (path, expiresIn, opts) =>
      storageAction<{ signedUrl: string }>({ action: "sign", bucket, path, expiresIn, download: opts?.download }),
    createSignedUploadUrl: (path) => storageAction({ action: "signUpload", bucket, path }),
    async uploadToSignedUrl(path, token, body, opts) {
      const r = await putTo(`/api/storage/object?t=${encodeURIComponent(token)}`, body, opts?.contentType);
      return r.error ? r : { data: { path }, error: null };
    },
    async upload(path, body, opts) {
      const q = new URLSearchParams({ bucket, path });
      const r = await putTo(`/api/storage/object?${q}`, body, opts?.contentType);
      return r.error ? r : { data: { path }, error: null };
    },
    async download(path) {
      const s = await storageAction<{ signedUrl: string }>({ action: "sign", bucket, path, expiresIn: 300 });
      if (s.error || !s.data) return { data: null, error: s.error ?? { message: "تعذر تحميل الملف" } };
      try {
        const r = await fetch(s.data.signedUrl, { credentials: "same-origin" });
        if (!r.ok) return { data: null, error: { message: `HTTP ${r.status}` } };
        return { data: await r.blob(), error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
    remove: (paths) => storageAction({ action: "remove", bucket, paths }),
  };
}

/**
 * بديل التحديث اللحظي: فحص خفيف كل 15 ثانية لبصمة الجداول المراقبة (/api/admin/changes)،
 * ولا تُستدعى دوال إعادة التحميل إلا إذا تغيّرت البيانات فعلاً. يتوقف تماماً والصفحة في الخلفية.
 */
class PollChannel implements Channel {
  private cbs: Array<() => void> = [];
  private tables = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private last: string | null = null;
  private onVis = () => {
    if (document.visibilityState === "visible") void this.check();
  };
  on(_event: string, filter: unknown, cb: () => void) {
    const t = (filter as { table?: string } | null)?.table;
    if (t) this.tables.add(t);
    this.cbs.push(cb);
    return this;
  }
  private async check() {
    try {
      const r = await fetch(`/api/admin/changes?t=${[...this.tables].join(",")}`, { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return;
      const { v } = (await r.json()) as { v: string };
      if (this.last !== null && v !== this.last) this.cbs.forEach((cb) => cb());
      this.last = v;
    } catch {
      /* الشبكة غير متاحة: نحاول في الدورة التالية */
    }
  }
  subscribe(cb?: (status: string) => void) {
    if (cb) setTimeout(() => cb("SUBSCRIBED"), 0);
    if (!this.timer) {
      void this.check();
      this.timer = setInterval(() => {
        if (document.visibilityState === "visible") void this.check();
      }, 15_000);
      document.addEventListener("visibilitychange", this.onVis);
    }
    return this;
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    document.removeEventListener("visibilitychange", this.onVis);
  }
}

let client: DbClient | null = null;

export function getBrowserSupabase(): DbClient {
  if (client) return client;
  client = {
    from: (table) => new QueryBuilder(table, execRemote),
    storage: { from: browserStorage },
    auth: {
      async getUser() {
        try {
          const r = await fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
          const j = await r.json();
          return { data: { user: j.user ?? null }, error: null };
        } catch (e) {
          return { data: { user: null }, error: { message: (e as Error).message } };
        }
      },
      async signInWithPassword({ email, password }) {
        try {
          const j = await postJson<{ ok?: boolean; error?: string }>("/api/auth/login", { email, password });
          return j.ok ? { data: {}, error: null } : { data: null, error: { message: j.error ?? "فشل تسجيل الدخول" } };
        } catch (e) {
          return { data: null, error: { message: (e as Error).message } };
        }
      },
      async signOut() {
        await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
        return { error: null };
      },
    },
    async rpc(fn) {
      if (fn !== "is_admin") return { data: null, error: { message: `function ${fn} does not exist` } };
      const r = await fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" }).then((x) => x.json());
      return { data: Boolean(r.is_admin), error: null };
    },
    channel: () => new PollChannel(),
    async removeChannel(ch) {
      (ch as PollChannel).stop?.();
      return "ok";
    },
  };
  return client;
}

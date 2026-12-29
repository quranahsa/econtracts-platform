import "server-only";
import { cookies } from "next/headers";
import { query } from "@/lib/db/sql";
import { executePlan } from "@/lib/db/sql";
import { QueryBuilder } from "@/lib/db/query";
import type { DbClient, StorageApi } from "@/lib/db/client-types";
import type { Gender } from "@/lib/utils";
import { hasPermission, normalizePermissions, permissionsForScope, type Access, type Permission } from "@/lib/auth/permissions";
import { readSessionToken, SESSION_COOKIE, type SessionUser } from "@/lib/auth/session";
import {
  deleteObjects,
  getObject,
  putObject,
  signedGetUrl,
  signedPutToken,
  verifyObjectToken,
} from "@/lib/storage/server";

/**
 * عميل قاعدة البيانات في الخادم (PostgreSQL على CranL).
 * يحتفظ بنفس واجهة Supabase السابقة حتى لا تتغير بقية الشيفرة.
 */

function serverStorage(bucket: string): StorageApi {
  return {
    async createSignedUrl(path, expiresIn, opts) {
      try {
        return { data: { signedUrl: await signedGetUrl(bucket, path, expiresIn, opts?.download) }, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
    async createSignedUploadUrl(path) {
      try {
        const token = await signedPutToken(bucket, path);
        return {
          data: { path, token, signedUrl: `/api/storage/object?t=${encodeURIComponent(token)}` },
          error: null,
        };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
    async uploadToSignedUrl(path, token, body, opts) {
      const t = await verifyObjectToken(token);
      if (!t || t.op !== "put" || t.b !== bucket || t.p !== path) return { data: null, error: { message: "رابط رفع غير صالح" } };
      return this.upload(path, body, opts);
    },
    async upload(path, body, opts) {
      try {
        const buf = new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
        await putObject(bucket, path, buf, opts?.contentType ?? (body as Blob).type);
        return { data: { path }, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
    async download(path) {
      try {
        const o = await getObject(bucket, path);
        if (!o) return { data: null, error: { message: "Object not found" } };
        return { data: new Blob([o.body as BlobPart], { type: o.contentType }), error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
    async remove(paths) {
      try {
        await deleteObjects(bucket, paths);
        return { data: paths.map((name) => ({ name })), error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  };
}

function makeClient(user: SessionUser | null): DbClient {
  return {
    from: (table: string) => new QueryBuilder(table, executePlan),
    storage: { from: serverStorage },
    auth: {
      getUser: async () => ({ data: { user: user ? { id: user.id, email: user.email } : null }, error: null }),
      signInWithPassword: async () => ({ data: null, error: { message: "not supported on server" } }),
      signOut: async () => ({ error: null }),
    },
    rpc: async (fn: string) => {
      if (fn === "is_admin") return { data: user ? await isAdminId(user.id) : false, error: null };
      return { data: null, error: { message: `function ${fn} does not exist` } };
    },
    channel: () => {
      throw new Error("realtime is not available on the server");
    },
    removeChannel: async () => "ok",
  };
}

export interface AdminAccess extends Access {
  id: string;
  full_name: string | null;
}

/** صلاحيات الحساب كما هي الآن في قاعدة البيانات (أي تغيير يسري فوراً)، أو null إن حُذف أو أُوقف */
export async function getAccess(id: string): Promise<AdminAccess | null> {
  try {
    const r = await query<{ is_super: boolean; permissions: string[]; full_name: string | null; gender_scope: Gender | null }>(
      `select is_super, permissions, full_name, gender_scope from admins where user_id = $1 and is_active`,
      [id],
    );
    if (!r[0]) return null;
    const scope = r[0].is_super ? null : r[0].gender_scope;
    return {
      id,
      full_name: r[0].full_name,
      is_super: r[0].is_super,
      permissions: permissionsForScope(normalizePermissions(r[0].permissions), scope),
      gender_scope: scope,
    };
  } catch {
    return null;
  }
}

export async function currentAccess(): Promise<AdminAccess | null> {
  const u = await currentSessionUser();
  return u ? getAccess(u.id) : null;
}

/** هل بيانات هذا الموظف ضمن نطاق المستخدم الحالي (رجال/نساء)؟ من لم يُحدَّد جنسه يراه من نطاقه الجميع فقط */
export async function employeeInScope(employeeId: string): Promise<boolean> {
  const a = await currentAccess();
  if (!a) return false;
  if (!a.gender_scope) return true;
  const r = await query(`select 1 from employees where id = $1 and gender = $2`, [employeeId, a.gender_scope]);
  return r.length > 0;
}

export async function isAdminId(id: string): Promise<boolean> {
  return (await getAccess(id)) !== null;
}

export async function currentSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  return readSessionToken(store.get(SESSION_COOKIE)?.value);
}

/** عميل بصلاحيات المستخدم الحالي (جلسة الكوكيز) — لواجهات المشرف */
export async function getServerSupabase(): Promise<DbClient> {
  return makeClient(await currentSessionUser());
}

let service: DbClient | null = null;

/** عميل بصلاحيات كاملة — يستخدم في الخادم فقط لعمليات الموظفين */
export function getServiceSupabase(): DbClient {
  if (!process.env.DATABASE_URL) throw new Error("قاعدة البيانات غير مضبوطة (DATABASE_URL)");
  if (!service) service = makeClient(null);
  return service;
}

/**
 * يتحقق من صلاحية المستخدم الحالي، ويعيد معرّفه أو null.
 *  - requireAdmin("employees.view"): يملك الصلاحية (أو إحدى الصلاحيات إن مُررت قائمة)
 *  - requireAdmin("any"): أي مستخدم فعّال في لوحة التحكم
 *  - requireAdmin(): مدير كامل الصلاحيات فقط — وهو الافتراضي حتى لا تُفتح أي واجهة جديدة بالخطأ
 */
export async function requireAdmin(need?: Permission | readonly Permission[] | "any"): Promise<string | null> {
  const a = await currentAccess();
  if (!a) return null;
  if (a.is_super || need === "any") return a.id;
  return need && hasPermission(a, need) ? a.id : null;
}

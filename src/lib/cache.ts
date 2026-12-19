import "server-only";

/**
 * ذاكرة مؤقتة بسيطة داخل الخادم للبيانات التي لا تتغير كثيراً (الإعدادات، الوظائف، القوالب، صور الكليشة).
 *  - كل قيمة لها مدة صلاحية (TTL)، وتُمسح فوراً عند تعديل الجدول المرتبط بها (invalidateTable).
 *  - الطلبات المتزامنة على نفس المفتاح تنتظر استعلاماً واحداً فقط (لا تتكرر الاستعلامات تحت الضغط).
 *  - إذا فشل المصدر (قاعدة البيانات مثلاً) تُعاد آخر قيمة معروفة لمدة محدودة بدلاً من تعطّل الصفحة.
 * ملاحظة: الذاكرة لكل نسخة من الخادم؛ مع أكثر من نسخة تضمن مدة الصلاحية القصيرة توافق البيانات.
 */

interface Entry {
  value?: unknown;
  expires: number;
  staleUntil: number;
  pending?: Promise<unknown>;
  size: number;
  tables: string[];
}

const g = globalThis as unknown as { __ecCache?: Map<string, Entry> };
const store: Map<string, Entry> = (g.__ecCache ??= new Map());

/** حد أعلى لحجم الذاكرة المؤقتة (للملفات) حتى لا تستهلك ذاكرة الخادم */
const MAX_BYTES = Number(process.env.CACHE_MAX_MB ?? 64) * 1024 * 1024;
let totalBytes = 0;

function drop(key: string) {
  const e = store.get(key);
  if (!e) return;
  totalBytes -= e.size;
  store.delete(key);
}

export interface CacheOptions {
  /** مدة الصلاحية بالمللي ثانية */
  ttl: number;
  /** الجداول التي يُمسح المفتاح عند تعديلها */
  tables?: string[];
  /** حجم القيمة بالبايت (للملفات) */
  sizeOf?: (v: unknown) => number;
  /** إعادة آخر قيمة عند فشل المصدر لمدة (افتراضياً 5 دقائق) */
  staleOnErrorMs?: number;
}

export async function cached<T>(key: string, opts: CacheOptions, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && "value" in hit && hit.expires > now) {
    // LRU: نقل المفتاح لآخر الترتيب
    store.delete(key);
    store.set(key, hit);
    return hit.value as T;
  }
  if (hit?.pending) return hit.pending as Promise<T>;

  const p = load().then(
    (value) => {
      const size = opts.sizeOf ? opts.sizeOf(value) : 0;
      drop(key);
      if (size <= MAX_BYTES / 4) {
        store.set(key, {
          value,
          expires: Date.now() + opts.ttl,
          staleUntil: Date.now() + opts.ttl + (opts.staleOnErrorMs ?? 5 * 60_000),
          size,
          tables: opts.tables ?? [],
        });
        totalBytes += size;
        // إخراج الأقدم استخداماً عند تجاوز الحد
        for (const k of store.keys()) {
          if (totalBytes <= MAX_BYTES) break;
          drop(k);
        }
      }
      return value;
    },
    (err) => {
      const old = store.get(key);
      if (old) old.pending = undefined;
      if (old && "value" in old && old.staleUntil > Date.now()) return old.value as T;
      throw err;
    },
  );
  if (hit) hit.pending = p;
  else store.set(key, { expires: 0, staleUntil: 0, pending: p, size: 0, tables: opts.tables ?? [] });
  return p;
}

/** مسح كل القيم المرتبطة بجدول بعد تعديله */
export function invalidateTable(table: string) {
  for (const [k, e] of store) if (e.tables.includes(table)) drop(k);
}

export function invalidateKey(prefix: string) {
  for (const k of [...store.keys()]) if (k.startsWith(prefix)) drop(k);
}

export function cacheStats() {
  return { entries: store.size, bytes: totalBytes };
}

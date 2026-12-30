/**
 * طلبات المتصفح إلى واجهات المنصة.
 * أثناء إعادة تشغيل الخادم (بعد نشر تحديث مثلاً) يردّ الـ proxy بـ 502/503/504 بصفحة ليست JSON،
 * أو ينقطع الاتصال. هذه حالة مؤقتة: نعيد المحاولة تلقائياً للطلبات الآمنة للتكرار، ثم نعرض رسالة واضحة.
 */
export const SERVER_BUSY = "الخادم لا يستجيب الآن، وقد يكون قيد إعادة التشغيل. يرجى المحاولة بعد دقيقة";

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];

export interface JsonReply {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
}

/**
 * retry: للطلبات التي لا يضر تكرارها فقط (قراءة، أو كتابة تستبدل نفسها).
 * أخطاء المنصة نفسها (JSON) تُعاد فوراً ولا تُعاد محاولتها.
 */
export async function fetchJson(url: string, init: RequestInit, opts?: { retry?: boolean }): Promise<JsonReply> {
  for (let i = 0; ; i++) {
    let status = 0;
    try {
      const res = await fetch(url, init);
      status = res.status;
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const gatewayError = !data && status >= 502 && status <= 504;
      if (!gatewayError) return { ok: res.ok, status, data: data ?? {} };
    } catch {
      /* انقطاع الاتصال */
    }
    if (!opts?.retry || i >= RETRY_DELAYS_MS.length) return { ok: false, status, data: { error: SERVER_BUSY } };
    await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[i]));
  }
}

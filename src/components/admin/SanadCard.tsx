"use client";
import { useState } from "react";
import { CheckCircle2, Link2, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "./toast";
import { normalizeOrigin } from "@/lib/origin";
import type { AppSettings } from "@/lib/types";
import {
  SANAD_ROLES,
  SANAD_SEND_URL,
  sanadBody,
  sanadValueOptions,
  templateKey,
  templateProblems,
  templateShape,
  type SanadPhone,
  type SanadRole,
  type SanadTemplate,
} from "@/lib/sanad";

const ROLES = Object.keys(SANAD_ROLES) as SanadRole[];
type Choice = { key: string; values: string[] };

/** أسماء القوالب المحفوظة حالياً، لإعادة اختيارها عند فتح البطاقة مرة أخرى */
function savedNames(s: AppSettings): Partial<Record<SanadRole, string>> {
  try {
    const text = JSON.parse(s.whatsapp_text_body_template || "{}");
    return {
      contract: JSON.parse(s.whatsapp_body_template || "{}").template_name,
      invite: text.__invite?.template_name,
      notice: text.template_name,
    };
  } catch {
    return {};
  }
}

/** ربط سند: يجلب الأرقام والقوالب المعتمدة من الحساب ثم يبني إعدادات الإرسال تلقائياً */
export default function SanadCard({
  settings,
  onSave,
}: {
  settings: AppSettings;
  onSave: (values: Partial<AppSettings>) => Promise<boolean>;
}) {
  const connected = settings.whatsapp_enabled && /sanadwa\.com/i.test(settings.whatsapp_endpoint ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
  const [data, setData] = useState<{ phones: SanadPhone[]; templates: SanadTemplate[] } | null>(null);
  const [phoneId, setPhoneId] = useState("");
  const [choices, setChoices] = useState<Partial<Record<SanadRole, Choice>>>({});

  const base = normalizeOrigin(settings.public_base_url) ?? (typeof window === "undefined" ? "" : window.location.origin);

  const available = (phones: SanadPhone[], templates: SanadTemplate[], id: string) => {
    const waba = phones.find((p) => p.id === id)?.waba_id;
    return templates.filter((t) => !waba || !t.waba_id || t.waba_id === waba);
  };

  const pick = (role: SanadRole, t: SanadTemplate | undefined): Choice => {
    const allowed = SANAD_ROLES[role].defaults;
    return { key: t ? templateKey(t) : "", values: t ? templateShape(t.components).vars.map((_, i) => allowed[i] ?? "") : [] };
  };

  const selectPhone = (d: { phones: SanadPhone[]; templates: SanadTemplate[] }, id: string) => {
    const list = available(d.phones, d.templates, id);
    const saved = savedNames(settings);
    setPhoneId(id);
    setChoices(
      Object.fromEntries(
        ROLES.map((r) => [r, pick(r, list.find((t) => t.name === saved[r]) ?? list.find((t) => t.name === SANAD_ROLES[r].suggested))]),
      ),
    );
  };

  const load = async () => {
    setBusy("load");
    try {
      const r = await fetch("/api/admin/sanad", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() || undefined }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setData(j);
      if (!j.phones.length) throw new Error("لا يوجد رقم واتساب مفعّل في حساب سند");
      selectPhone(j, j.phones[0].id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const list = data ? available(data.phones, data.templates, phoneId) : [];
  const chosen = ROLES.map((role) => {
    const c = choices[role];
    const t = list.find((x) => templateKey(x) === c?.key);
    return { role, c, t, problems: t && c ? templateProblems(role, t, c.values, base) : ["اختر قالباً."] };
  });
  const ready = !!phoneId && chosen.every((x) => !x.problems.length);

  const save = async () => {
    const body = (role: SanadRole) => {
      const x = chosen.find((y) => y.role === role)!;
      return sanadBody(phoneId, x.t!, x.c!.values, base);
    };
    setBusy("save");
    const ok = await onSave({
      whatsapp_enabled: true,
      public_base_url: base,
      whatsapp_endpoint: SANAD_SEND_URL,
      whatsapp_text_endpoint: SANAD_SEND_URL,
      whatsapp_body_format: "json",
      whatsapp_auth_header: "Authorization",
      whatsapp_token_prefix: "Bearer ",
      ...(token.trim() ? { whatsapp_token: token.trim() } : {}),
      whatsapp_body_template: JSON.stringify(body("contract"), null, 2),
      whatsapp_text_body_template: JSON.stringify({ ...body("notice"), __invite: body("invite") }, null, 2),
    });
    setBusy(null);
    if (ok) setToken("");
  };

  return (
    <div className="space-y-4 rounded-xl border border-gray-200 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold text-gray-900">ربط سند (SanadWA)</p>
        {connected && (
          <span className="flex items-center gap-1 text-xs font-semibold text-green-700">
            <CheckCircle2 className="size-4" /> مفعّل
          </span>
        )}
      </div>
      <div>
        <label className="label" htmlFor="sanad-key">
          مفتاح API
        </label>
        <div className="flex gap-2">
          <input
            id="sanad-key"
            className="input"
            dir="ltr"
            type="password"
            autoComplete="off"
            placeholder={connected ? "المفتاح محفوظ" : "pk_live_..."}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <button type="button" className="btn-outline shrink-0" onClick={load} disabled={busy !== null || (!token.trim() && !connected)}>
            {busy === "load" ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />} جلب القوالب
          </button>
        </div>
        <p className="mt-1 text-xs text-gray-500">من سند: الإعدادات ← المطورون ← مفاتيح API، بصلاحية send.</p>
      </div>

      {data && data.phones.length > 0 && (
        <>
          <div>
            <label className="label" htmlFor="sanad-phone">
              رقم الإرسال
            </label>
            <select id="sanad-phone" className="input" value={phoneId} onChange={(e) => selectPhone(data, e.target.value)}>
              {data.phones.map((p) => (
                <option key={p.id} value={p.id}>
                  {[p.name, p.display].filter(Boolean).join(" · ") || p.id}
                </option>
              ))}
            </select>
          </div>
          {!list.length && <p className="text-sm text-red-600">لا توجد قوالب معتمدة لهذا الرقم بعد. القوالب التي ما زالت قيد المراجعة لا تظهر هنا.</p>}
          {chosen.map(({ role, c, t, problems }) => {
            const shape = t ? templateShape(t.components) : null;
            return (
              <div key={role} className="space-y-2 border-t border-gray-100 pt-3">
                <label className="label" htmlFor={`sanad-${role}`}>
                  {SANAD_ROLES[role].title}
                </label>
                <select
                  id={`sanad-${role}`}
                  className="input"
                  value={c?.key ?? ""}
                  onChange={(e) => {
                    const next = pick(role, list.find((x) => templateKey(x) === e.target.value));
                    setChoices((x) => ({ ...x, [role]: next }));
                  }}
                >
                  <option value="">اختر قالباً معتمداً</option>
                  {list.map((x) => (
                    <option key={templateKey(x)} value={templateKey(x)}>
                      {x.name} ({x.language})
                    </option>
                  ))}
                </select>
                <p className="text-xs text-gray-500">{SANAD_ROLES[role].hint}</p>
                {shape?.body && <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm text-gray-700">{shape.body}</p>}
                {shape?.vars.map((v, i) => (
                  <label key={v} className="flex items-center gap-2 text-sm">
                    <span className="w-24 shrink-0 text-gray-600" dir="ltr">{`{{${v}}}`}</span>
                    <select
                      className="input"
                      value={c?.values[i] ?? ""}
                      onChange={(e) => {
                        const values = [...(c?.values ?? [])];
                        values[i] = e.target.value;
                        setChoices((x) => ({ ...x, [role]: { key: c?.key ?? "", values } }));
                      }}
                    >
                      <option value="">اختر القيمة</option>
                      {sanadValueOptions(role).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                {t &&
                  problems.map((p) => (
                    <p key={p} className="flex items-start gap-1.5 text-sm text-amber-700">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" /> <bdi>{p}</bdi>
                    </p>
                  ))}
              </div>
            );
          })}
          <button type="button" className="btn-primary" onClick={save} disabled={!ready || busy !== null}>
            {busy === "save" ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} حفظ وتفعيل الإرسال
          </button>
        </>
      )}
    </div>
  );
}

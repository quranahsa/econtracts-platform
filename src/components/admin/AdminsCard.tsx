"use client";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, Trash2, UserPlus, Users } from "lucide-react";
import { toast } from "./toast";
import { confirmDialog } from "./confirm";
import { useAdmin } from "./AdminShell";

interface AdminRow {
  id: string;
  email: string;
}

async function api(method: string, body?: unknown, qs = "") {
  const r = await fetch("/api/admin/admins" + qs, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

/** بطاقة إدارة المشرفين (صفحة الإعدادات) */
export default function AdminsCard() {
  const { email: myEmail } = useAdmin();
  const [list, setList] = useState<AdminRow[]>([]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList((await api("GET")).admins);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("POST", { email, password });
      setEmail("");
      setPassword("");
      toast("تمت إضافة المشرف", "success");
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const changePw = async (a: AdminRow) => {
    const pw = window.prompt(`كلمة المرور الجديدة لـ ${a.email} (8 أحرف على الأقل)`);
    if (!pw) return;
    try {
      await api("PATCH", { id: a.id, password: pw });
      toast("تم تغيير كلمة المرور", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const remove = async (a: AdminRow) => {
    const ok = await confirmDialog({ title: "حذف المشرف", message: `سيفقد ${a.email} صلاحية الدخول للوحة التحكم.`, danger: true });
    if (!ok) return;
    try {
      await api("DELETE", undefined, `?id=${encodeURIComponent(a.id)}`);
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <section className="card mb-4 space-y-4 p-5">
      <h2 className="flex items-center gap-2 font-bold">
        <Users className="size-5 text-brand-600" /> المشرفون
      </h2>
      <ul className="divide-y rounded-lg border">
        {list.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-2 p-3 text-sm">
            <span dir="ltr">{a.email}</span>
            <span className="flex gap-1">
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => void changePw(a)}>
                <KeyRound className="size-4" /> كلمة المرور
              </button>
              {a.email !== myEmail && (
                <button type="button" className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => void remove(a)}>
                  <Trash2 className="size-4" />
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <input className="input" type="email" dir="ltr" aria-label="البريد الإلكتروني للمشرف الجديد" placeholder="البريد الإلكتروني" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="input" type="password" dir="ltr" autoComplete="new-password" aria-label="كلمة مرور المشرف الجديد" placeholder="كلمة المرور" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="btn-primary" disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />} إضافة
        </button>
      </form>
    </section>
  );
}

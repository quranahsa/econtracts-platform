"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import Modal from "./Modal";
import { toast } from "./toast";

/** يغيّر المستخدم كلمة مروره بنفسه */
export default function MyPasswordModal({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current, password }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      toast("تم تغيير كلمة المرور");
      onClose();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="تغيير كلمة المرور" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label className="label" htmlFor="pw-current">كلمة المرور الحالية</label>
          <input id="pw-current" className="input" type="password" dir="ltr" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pw-new">كلمة المرور الجديدة (8 أحرف على الأقل)</label>
          <input id="pw-new" className="input" type="password" dir="ltr" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button className="btn-primary w-full" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />} حفظ
        </button>
      </form>
    </Modal>
  );
}

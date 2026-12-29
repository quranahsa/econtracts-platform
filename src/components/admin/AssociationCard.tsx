"use client";
import { useEffect, useState } from "react";
import { Loader2, PenLine, Save } from "lucide-react";
import StampInput from "@/components/admin/StampInput";
import SignatureInput from "@/components/SignatureInput";
import { toast } from "@/components/admin/toast";
import { loadSignatory, saveSignatory } from "@/lib/admin-actions";

/** بيانات موقّع الجمعية الافتراضي (الطرف الأول) */
export default function AssociationCard({ children }: { children?: React.ReactNode }) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const [stamp, setStamp] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadSignatory()
      .then((s) => {
        setName(s.name);
        setTitle(s.title);
        setSignature(s.signature_data_url);
        setStamp(s.stamp_data_url);
      })
      .catch((e) => toast((e as Error).message, "error"))
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await saveSignatory({ name, title, signature_data_url: signature });
      toast(signature ? "تم حفظ بيانات موقّع الجمعية" : "تم حفظ الاسم والوظيفة، والتوقيع يُضاف عند الاعتماد");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card mb-4 space-y-4 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-bold text-gray-900">
          <PenLine className="size-5 text-brand-600" /> توقيع الجمعية (الطرف الأول)
        </h2>
        <p className="mt-1 text-xs text-gray-500">يظهر الاسم والوظيفة في خاتمة العقود، وتُعبّأ هذه البيانات تلقائياً عند اعتماد العقد، ويمكن تغييرها لكل عقد من نافذة الاعتماد.</p>
      </div>
      {children}
      {loading ? (
        <Loader2 className="mx-auto size-6 animate-spin text-gray-400" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="signatory-name">اسم الموقّع</label>
              <input id="signatory-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="signatory-title">المسمى الوظيفي</label>
              <input id="signatory-title" className="input" placeholder="مثال: المدير التنفيذي" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
          </div>
          <SignatureInput value={signature} onChange={setSignature} savedText="التوقيع جاهز" />
          <button className="btn-primary" onClick={save} disabled={saving || !name.trim() || !title.trim()}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} حفظ بيانات الموقّع
          </button>
          <StampInput value={stamp} onChange={setStamp} />
        </>
      )}
    </section>
  );
}

"use client";
import { useEffect, useState } from "react";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import SignatureInput from "@/components/SignatureInput";
import Modal from "@/components/admin/Modal";
import { useAdmin } from "@/components/admin/AdminShell";
import { toast } from "@/components/admin/toast";
import { loadSignatory, signContract } from "@/lib/admin-actions";

interface Props {
  contracts: Array<{ id: string; full_name: string; role_name: string }>;
  /** عقد معتمد سابقاً يُضاف إليه توقيع الجمعية (من الأرشيف) */
  alreadyApproved?: boolean;
  onClose: () => void;
  onDone: () => void;
}

/** اعتماد عقد أو أكثر بتوقيع الجمعية: بيانات الموقّع تُعبّأ من الإعدادات ويمكن تغييرها لهذا العقد */
export default function AssociationSignModal({ contracts, alreadyApproved, onClose, onDone }: Props) {
  const { settings } = useAdmin();
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const [stamp, setStamp] = useState<string | null>(null);
  const [useStamp, setUseStamp] = useState(true);
  const [send, setSend] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const many = contracts.length > 1;
  const gateway = Boolean(settings.whatsapp_enabled && settings.whatsapp_endpoint);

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

  const submit = async () => {
    if (!signature) return;
    const association = { name: name.trim(), title: title.trim(), signature_data_url: signature, stamp_data_url: useStamp ? stamp : null };
    const errors: string[] = [];
    let ok = 0;
    for (const [i, c] of contracts.entries()) {
      const prefix = many ? `${i + 1} من ${contracts.length}: ` : "";
      setBusy(prefix + "جارٍ التجهيز…");
      try {
        await signContract(settings, c.id, association, { send, bulk: many, onStep: (s) => setBusy(prefix + s) });
        ok++;
      } catch (e) {
        errors.push(many ? `${c.full_name}: ${(e as Error).message}` : (e as Error).message);
      }
    }
    setBusy(null);
    if (!errors.length) {
      toast(many ? `تم اعتماد ${ok} عقد وتوقيعها` : "تم توقيع العقد من الجمعية", "success");
      onDone();
    } else setFailed(errors);
  };

  const close = () => {
    if (busy) return;
    if (failed.length) onDone();
    else onClose();
  };

  return (
    <Modal title={alreadyApproved ? "إضافة توقيع الجمعية" : many ? `اعتماد ${contracts.length} عقد` : "اعتماد العقد"} onClose={close}>
      {loading ? (
        <div className="flex justify-center p-10">
          <Loader2 className="size-6 animate-spin text-gray-400" />
        </div>
      ) : failed.length ? (
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <ul className="space-y-1">
              {failed.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
          <button className="btn-primary w-full" onClick={onDone}>
            إغلاق وتحديث القائمة
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-6 text-gray-600">
            {many ? (
              <>يظهر هذا التوقيع على {contracts.length} عقد، ثم تُعتمد العقود.</>
            ) : (
              <>
                يظهر هذا التوقيع على عقد <b>{contracts[0].full_name}</b> ({contracts[0].role_name}).
              </>
            )}{" "}
            تغيير البيانات هنا يخص {many ? "هذه العقود" : "هذا العقد"} فقط.
          </p>
          <div>
            <label className="label" htmlFor="assoc-name">اسم الموقّع</label>
            <input id="assoc-name" className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={Boolean(busy)} />
          </div>
          <div>
            <label className="label" htmlFor="assoc-title">المسمى الوظيفي</label>
            <input id="assoc-title" className="input" placeholder="مثال: المدير التنفيذي" value={title} onChange={(e) => setTitle(e.target.value)} disabled={Boolean(busy)} />
          </div>
          <div>
            <p className="label">التوقيع</p>
            <SignatureInput value={signature} onChange={setSignature} disabled={Boolean(busy)} savedText="التوقيع جاهز" />
          </div>
          {stamp && (
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input id="use-stamp" type="checkbox" className="size-4 accent-brand-600" checked={useStamp} onChange={(e) => setUseStamp(e.target.checked)} disabled={Boolean(busy)} />
              إضافة ختم الجمعية بجانب التوقيع
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={stamp} alt="ختم الجمعية" className="h-12 max-w-20 object-contain" />
            </label>
          )}
          <label className="flex items-start gap-2 text-sm text-gray-700">
            <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={send} onChange={(e) => setSend(e.target.checked)} disabled={Boolean(busy)} />
            <span>
              إرسال نسخة العقد عبر واتساب
              {many && send && !gateway && (
                <span className="block text-xs text-amber-700">الإرسال التلقائي غير مفعّل: تُعتمد العقود الآن، وتُرسل نسخها يدوياً من لوحة المتابعة.</span>
              )}
            </span>
          </label>
          <button className="btn-primary w-full py-3" onClick={submit} disabled={Boolean(busy) || !name.trim() || !title.trim() || !signature}>
            {busy ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />}
            {busy ?? (alreadyApproved ? "توقيع العقد" : "اعتماد وتوقيع")}
          </button>
        </div>
      )}
    </Modal>
  );
}

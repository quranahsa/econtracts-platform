"use client";
import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { saveSignatory } from "@/lib/admin-actions";
import type { Representative } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAdmin } from "./AdminShell";
import { toast } from "./toast";

/** اسم ممثل الجمعية ووظيفته من صفحة العقد نفسها (هي بيانات بطاقة «توقيع الجمعية» في الإعدادات) */
export default function RepresentativeFields({
  initial,
  hasSignature,
  onSaved,
}: {
  initial: Representative;
  hasSignature: boolean;
  onSaved: (r: Representative) => void;
}) {
  const { can } = useAdmin();
  const [name, setName] = useState(initial.name);
  const [title, setTitle] = useState(initial.title);
  const [saving, setSaving] = useState(false);
  const missing = !initial.name || !initial.title;
  const changed = name.trim() !== initial.name || title.trim() !== initial.title;
  const editable = can("settings.manage");

  const save = async () => {
    setSaving(true);
    try {
      const next = { name: name.trim(), title: title.trim() };
      await saveSignatory({ ...next, signature_data_url: null });
      onSaved(next);
      toast(
        hasSignature && next.name !== initial.name
          ? "تم الحفظ. التوقيع المحفوظ بقي كما هو، فإن تغيّر الممثل فغيّر توقيعه من الإعدادات"
          : "تم حفظ اسم الممثل ووظيفته، وظهرا في خاتمة العقد",
        "success",
      );
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div id="representative" className={cn("space-y-3 rounded-xl border p-3", missing ? "border-amber-300 bg-amber-50" : "border-gray-200")}>
      <div>
        <p className="text-sm font-bold text-gray-900">ممثل الجمعية (الطرف الأول)</p>
        <p className="text-xs text-gray-500">
          {missing ? "اكتب اسمه ووظيفته ليظهرا في خاتمة العقد. " : ""}
          {editable ? "يُطبّق على كل العقود، ولا يلزم إضافة توقيعه الآن." : "يعدّله من لديه صلاحية الإعدادات."}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-gray-500">
          الاسم
          <input id="rep-name" className="input mt-1" value={name} disabled={!editable} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="text-xs text-gray-500">
          الوظيفة
          <input id="rep-title" className="input mt-1" placeholder="مثال: المدير التنفيذي" value={title} disabled={!editable} onChange={(e) => setTitle(e.target.value)} />
        </label>
      </div>
      {editable && (changed || missing) && (
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={save} disabled={saving || !name.trim() || !title.trim()}>
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />} حفظ بيانات الممثل
        </button>
      )}
    </div>
  );
}

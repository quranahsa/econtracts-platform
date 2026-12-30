"use client";
import { cleanFieldValue, variableLabel } from "@/lib/custom-variables";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  BadgeCheck,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Download,
  FileText,
  ImageIcon,
  Loader2,
  Pencil,
  RotateCcw,
  Send,
  ShieldCheck,
} from "lucide-react";
import SignatureInput from "@/components/SignatureInput";
import SignedEditRequest from "./SignedEditRequest";
import EditByLink from "./EditByLink";
import ContactNumbers from "@/components/ContactNumbers";
import { WhatsAppIcon } from "@/components/WhatsAppIcon";
import ContractPreview from "@/components/ContractPreview";
import { fetchJson } from "@/lib/fetch-json";
import { getBrowserSupabase } from "@/lib/supabase/client";
import {
  downloadBlob,
  pagesToImage,
  pagesToPdf,
  releasePages,
  renderContractPages,
  type EmployeeInfo,
} from "@/lib/contract-engine";
import type { ContractField, PublicConfig, PublicTemplate } from "@/lib/types";
import {
  buildContractVars,
  GENDER_LABEL,
  type Gender,
  cn,
  displayPhone,
  formatGregorian,
  isIqama,
  isNonSaudiRole,
  missingFields,
  normalizeEmail,
  normalizeName,
  normalizeNationalAddress,
  normalizeNationalId,
  normalizePhone,
  validateEmail,
  validateFullName,
  validateNationalAddress,
  validateNationalId,
  validatePhone,
} from "@/lib/utils";

type Step = "form" | "contract" | "done";

interface LookupResult {
  found: boolean;
  by_token?: boolean;
  /** العقد المعروض، وكل عقود الشخص إن كانت له أكثر من وظيفة */
  record?: string;
  records?: Array<{ id: string; role_name: string | null; signed: boolean; approval_pending: boolean }>;
  employee?: {
    full_name: string;
    national_id?: string;
    role_id: string | null;
    role_name?: string | null;
    phone?: string;
    email?: string;
    national_address?: string | null;
    gender?: Gender | null;
    name_complete?: boolean;
    phone_masked: string;
    phone2_masked?: string | null;
    id_confirmed?: boolean;
  };
  already_signed?: boolean;
  approval_pending?: boolean;
  signed_at?: string | null;
  signed_role?: string | null;
  last_signed_year?: number | null;
}

interface DoneState {
  fileName: string;
  pdf: Blob;
  image: Blob;
  whatsapp: { status: string; manual_url?: string };
  pendingApproval?: boolean;
  unregistered?: boolean;
}

const FIELD_EXAMPLES: Record<string, string> = { الجنسية: "مثال: سعودي", تاريخ_الميلاد: "مثال: 1410/05/12 هـ" };

async function api<T>(url: string, body?: unknown, retry = false): Promise<T> {
  const init: RequestInit = {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  };
  const { ok, status, data } = await fetchJson(url, init, { retry });
  if (!ok) throw Object.assign(new Error((data.error as string) ?? `حدث خطأ غير متوقع (${status})`), { data, status });
  return data as T;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, b64] = dataUrl.split(",");
  const mime = head.match(/:(.*?);/)?.[1] ?? "image/png";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export default function SignFlow() {
  const params = useSearchParams();
  const token = params.get("t") ?? undefined;
  const editToken = params.get("e");

  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("form");

  // بيانات النموذج
  const [nationalId, setNationalId] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [nationalAddress, setNationalAddress] = useState("");
  const [roleId, setRoleId] = useState("");
  const [gender, setGender] = useState<Gender | "">("");
  // خانات يذكرها نص العقد ولا يحفظها ملف الموظف (مثل الجنسية)
  const [fields, setFields] = useState<ContractField[]>([]);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [lookup, setLookup] = useState<LookupResult | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loadingTemplate, setLoadingTemplate] = useState(false);
  const lastLookup = useRef<string>("");
  const [editing, setEditing] = useState(false);
  const [copyPhone, setCopyPhone] = useState("");
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copyLinks, setCopyLinks] = useState<{
    pdf_url: string;
    image_url: string | null;
    employee?: { full_name: string; phone: string; email: string };
    pending_request?: boolean;
  } | null>(null);
  const [showEditRequest, setShowEditRequest] = useState(false);

  // العقد
  const [template, setTemplate] = useState<PublicTemplate | null>(null);
  const [roleName, setRoleName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [sigDataUrl, setSigDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [done, setDone] = useState<DoneState | null>(null);
  const [signDate] = useState(() => new Date());

  const cc = config?.default_country_code ?? "966";
  const registered = Boolean(lookup?.found);
  const record = lookup?.record;
  const records = lookup?.records ?? [];
  const alreadySigned = Boolean(lookup?.already_signed);
  const roleLocked = registered && Boolean(lookup?.employee?.role_id);
  // بيانات الموظف المسجل تُعرض للتأكيد، ولا تُفتح للتعديل إلا عند الضغط على "تعديل"
  // كل خانة تُقفل فقط إذا كانت قيمتها المسجلة مكتملة وصحيحة؛ الخانات الناقصة تبقى مفتوحة للإكمال
  const le = lookup?.employee;
  const lockBase = registered && !editing && !alreadySigned;
  const nameLocked = lockBase && Boolean(le?.full_name) && !validateFullName(le?.full_name ?? "");
  const phoneLocked = lockBase && Boolean(le?.phone) && !validatePhone(normalizePhone(le?.phone ?? "", config?.default_country_code ?? "966"));
  const emailLocked = lockBase && Boolean(le?.email) && !validateEmail(normalizeEmail(le?.email ?? ""));
  const addressLocked =
    lockBase && Boolean(le?.national_address) && !validateNationalAddress(normalizeNationalAddress(le?.national_address ?? ""));
  const approvalPending = alreadySigned && Boolean(lookup?.approval_pending);
  // رقم الإقامة (لا يبدأ بـ 1) يقتصر على وظيفة "متطوع غير سعودي"، والهوية الوطنية تُستبعد منها
  const idComplete = nationalId.length >= 10;
  const iqama = idComplete && isIqama(nationalId);
  const availableRoles = useMemo(() => {
    // العقد الرجالي للرجال والنسائي للنساء، والمشترك للجميع
    const roles = (config?.roles ?? []).filter((r) => !r.gender || !gender || r.gender === gender);
    if (!idComplete) return roles;
    return roles.filter((r) => (iqama ? isNonSaudiRole(r.name) : !isNonSaudiRole(r.name)));
  }, [config, idComplete, iqama, gender]);
  useEffect(() => {
    if (roleLocked || !roleId || !config) return;
    if (!availableRoles.some((r) => r.id === roleId)) setRoleId("");
  }, [availableRoles, roleId, roleLocked, config]);
  const missingInfo = registered && le
    ? missingFields({
        full_name: le.full_name,
        phone: le.phone ? normalizePhone(le.phone, config?.default_country_code ?? "966") : "",
        email: le.email ? normalizeEmail(le.email) : "",
        national_address: le.national_address ? normalizeNationalAddress(le.national_address) : "",
        role_id: le.role_id,
      })
    : [];

  const applyLookup = (r: LookupResult) => {
    setLookup(r);
    setEditing(false);
    setCopyLinks(null);
    setCopyError(null);
    if (!r.found || !r.employee) return;
    setFullName(r.employee.full_name);
    setPhone(r.employee.phone ?? "");
    setEmail(r.employee.email ?? "");
    setNationalAddress(r.employee.national_address ?? "");
    setGender(r.employee.gender ?? "");
    if (r.employee.role_id) setRoleId(r.employee.role_id);
    setErrors({});
  };

  useEffect(() => {
    api<PublicConfig>("/api/sign/config", undefined, true)
      .then(setConfig)
      .catch((e) => setConfigError(e.message));
  }, []);

  // الدخول عبر الرابط الشخصي
  useEffect(() => {
    if (!token) return;
    api<LookupResult>("/api/sign/lookup", { token }, true)
      .then((r) => {
        if (!r.found || !r.employee) return;
        applyLookup(r);
        if (r.employee.national_id) {
          setNationalId(r.employee.national_id);
          lastLookup.current = r.employee.national_id;
        }
      })
      .catch(() => undefined);
  }, [token]);

  const doLookup = useCallback(
    async (raw: string) => {
      const nid = normalizeNationalId(raw);
      if (!config || nid.length < 10 || nid === lastLookup.current) return;
      lastLookup.current = nid;
      setLookingUp(true);
      try {
        const r = await api<LookupResult>("/api/sign/lookup", { national_id: nid }, true);
        applyLookup(r);
      } catch {
        setLookup(null);
      } finally {
        setLookingUp(false);
      }
    },
    [config],
  );

  /** فتح عقد آخر للشخص نفسه: لكل عقد إقراره وتوقيعه */
  const openRecord = async (id: string) => {
    setFormError(null);
    setLookingUp(true);
    try {
      const r = await api<LookupResult>("/api/sign/lookup", { national_id: nationalId, token, record: id }, true);
      if (!r.found) throw new Error("العقد غير متاح، يرجى تحديث الصفحة");
      setRoleId("");
      applyLookup(r);
      setFields([]);
      setFieldValues({});
      setTemplate(null);
      setAgreed(false);
      setSigDataUrl(null);
      setSubmitError(null);
      setShowEditRequest(false);
      setDone(null);
      setStep("form");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setLookingUp(false);
    }
  };

  const onNationalIdChange = (v: string) => {
    const clean = normalizeNationalId(v).slice(0, 15);
    setNationalId(clean);
    setErrors((e) => ({ ...e, nationalId: "" }));
    if (clean !== lastLookup.current && lookup && !lookup.by_token) {
      // تغيّر رقم الهوية: تفريغ البيانات المجلوبة للموظف السابق
      if (lookup.found) {
        setFullName("");
        setPhone("");
        setEmail("");
        setNationalAddress("");
        setRoleId("");
        setGender("");
        setFields([]);
        setFieldValues({});
      }
      setLookup(null);
      setEditing(false);
      setCopyLinks(null);
      lastLookup.current = "";
    }
    if (clean.length === 10) void doLookup(clean);
  };

  const validate = (): boolean => {
    if (!config) return false;
    const e: Record<string, string> = {};
    const idErr = validateNationalId(nationalId, config.strict_id_validation, Boolean(lookup?.employee?.id_confirmed));
    if (idErr) e.nationalId = idErr;
    const nErr = validateFullName(fullName);
    if (nErr) e.fullName = nErr;
    const pErr = validatePhone(normalizePhone(phone, cc));
    if (pErr) e.phone = pErr;
    const mErr = validateEmail(normalizeEmail(email));
    if (mErr) e.email = mErr;
    const aErr = validateNationalAddress(normalizeNationalAddress(nationalAddress));
    if (aErr) e.nationalAddress = aErr;
    if (!gender) e.gender = "يرجى تحديد الجنس";
    if (!roleId) e.roleId = "يرجى اختيار الوظيفة";
    else if (!roleLocked && !availableRoles.some((r) => r.id === roleId))
      e.roleId = iqama ? 'حاملو رقم الإقامة يمكنهم اختيار وظيفة "متطوع غير سعودي" فقط' : "هذه الوظيفة غير متاحة لرقم الهوية المدخل";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  /** خانات العقد الجديدة تأخذ قيمتها المحفوظة، ولا تمسح ما كتبه الموظف */
  const applyFields = (list: ContractField[]): Record<string, string> => {
    const saved = Object.fromEntries(list.filter((f) => f.value).map((f) => [f.key, f.value]));
    setFields(list);
    setFieldValues((cur) => ({ ...saved, ...cur }));
    return { ...saved, ...fieldValues };
  };

  // تظهر الخانات فور معرفة الوظيفة، وأي خطأ يُعرض عند الضغط على «عرض العقد»
  useEffect(() => {
    if (!roleId || nationalId.length < 10 || lookingUp || alreadySigned) return;
    let cancelled = false;
    api<{ fields: ContractField[] }>("/api/sign/template", { role_id: roleId, national_id: nationalId, token, record })
      .then((r) => !cancelled && applyFields(r.fields))
      .catch(() => !cancelled && setFields([]));
    return () => {
      cancelled = true;
    };
  }, [roleId, nationalId, lookingUp, alreadySigned, token, record]); // eslint-disable-line react-hooks/exhaustive-deps

  const goToContract = async () => {
    setFormError(null);
    if (!validate()) return;
    if (!registered && config && !config.allow_unregistered) {
      setFormError("رقم الهوية غير مسجل في قائمة الموظفين، يرجى التواصل مع الموارد البشرية.");
      return;
    }
    if (alreadySigned) return;
    setLoadingTemplate(true);
    try {
      const r = await api<{ role: { id: string; name: string }; fields: ContractField[]; template: PublicTemplate }>("/api/sign/template", {
        role_id: roleId,
        national_id: nationalId,
        token,
        record,
      });
      const values = applyFields(r.fields);
      const blank = r.fields.filter((f) => !cleanFieldValue(values[f.key]));
      if (blank.length) {
        setErrors(Object.fromEntries(blank.map((f) => ["f:" + f.key, `يرجى كتابة ${variableLabel(f.key)}`])));
        return;
      }
      setTemplate(r.template);
      setRoleName(r.role.name);
      setStep("contract");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setLoadingTemplate(false);
    }
  };

  const employeeInfo: EmployeeInfo = useMemo(
    () => ({
      name: normalizeName(fullName),
      nationalId,
      phone: displayPhone(normalizePhone(phone, cc), cc),
      email: normalizeEmail(email),
      nationalAddress: normalizeNationalAddress(nationalAddress),
      role: roleName,
      date: formatGregorian(signDate),
    }),
    [fullName, nationalId, phone, email, nationalAddress, cc, roleName, signDate],
  );

  const vars = useMemo(
    () => ({
      ...Object.fromEntries(fields.map((f) => [f.key, cleanFieldValue(fieldValues[f.key])])),
      ...buildContractVars({
        name: normalizeName(fullName),
        nationalId,
        phone: normalizePhone(phone, cc),
        email: normalizeEmail(email),
        nationalAddress: normalizeNationalAddress(nationalAddress),
        role: roleName,
        year: config?.contract_year ?? new Date().getFullYear(),
        orgName: config?.org_name ?? "",
        countryCode: cc,
        date: signDate,
      }),
    }),
    [fullName, nationalId, phone, email, nationalAddress, cc, roleName, config, signDate, fields, fieldValues],
  );

  const fetchCopy = async (thenEdit = false) => {
    setCopyError(null);
    if (!lookup?.by_token) {
      const pErr = validatePhone(normalizePhone(copyPhone, cc));
      if (pErr) {
        setCopyError(pErr);
        return;
      }
    }
    setCopyBusy(true);
    try {
      const r = await api<NonNullable<typeof copyLinks>>("/api/sign/copy", {
        national_id: nationalId,
        phone: copyPhone,
        token,
        record,
      }, true);
      setCopyLinks(r);
      setShowEditRequest(thenEdit);
    } catch (e) {
      setCopyError((e as Error).message);
    } finally {
      setCopyBusy(false);
    }
  };

  const submit = async () => {
    if (!template || !agreed) return;
    const sig = sigDataUrl;
    if (!sig) {
      setSubmitError("يرجى التوقيع أو رفع صورة التوقيع أولاً");
      return;
    }
    setSubmitError(null);
    try {
      setSubmitting("جارٍ إنشاء ملف العقد الموقّع…");
      const pages = await renderContractPages({
        template,
        vars,
        employee: employeeInfo,
        signatureDataUrl: sig,
        scale: 2.4,
      });
      const pdf = await pagesToPdf(pages, `عقد ${employeeInfo.name}`);
      const image = await pagesToImage(pages);
      releasePages(pages);

      setSubmitting("جارٍ التحقق من البيانات…");
      const prep = await api<{
        contract_id: string;
        secret: string;
        file_name: string;
        bucket: string;
        uploads: Record<"pdf" | "image" | "signature", { path: string; token: string; direct_url?: string }>;
      }>("/api/sign/prepare", {
        full_name: fullName,
        national_id: nationalId,
        phone,
        email,
        national_address: normalizeNationalAddress(nationalAddress),
        role_id: roleId,
        gender,
        token,
        record,
        template_version: template.version,
        fields: Object.fromEntries(fields.map((f) => [f.key, cleanFieldValue(fieldValues[f.key])])),
      });

      setSubmitting("جارٍ رفع العقد وحفظه في الأرشيف…");
      const storage = getBrowserSupabase().storage.from(prep.bucket);
      const files: Array<["pdf" | "image" | "signature", Blob, string]> = [
        ["pdf", pdf, "application/pdf"],
        ["image", image, "image/jpeg"],
        ["signature", dataUrlToBlob(sig), "image/png"],
      ];
      for (const [key, blob, type] of files) {
        const u = prep.uploads[key];
        // رفع مباشر إلى التخزين (أسرع ولا يضغط الخادم)، وإن فشل يُرفع عبر المنصة
        if (u.direct_url) {
          const ok = await fetch(u.direct_url, { method: "PUT", body: blob, headers: { "Content-Type": type } })
            .then((r) => r.ok)
            .catch(() => false);
          if (ok) continue;
        }
        const { error } = await storage.uploadToSignedUrl(u.path, u.token, blob, { contentType: type, upsert: true });
        if (error) throw new Error("تعذر رفع ملف العقد، تحقق من اتصال الإنترنت وحاول مرة أخرى");
      }

      setSubmitting("جارٍ اعتماد العقد وإرسال نسخة عبر واتساب…");
      const done = await api<{
        ok: boolean;
        file_name: string;
        pending_approval?: boolean;
        unregistered?: boolean;
        whatsapp: { status: string; manual_url?: string };
      }>(
        "/api/sign/complete",
        { contract_id: prep.contract_id, secret: prep.secret },
      );
      setDone({ fileName: prep.file_name, pdf, image, whatsapp: done.whatsapp ?? { status: "manual" },
        pendingApproval: Boolean(done.pending_approval),
        unregistered: Boolean(done.unregistered),
      });
      setStep("done");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setSubmitError((e as Error).message);
    } finally {
      setSubmitting(null);
    }
  };

  // -------------------------------------------------------------------------
  if (configError) {
    return (
      <Shell>
        <div className="card flex items-start gap-3 p-5 text-red-700">
          <AlertCircle className="mt-0.5 size-5 shrink-0" />
          <div>
            <p className="font-semibold">تعذر تحميل المنصة</p>
            <p className="mt-1 text-sm text-red-600/80">{configError}</p>
          </div>
        </div>
      </Shell>
    );
  }
  if (editToken && config) {
    return (
      <Shell orgName={config.org_name} year={config.contract_year} logoUrl={config.logo_url} config={config}>
        <EditByLink token={editToken} config={config} />
      </Shell>
    );
  }
  if (!config) {
    return (
      <Shell>
        <div className="card flex items-center justify-center gap-2 p-10 text-gray-500">
          <Loader2 className="size-5 animate-spin" /> جارٍ التحميل…
        </div>
      </Shell>
    );
  }

  return (
    <Shell orgName={config.org_name} year={config.contract_year} step={step} logoUrl={config.logo_url} config={config}>
      {step === "form" && (
        <section className="card p-5 sm:p-6">
          <h2 className="text-lg font-bold text-gray-900">بيانات الموظف</h2>
          <p className="mt-1 text-sm text-gray-500">أدخل بياناتك للاطلاع على عقدك وتوقيعه إلكترونياً.</p>

          <div className="mt-5 space-y-4">
            <Field label="رقم الهوية الوطنية / الإقامة" required error={errors.nationalId}>
              <div className="relative">
                <input
                  className="input pl-10 tracking-wider"
                  inputMode="numeric"
                  autoComplete="off"
                  dir="ltr"
                  placeholder="1XXXXXXXXX"
                  value={nationalId}
                  disabled={Boolean(lookup?.by_token)}
                  onChange={(e) => onNationalIdChange(e.target.value)}
                  onBlur={() => doLookup(nationalId)}
                />
                <span className="absolute inset-y-0 left-3 flex items-center">
                  {lookingUp ? (
                    <Loader2 className="size-4 animate-spin text-gray-400" />
                  ) : registered ? (
                    <BadgeCheck className="size-5 text-brand-600" />
                  ) : null}
                </span>
              </div>
            </Field>

            {records.length > 1 && (
              <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-4">
                <p className="text-sm font-bold text-gray-900">
                  {records.length === 2 ? "لديك عقدان" : `لديك ${records.length} عقود`}، ويُوقَّع كل عقد على حدة
                </p>
                <ul className="mt-3 space-y-2">
                  {records.map((x) => (
                    <li key={x.id}>
                      <button
                        type="button"
                        aria-pressed={x.id === record}
                        disabled={lookingUp}
                        onClick={() => x.id !== record && void openRecord(x.id)}
                        className={cn(
                          "flex w-full items-center justify-between gap-3 rounded-xl border bg-white px-4 py-3 text-right text-sm transition",
                          x.id === record ? "border-brand-600 ring-1 ring-brand-600" : "border-gray-200 hover:border-brand-400",
                        )}
                      >
                        <span className="font-semibold text-gray-900">عقد {x.role_name ?? "بدون وظيفة"}</span>
                        <span className={cn("shrink-0 text-xs font-semibold", x.signed ? (x.approval_pending ? "text-amber-700" : "text-brand-700") : "text-gray-500")}>
                          {x.signed ? (x.approval_pending ? "موقّع، بانتظار الاعتماد" : "موقّع") : "لم يُوقَّع"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {approvalPending && lookup?.employee && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                <div className="flex items-start gap-3">
                  <Clock className="mt-0.5 size-6 shrink-0 text-amber-600" />
                  <div className="text-sm">
                    <p className="text-base font-bold">عقدك موقّع وبانتظار اعتماد الموارد البشرية</p>
                    <p className="mt-1 leading-6">
                      {lookup.employee.full_name}، تم استلام عقدك الموقّع
                      {lookup.signed_at ? ` بتاريخ ${formatGregorian(new Date(lookup.signed_at))}` : ""}، وستصلك نسخة
                      العقد عبر واتساب فور اعتماده. يمكنك أيضاً الدخول هنا بعد الاعتماد لتحميل نسختك.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {alreadySigned && !approvalPending && lookup?.employee && (
              <div className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-brand-800">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-brand-600" />
                  <div className="text-sm">
                    <p className="text-base font-bold">تم توقيع العقد</p>
                    <p className="mt-1 leading-6">
                      {lookup.employee.full_name}، عقدك لعام {config.contract_year}
                      {lookup.signed_role ? ` (وظيفة ${lookup.signed_role})` : ""} موقّع مسبقاً
                      {lookup.signed_at ? ` بتاريخ ${formatGregorian(new Date(lookup.signed_at))}` : ""}، ولا حاجة
                      لتوقيعه مرة أخرى.
                    </p>
                  </div>
                </div>

                <div className="mt-4 border-t border-brand-200 pt-4">
                  {copyLinks ? (
                    <>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <a href={copyLinks.pdf_url} className="btn-primary py-3">
                          <Download className="size-5" /> تحميل العقد (PDF)
                        </a>
                        {copyLinks.image_url && (
                          <a href={copyLinks.image_url} className="btn-outline py-3">
                            <ImageIcon className="size-5" /> تحميل كصورة
                          </a>
                        )}
                      </div>
                      {copyLinks.pending_request && !showEditRequest && (
                        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                          لديك طلب تعديل بيانات قيد المراجعة لدى الموارد البشرية.
                        </p>
                      )}
                      {showEditRequest && copyLinks.employee ? (
                        <SignedEditRequest
                          initial={copyLinks.employee}
                          verify={{ national_id: nationalId, verify_phone: copyPhone, token, record }}
                          countryCode={cc}
                          onClose={() => setShowEditRequest(false)}
                        />
                      ) : (
                        <button type="button" className="btn-outline mt-3 w-full bg-white py-3" onClick={() => setShowEditRequest(true)}>
                          <Pencil className="size-5" /> طلب تعديل البيانات
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-semibold">تحميل نسخة من عقدك أو طلب تعديل بياناتك</p>
                      {!lookup.by_token && (
                        <>
                          <p className="mt-1 text-xs text-brand-700/80">
                            للتحقق، أدخل رقم الجوال المسجل ({lookup.employee.phone_masked}
                            {lookup.employee.phone2_masked && <> أو {lookup.employee.phone2_masked}</>})
                          </p>
                          <input
                            className="input mt-2 bg-white tracking-wider"
                            inputMode="tel"
                            dir="ltr"
                            placeholder="05XXXXXXXX"
                            value={copyPhone}
                            onChange={(e) => {
                              setCopyPhone(e.target.value);
                              setCopyError(null);
                            }}
                          />
                        </>
                      )}
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        <button type="button" className="btn-primary w-full py-3" onClick={() => fetchCopy(false)} disabled={copyBusy}>
                          {copyBusy ? <Loader2 className="size-5 animate-spin" /> : <Download className="size-5" />}
                          تحميل نسختي من العقد
                        </button>
                        <button type="button" className="btn-outline w-full bg-white py-3" onClick={() => fetchCopy(true)} disabled={copyBusy}>
                          <Pencil className="size-5" /> طلب تعديل البيانات
                        </button>
                      </div>
                      {copyError && <p className="mt-2 text-xs font-medium text-red-600">{copyError}</p>}
                    </>
                  )}
                </div>
              </div>
            )}

            {lookup && !lookup.found && idComplete && config.allow_unregistered && (
              <div className="flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sky-900">
                <AlertCircle className="mt-0.5 size-5 shrink-0 text-sky-600" />
                <div className="text-sm leading-6">
                  <p className="font-semibold">رقم الهوية غير مسجل لدى الموارد البشرية.</p>
                  <p className="mt-1 text-sky-800/90">
                    يمكنك إكمال البيانات وتوقيع العقد، وسيُرفع كطلب تراجعه الإدارة. بعد الاعتماد تصلك نسخة العقد عبر
                    واتساب، ويمكنك الدخول برقم هويتك لتحميلها.
                  </p>
                </div>
              </div>
            )}

            {registered && !alreadySigned && (
              <div className="flex items-start gap-3 rounded-xl border border-gold-300 bg-gold-100/60 p-4 text-gray-800">
                <ShieldCheck className="mt-0.5 size-5 shrink-0 text-brand-600" />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">تم العثور على بياناتك المسجلة لدى الموارد البشرية.</p>
                  {missingInfo.length > 0 && (
                    <p className="mt-2 rounded-lg bg-amber-100/70 px-3 py-2 font-medium leading-6 text-amber-800">
                      ملفك ينقصه: {missingInfo.join("، ")}. يرجى إكمال الخانات المفتوحة أدناه.
                    </p>
                  )}
                  <p className="mt-1 leading-6 text-gray-600">
                    {editing
                      ? "عدّل البيانات غير الصحيحة، وسيتم حفظ التعديل في سجلك عند اعتماد العقد."
                      : "يرجى التأكد من صحة البيانات أدناه. إن وجدت خطأ اضغط «تعديل البيانات»."}
                  </p>
                  {lookup?.last_signed_year && (
                    <p className="mt-1 text-xs text-gray-500">
                      آخر عقد وقّعته كان لعام {lookup.last_signed_year}، والمطلوب الآن توقيع عقد عام {config.contract_year}.
                    </p>
                  )}
                  {!editing && (
                    <button type="button" className="btn-outline mt-3 px-3 py-1.5 text-xs" onClick={() => setEditing(true)}>
                      <Pencil className="size-3.5" /> تعديل البيانات
                    </button>
                  )}
                </div>
              </div>
            )}

            {!alreadySigned && (
              <>
                <Field
                  label="الاسم الثلاثي"
                  required
                  error={errors.fullName}
                  hint={
                    registered && lookup?.employee?.name_complete === false
                      ? "الاسم المسجل غير مكتمل، يرجى إكماله ثلاثياً"
                      : undefined
                  }
                >
                  <input
                    className={cn("input", nameLocked && "bg-gray-50")}
                    autoComplete="name"
                    placeholder="مثال: أحمد محمد عبدالله العلي"
                    value={fullName}
                    readOnly={nameLocked}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      setErrors((x) => ({ ...x, fullName: "" }));
                    }}
                  />
                </Field>

                {/* المسجل جنسه لدى الإدارة لا يُسأل عنه */}
                {!lookup?.employee?.gender && (
                  <Field label="الجنس" required error={errors.gender}>
                    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="الجنس">
                      {(["male", "female"] as const).map((g) => (
                        <label
                          key={g}
                          className={cn(
                            "flex cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold",
                            gender === g ? "border-brand-600 bg-brand-50 text-brand-800" : "border-gray-300 bg-white text-gray-700",
                          )}
                        >
                          <input
                            type="radio"
                            name="gender"
                            className="size-4 accent-brand-600"
                            checked={gender === g}
                            onChange={() => {
                              setGender(g);
                              setErrors((x) => ({ ...x, gender: "" }));
                            }}
                          />
                          {GENDER_LABEL[g]}
                        </label>
                      ))}
                    </div>
                  </Field>
                )}

                <Field
                  label="رقم الجوال"
                  required
                  error={errors.phone}
                  hint="سيتم إرسال نسخة العقد الموقّع إلى هذا الرقم عبر واتساب"
                >
                  <input
                    className={cn("input tracking-wider", phoneLocked && "bg-gray-50")}
                    inputMode="tel"
                    autoComplete="tel"
                    dir="ltr"
                    placeholder="05XXXXXXXX"
                    value={phone}
                    readOnly={phoneLocked}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      setErrors((x) => ({ ...x, phone: "" }));
                    }}
                  />
                </Field>

                <Field label="البريد الإلكتروني" required error={errors.email}>
                  <input
                    className={cn("input", emailLocked && "bg-gray-50")}
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    dir="ltr"
                    placeholder="name@example.com"
                    value={email}
                    readOnly={emailLocked}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setErrors((x) => ({ ...x, email: "" }));
                    }}
                  />
                </Field>

                <Field
                  label="العنوان الوطني المختصر"
                  required
                  error={errors.nationalAddress}
                  hint="4 أحرف إنجليزية ثم 4 أرقام، مثال: RRRD2929 (تجده في تطبيق سُبل أو منصة العنوان الوطني)"
                >
                  <input
                    className={cn("input uppercase tracking-widest", addressLocked && "bg-gray-50")}
                    autoComplete="off"
                    dir="ltr"
                    maxLength={9}
                    placeholder="RRRD2929"
                    value={nationalAddress}
                    readOnly={addressLocked}
                    onChange={(e) => {
                      setNationalAddress(normalizeNationalAddress(e.target.value).slice(0, 8));
                      setErrors((x) => ({ ...x, nationalAddress: "" }));
                    }}
                  />
                </Field>

                <Field
                  label="الوظيفة"
                  required
                  error={errors.roleId}
                  hint={
                    roleLocked && editing
                      ? "لتغيير الوظيفة يرجى التواصل مع الموارد البشرية"
                      : !roleLocked && iqama
                        ? 'رقم الإقامة: المتاح وظيفة "متطوع غير سعودي" فقط'
                        : undefined
                  }
                >
                  <select
                    className="input"
                    value={roleId}
                    disabled={roleLocked}
                    onChange={(e) => {
                      setRoleId(e.target.value);
                      setErrors((x) => ({ ...x, roleId: "" }));
                    }}
                  >
                    <option value="">اختر الوظيفة…</option>
                    {(roleLocked ? config.roles : availableRoles).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </Field>

                {fields.map((f) => (
                  <Field key={f.key} label={variableLabel(f.key)} required error={errors["f:" + f.key]} hint="تُكتب في عقدك كما تدخلها">
                    <input
                      className="input"
                      maxLength={200}
                      aria-label={variableLabel(f.key)}
                      placeholder={FIELD_EXAMPLES[f.key]}
                      value={fieldValues[f.key] ?? ""}
                      onChange={(e) => {
                        setFieldValues((x) => ({ ...x, [f.key]: e.target.value }));
                        setErrors((x) => ({ ...x, ["f:" + f.key]: "" }));
                      }}
                    />
                  </Field>
                ))}
              </>
            )}
          </div>

          {formError && <ErrorBox message={formError} />}

          {!alreadySigned && (
            <button
              type="button"
              className="btn-primary mt-6 w-full py-3.5 text-base"
              onClick={goToContract}
              disabled={loadingTemplate || lookingUp}
            >
              {loadingTemplate ? <Loader2 className="size-5 animate-spin" /> : <FileText className="size-5" />}
              {registered ? "البيانات صحيحة، عرض العقد" : "عرض العقد"}
              <ChevronLeft className="size-5" />
            </button>
          )}
        </section>
      )}

      {step === "contract" && template && (
        <div className="space-y-4">
          <section className="card overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
              <div className="min-w-0">
                <h2 className="truncate font-bold text-gray-900">{template.title}</h2>
                <p className="text-xs text-gray-500">الوظيفة: {roleName}</p>
              </div>
              <button type="button" className="btn-ghost shrink-0 px-2 text-xs" onClick={() => setStep("form")}>
                <RotateCcw className="size-4" /> تعديل البيانات
              </button>
            </div>
            <ContractPreview template={template} vars={vars} employee={employeeInfo} signatureDataUrl={sigDataUrl} />
          </section>

          <section className="card p-4 sm:p-5">
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-gold-300 bg-gold-100/60 p-4">
              <input
                type="checkbox"
                className="mt-1 size-5 shrink-0 accent-brand-600"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              <span className="text-sm font-semibold leading-6 text-gray-800">{config.consent_text}</span>
            </label>

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="font-bold text-gray-900">التوقيع</h3>
                <span className="text-xs text-gray-500">ارسم بإصبعك أو ارفع صورة</span>
              </div>
              <SignatureInput disabled={!agreed || Boolean(submitting)} value={sigDataUrl} onChange={setSigDataUrl} />
              {agreed && !sigDataUrl && (
                <p className="mt-2 text-xs text-gray-500">بعد الانتهاء اضغط «حفظ التوقيع» ليُضاف إلى العقد، ثم أرسل العقد.</p>
              )}
            </div>

            {submitError && <ErrorBox message={submitError} />}

            <button
              type="button"
              className="btn-primary mt-5 w-full py-3.5 text-base"
              disabled={!agreed || !sigDataUrl || Boolean(submitting)}
              onClick={submit}
            >
              {submitting ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />}
              {submitting ? "جارٍ الإرسال…" : "اعتماد وإرسال العقد"}
            </button>
            {submitting && <p className="mt-2 text-center text-xs text-gray-500">{submitting}</p>}
          </section>
        </div>
      )}

      {step === "done" && done && (
        <section className="card p-6 text-center">
          <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-brand-50">
            <CheckCircle2 className="size-10 text-brand-600" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-gray-900">
            {done.pendingApproval ? "تم توقيع العقد ورفعه للاعتماد" : "تم توقيع العقد بنجاح"}
          </h2>
          <p className="mt-1 text-sm text-gray-500">
            شكراً لك {employeeInfo.name.split(" ")[0]}،{" "}
            {done.pendingApproval
              ? done.unregistered
                ? "رقم هويتك غير مسجل لدينا، لذا رُفع عقدك كطلب إلى الموارد البشرية."
                : "رُفع عقدك إلى إدارة الجمعية لاعتماده وتوقيعه."
              : "تم حفظ عقدك في أرشيف الموارد البشرية."}
          </p>
          <p className="mt-3 inline-block rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-600">
            <bdi>{done.fileName}</bdi>
            <bdi dir="ltr">.pdf</bdi>
          </p>

          {records
            .filter((x) => x.id !== record && !x.signed)
            .map((x) => (
              <div key={x.id} className="mt-6 rounded-xl border border-brand-200 bg-brand-50 p-4 text-right">
                <p className="text-sm font-semibold text-brand-900">بقي لك عقد آخر لم توقّعه: عقد {x.role_name ?? ""}</p>
                <button type="button" className="btn-primary mt-3 w-full py-3" disabled={lookingUp} onClick={() => void openRecord(x.id)}>
                  {lookingUp ? <Loader2 className="size-5 animate-spin" /> : <FileText className="size-5" />} الانتقال إلى العقد الآخر
                </button>
              </div>
            ))}

          {done.pendingApproval ? (
            <div className="mt-6 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-right text-sm leading-6 text-amber-900">
              <Clock className="mt-0.5 size-5 shrink-0 text-amber-600" />
              <p>
                بعد الاعتماد ستصلك نسخة العقد موقّعة من الجمعية على واتساب برقم {employeeInfo.phone}، ويمكنك أيضاً العودة
                إلى هذه الصفحة وإدخال رقم هويتك لتحميل العقد.
              </p>
            </div>
          ) : (
          <>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <button type="button" className="btn-primary py-3" onClick={() => downloadBlob(done.pdf, `${done.fileName}.pdf`)}>
              <Download className="size-5" /> تحميل العقد (PDF)
            </button>
            <button type="button" className="btn-outline py-3" onClick={() => downloadBlob(done.image, `${done.fileName}.jpg`)}>
              <ImageIcon className="size-5" /> تحميل كصورة
            </button>
          </div>

          <div
            className={cn(
              "mt-5 rounded-xl p-4 text-sm",
              done.whatsapp.status === "sent" || done.whatsapp.status === "queued"
                ? "bg-[#25D366]/10 text-[#128C7E]"
                : "bg-gray-50 text-gray-600",
            )}
          >
            {done.whatsapp.status === "sent" ? (
              <p className="font-semibold">✓ تم إرسال نسخة من العقد إلى واتساب على الرقم {employeeInfo.phone}</p>
            ) : done.whatsapp.status === "queued" ? (
              <>
                <p className="font-semibold">✓ ستصلك نسخة من العقد على واتساب خلال دقائق على الرقم {employeeInfo.phone}</p>
                {done.whatsapp.manual_url && (
                  <a href={done.whatsapp.manual_url} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs underline">
                    لم تصلك؟ أرسل الرابط لنفسك يدوياً
                  </a>
                )}
              </>
            ) : (
              <>
                <p>يمكنك إرسال رابط نسخة العقد إلى واتساب الخاص بك:</p>
                {done.whatsapp.manual_url && (
                  <a href={done.whatsapp.manual_url} target="_blank" rel="noreferrer" className="btn-whatsapp mt-3 w-full py-3">
                    <WhatsAppIcon /> إرسال نسخة عبر واتساب
                  </a>
                )}
              </>
            )}
          </div>
          </>
          )}
        </section>
      )}
      {step === "done" && formError && <ErrorBox message={formError} />}
    </Shell>
  );
}

// ---------------------------------------------------------------------------
export function Shell({
  children,
  orgName,
  year,
  step,
  logoUrl,
  config,
}: {
  children: React.ReactNode;
  logoUrl?: string | null;
  /** لعرض رقمي التواصل أسفل الصفحة */
  config?: Pick<PublicConfig, "contact_men" | "contact_women">;
  orgName?: string;
  year?: number;
  step?: Step;
}) {
  const steps: Array<[Step, string]> = [
    ["form", "البيانات"],
    ["contract", "العقد والتوقيع"],
    ["done", "تم"],
  ];
  const idx = steps.findIndex(([s]) => s === step);
  return (
    <div className="min-h-dvh pb-10">
      <header className="relative overflow-hidden bg-gradient-to-bl from-brand-700 via-brand-800 to-brand-900 px-4 pb-16 pt-6 text-white">
        <div
          className="pointer-events-none absolute inset-0 opacity-[.07]"
          style={{
            backgroundImage:
              "radial-gradient(circle at 20% 20%, #fff 1px, transparent 1px), radial-gradient(circle at 80% 60%, #fff 1px, transparent 1px)",
            backgroundSize: "22px 22px",
          }}
        />
        <div className="relative mx-auto flex max-w-2xl items-center gap-3">
          {logoUrl ? (
            <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1 shadow-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={logoUrl} alt="شعار الجهة" className="max-h-full max-w-full object-contain" />
            </div>
          ) : (
            <div className="flex size-11 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
              <FileText className="size-6 text-gold-300" />
            </div>
          )}
          <div>
            <h1 className="text-lg font-bold leading-tight">{orgName ?? "منصة العقود"}</h1>
            <p className="text-xs text-white/70">
              إدارة الموارد البشرية — توقيع العقود الإلكترونية {year ? `· ${year}` : ""}
            </p>
          </div>
        </div>
        {step && (
          <ol className="relative mx-auto mt-6 flex max-w-2xl items-center gap-2 text-xs">
            {steps.map(([s, label], i) => (
              <li key={s} className="flex flex-1 items-center gap-2">
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                    i <= idx ? "bg-gold-500 text-white" : "bg-white/15 text-white/70",
                  )}
                >
                  {i + 1}
                </span>
                <span className={cn("truncate", i <= idx ? "text-white" : "text-white/60")}>{label}</span>
                {i < steps.length - 1 && <span className="h-px flex-1 bg-white/20" />}
              </li>
            ))}
          </ol>
        )}
      </header>
      <main className="relative mx-auto -mt-10 max-w-2xl px-3 sm:px-4">
        {children}
        <ContactNumbers men={config?.contact_men} women={config?.contact_women} className="mt-5" />
      </main>
      <footer className="mt-8 text-center text-xs text-gray-400">
        بياناتك محمية ولا تُستخدم إلا لأغراض التعاقد
      </footer>
    </div>
  );
}

function Field({
  label,
  error,
  hint,
  required,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="label">
        {label}
        {required && <span className="mr-0.5 text-red-500">*</span>}
      </label>
      {children}
      {error ? (
        <p className="mt-1.5 text-xs font-medium text-red-600">{error}</p>
      ) : hint ? (
        <p className="mt-1.5 text-xs text-gray-500">{hint}</p>
      ) : null}
    </div>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

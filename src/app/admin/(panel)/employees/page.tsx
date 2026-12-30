"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  Download,
  FileUp,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { WhatsAppIcon } from "@/components/WhatsAppIcon";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import Modal from "@/components/admin/Modal";
import { confirmDialog } from "@/components/admin/confirm";
import { toast } from "@/components/admin/toast";
import { requestCompletion, sendEditLink } from "@/lib/admin-actions";
import { BUCKET_SIGNED, CONTRACT_FILE_COLUMNS, contractFiles, type JobRole } from "@/lib/types";
import { cleanFieldValue, employeeVariables, variableLabel } from "@/lib/custom-variables";
import {
  cn,
  contractTypeLabel,
  displayPhone,
  GENDER_LABEL,
  type Gender,
  isConfirmableId,
  missingFields,
  normalizeEmail,
  normalizeName,
  normalizeNationalAddress,
  normalizeNationalId,
  normalizePhone,
  parseGender,
  slugify,
  validateEmail,
  validateFullName,
  validateNationalId,
  validateNationalAddress,
  validatePhone,
} from "@/lib/utils";

interface Employee {
  id: string;
  full_name: string;
  national_id: string;
  phone: string | null;
  phone2?: string | null;
  /** قبِل المشرف رقم الهوية رغم عدم اجتيازه التحقق */
  id_confirmed?: boolean;
  email: string | null;
  national_address?: string | null;
  role_id: string | null;
  source: string;
  invite_token: string;
  gender?: Gender | null;
  /** قيم متغيرات العقد الخاصة بالموظف */
  extra?: Record<string, string> | null;
  /** متغيرات يحتاجها عقد وظيفته ولم تُدخل قيمتها */
  missing_vars?: string[];
}

interface ParsedRow {
  line: number;
  full_name: string;
  national_id: string;
  phone: string;
  phone2: string;
  /** رقم هوية لا يجتاز التحقق، ويمكن للمشرف قبوله (idConfirmed) */
  idError: string | null;
  confirmable: boolean;
  idConfirmed: boolean;
  email: string;
  national_address: string;
  role: string;
  role_id: string | null;
  gender: Gender | null;
  extra: Record<string, string>;
  /** أخطاء تمنع استيراد الصف (رقم الهوية فقط) */
  errors: string[];
  /** بيانات ناقصة: يُستورد الصف ويُطلب إكمالها لاحقاً */
  warnings: string[];
  newRole: boolean;
}

const ALIASES = {
  name: ["الاسم الكامل", "اسم الموظف", "الاسم", "full name", "full_name", "name"],
  nid: ["رقم الهوية", "الهوية", "رقم الإقامة", "الإقامة", "السجل المدني", "national_id", "national id", "id number", "id"],
  phone: ["رقم الجوال", "الجوال", "رقم الهاتف", "الهاتف", "الموبايل", "phone", "mobile"],
  phone2: ["رقم الجوال الثاني", "الجوال الثاني", "رقم الجوال 2", "الجوال 2", "جوال 2", "جوال ثاني", "جوال ثان", "جوال آخر", "جوال إضافي", "phone2", "phone 2", "mobile 2"],
  email: ["البريد الإلكتروني", "البريد الالكتروني", "البريد", "الإيميل", "الايميل", "ايميل", "email", "e-mail", "mail"],
  role: ["الوظيفة", "المسمى الوظيفي", "المسمى", "role", "job", "position"],
  address: ["العنوان الوطني المختصر", "العنوان المختصر", "العنوان الوطني", "national address", "short address", "address"],
  gender: ["الجنس", "النوع", "gender", "sex"],
};

const normHeader = (s: unknown) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/\s+/g, " ");
const normRole = (s: string) => normHeader(s).replace(/ة$/, "ه");

function detectColumns(header: unknown[]): Record<keyof typeof ALIASES, number> | null {
  const h = header.map(normHeader);
  const find = (aliases: string[], exact = false, skip = -1) => {
    for (const a of aliases.map(normHeader)) {
      const i = h.findIndex((x, k) => k !== skip && x === a);
      if (i >= 0) return i;
    }
    if (exact) return -1;
    for (const a of aliases.map(normHeader)) {
      if (a.length < 3) continue;
      const i = h.findIndex((x, k) => k !== skip && x.includes(a));
      if (i >= 0) return i;
    }
    return -1;
  };
  // عمود الجوال الثاني أولاً حتى لا يُقرأ على أنه الأساسي
  const phone2 = find(ALIASES.phone2);
  const cols = { name: find(ALIASES.name), nid: find(ALIASES.nid), phone: find(ALIASES.phone, false, phone2), phone2, email: find(ALIASES.email), role: find(ALIASES.role), address: find(ALIASES.address), gender: find(ALIASES.gender, true) }; // مطابقة تامة حتى لا يُقرأ عمود «الجنسية»
  return cols.name >= 0 && cols.nid >= 0 ? cols : null;
}

/** قبول رقم الهوية في صف الاستيراد أو التراجع عنه؛ بقية أخطاء الصف تبقى كما هي */
function withIdConfirmed(r: ParsedRow, ok: boolean): ParsedRow {
  const rest = r.errors.filter((x) => x !== r.idError);
  return { ...r, idConfirmed: ok, errors: ok || !r.idError ? rest : [r.idError, ...rest] };
}

export default function EmployeesPage() {
  const { supabase, settings, can, access } = useAdmin();
  const scope = access.gender_scope;
  const cc = settings.default_country_code;
  const contractVars = useMemo(() => employeeVariables(settings.contract_variables), [settings.contract_variables]);
  const [roles, setRoles] = useState<JobRole[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [parsed, setParsed] = useState<ParsedRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [createRoles, setCreateRoles] = useState(true);
  const [hasEmailCol, setHasEmailCol] = useState(false);
  const [hasAddressCol, setHasAddressCol] = useState(false);
  const [hasGenderCol, setHasGenderCol] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  /** جنس الموظف كما يحدده نوع عقد وظيفته (إن كان رجالياً أو نسائياً) */
  const roleGender = (id?: string | null) => roles.find((r) => r.id === id)?.gender ?? null;
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Partial<Employee> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Pagination: 20 موظفاً في كل صفحة من الخادم (البحث وفلتر النقص في الخادم أيضاً)
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState(0);
  const [incompleteCount, setIncompleteCount] = useState(0);
  const [onlyIncomplete, setOnlyIncomplete] = useState(false);
  const [roleFilter, setRoleFilter] = useState("");
  const [noGender, setNoGender] = useState(false);
  const [noGenderCount, setNoGenderCount] = useState(0);
  const [settingGender, setSettingGender] = useState(false);
  const [qDebounced, setQDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQDebounced(q), 350);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => setPage(1), [qDebounced, onlyIncomplete, roleFilter, noGender]);

  useEffect(() => {
    void supabase
      .from("job_roles")
      .select("*")
      .order("sort_order")
      .then((r) => setRoles((r.data as JobRole[]) ?? []));
  }, [supabase]);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), q: qDebounced, incomplete: onlyIncomplete ? "1" : "0", role: roleFilter, no_gender: noGender ? "1" : "0" });
      const r = await fetch(`/api/admin/employees?${qs}`, { credentials: "same-origin", cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setEmployees(j.rows as Employee[]);
      setTotal(j.total);
      setTotalAll(j.total_all);
      setIncompleteCount(j.incomplete);
      setNoGenderCount(j.no_gender);
      if (!j.no_gender) setNoGender(false);
    } catch (err) {
      toast("تعذر تحميل الموظفين: " + (err as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [page, qDebounced, onlyIncomplete, roleFilter, noGender]);

  // بيانات الموظفين الموجودين مسبقاً لأرقام الهوية في ملف الاستيراد فقط (بدل تحميل القائمة كاملة)
  const [existingByNid, setExistingByNid] = useState<Map<string, Employee>>(new Map());
  useEffect(() => {
    if (!parsed?.length) return;
    let cancelled = false;
    void (async () => {
      const nids = [...new Set(parsed.filter((r) => !r.errors.length || r.confirmable).map((r) => r.national_id))];
      const map = new Map<string, Employee>();
      for (let i = 0; i < nids.length; i += 500) {
        const { data } = await supabase
          .from("employees")
          .select("id,full_name,national_id,phone,phone2,id_confirmed,email,national_address,role_id,source,invite_token,gender,extra")
          .in("national_id", nids.slice(i, i + 500));
        ((data as Employee[]) ?? []).forEach((e) => map.set(e.national_id, e));
      }
      if (cancelled) return;
      setExistingByNid(map);
      // رقم قبِله المشرف سابقاً لا يُطلب قبوله من جديد
      const known = (r: ParsedRow) => Boolean(r.idError && !r.idConfirmed && r.confirmable && map.get(r.national_id)?.id_confirmed);
      if (parsed.some(known)) setParsed(parsed.map((r) => (known(r) ? withIdConfirmed(r, true) : r)));
    })();
    return () => {
      cancelled = true;
    };
  }, [parsed, supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  const roleById = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);

  // ----------------------------------------------------------------- استيراد
  const downloadTemplate = async () => {
    const XLSX = await import("xlsx");
    // عمود لكل متغير تدخله الإدارة لكل موظف
    const extraCols = contractVars.filter((v) => v.source === "admin").map((v) => variableLabel(v.key));
    const ws = XLSX.utils.aoa_to_sheet([
      ["الاسم", "رقم الهوية", "رقم الجوال", "رقم الجوال الثاني", "البريد الإلكتروني", "الوظيفة", "العنوان الوطني المختصر", "الجنس", ...extraCols],
      ["أحمد محمد عبدالله العلي", "1012345672", "0501234567", "", "ahmad@example.com", roles[0]?.name ?? "معلم", "RRRD2929", scope ? GENDER_LABEL[scope] : "ذكر"],
    ]);
    ws["!cols"] = [{ wch: 30 }, { wch: 15 }, { wch: 15 }, { wch: 18 }, { wch: 26 }, { wch: 15 }, { wch: 22 }, { wch: 10 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, "الموظفون");
    XLSX.writeFile(wb, "نموذج استيراد الموظفين.xlsx");
  };

  const onFile = async (file: File) => {
    try {
      setFileName(file.name);
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array", codepage: 65001 });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: "" });
      let headerIdx = raw.findIndex((r) => detectColumns(r as unknown[]));
      let cols = headerIdx >= 0 ? detectColumns(raw[headerIdx] as unknown[])! : null;
      if (!cols) {
        // بدون صف عناوين: الترتيب الافتراضي (الاسم، الهوية، الجوال، الوظيفة)
        cols = { name: 0, nid: 1, phone: 2, phone2: -1, email: -1, role: 3, address: -1, gender: -1 };
        headerIdx = -1;
      }
      const header = headerIdx >= 0 ? (raw[headerIdx] as unknown[]).map(normHeader) : [];
      const extraCols = contractVars
        .map((v) => ({ key: v.key, col: header.findIndex((h) => h && h.replace(/_/g, " ") === normHeader(variableLabel(v.key))) }))
        .filter((x) => x.col >= 0);
      const roleMap = new Map(roles.map((r) => [normRole(r.name), r]));
      const seen = new Set<string>();
      const rows: ParsedRow[] = [];
      raw.slice(headerIdx + 1).forEach((r, i) => {
        const cells = r as unknown[];
        const get = (k: number) => (k >= 0 ? String(cells[k] ?? "").trim() : "");
        const full_name = normalizeName(get(cols!.name));
        const national_id = normalizeNationalId(get(cols!.nid));
        const phone = normalizePhone(get(cols!.phone), cc);
        const phone2 = normalizePhone(get(cols!.phone2), cc);
        const role = normalizeName(get(cols!.role));
        const email = normalizeEmail(get(cols!.email));
        const national_address = normalizeNationalAddress(get(cols!.address));
        if (!full_name && !national_id && !phone) return;
        // الصف لا يُرفض إلا إذا كان رقم الهوية مفقوداً أو غير صحيح؛ أي نقص آخر يُستورد مع تنبيه
        const errors: string[] = [];
        const warnings: string[] = [];
        const idErr = validateNationalId(national_id, settings.strict_id_validation);
        const idError = idErr && (national_id ? idErr : "رقم الهوية مفقود");
        if (idError) errors.push(idError);
        if (national_id && seen.has(national_id)) errors.push("رقم هوية مكرر في الملف");
        seen.add(national_id);
        if (!full_name) warnings.push("الاسم ناقص");
        else if (validateFullName(full_name)) warnings.push("الاسم غير ثلاثي");
        const phoneOk = phone && !validatePhone(phone);
        if (!phone) warnings.push("الجوال ناقص");
        else if (!phoneOk) warnings.push("الجوال غير صحيح (لن يُحفظ)");
        const phone2Ok = phone2 && !validatePhone(phone2);
        if (phone2 && !phone2Ok) warnings.push("الجوال الثاني غير صحيح (لن يُحفظ)");
        const emailOk = email && !validateEmail(email);
        if (!email) warnings.push("البريد ناقص");
        else if (!emailOk) warnings.push("البريد غير صحيح (لن يُحفظ)");
        const addressOk = national_address && !validateNationalAddress(national_address);
        if (!national_address) warnings.push("العنوان الوطني ناقص");
        else if (!addressOk) warnings.push("العنوان الوطني غير صحيح (لن يُحفظ)");
        const genderText = get(cols!.gender);
        const gender = parseGender(genderText);
        if (genderText && !gender) warnings.push("الجنس غير مفهوم (اكتب ذكر أو أنثى)");
        if (scope && gender && gender !== scope) errors.push("خارج نطاق صلاحيتك");
        const match = role ? roleMap.get(normRole(role)) : undefined;
        const newRole = Boolean(role && !match);
        if (!role) warnings.push("الوظيفة ناقصة");
        rows.push({
          line: headerIdx + 2 + i,
          full_name,
          national_id,
          phone: phoneOk ? phone : "",
          phone2: phone2Ok && phone2 !== phone ? phone2 : "",
          idError,
          confirmable: Boolean(idErr) && isConfirmableId(national_id),
          idConfirmed: false,
          email: emailOk ? email : "",
          national_address: addressOk ? national_address : "",
          role,
          role_id: match?.id ?? null,
          gender,
          extra: Object.fromEntries(extraCols.map((x) => [x.key, cleanFieldValue(get(x.col))]).filter(([, v]) => v)),
          errors,
          warnings,
          newRole,
        });
      });
      setHasEmailCol(cols.email >= 0);
      setHasAddressCol(cols.address >= 0);
      setHasGenderCol(cols.gender >= 0);
      setParsed(rows);
      if (!rows.length) toast("لم يتم العثور على بيانات في الملف", "error");
    } catch (e) {
      toast("تعذر قراءة الملف: " + (e as Error).message, "error");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const summary = useMemo(() => {
    if (!parsed) return null;
    const errs = parsed.filter((r) => r.errors.length).length;
    const newRoles = [...new Set(parsed.filter((r) => r.newRole && !r.errors.length).map((r) => r.role))];
    const existing = existingByNid;
    const valid = parsed.filter((r) => !r.errors.length);
    return {
      total: parsed.length,
      errs,
      incomplete: valid.filter((r) => r.warnings.length).length,
      newRoles,
      valid: valid.length,
      updates: valid.filter((r) => existing.has(r.national_id)).length,
    };
  }, [parsed, createRoles, existingByNid]);

  const runImport = async () => {
    if (!parsed || !summary) return;
    setImporting("جارٍ تجهيز الوظائف…");
    try {
      const roleIdByName = new Map(roles.map((r) => [normRole(r.name), r.id]));
      if (createRoles && can("roles.edit") && summary.newRoles.length) {
        const maxOrder = Math.max(0, ...roles.map((r) => r.sort_order));
        const { data, error } = await supabase
          .from("job_roles")
          .insert(
            summary.newRoles.map((name, i) => ({ name, folder_name: name, slug: slugify(), sort_order: maxOrder + i + 1 })),
          )
          .select("*");
        if (error) throw error;
        (data as JobRole[]).forEach((r) => roleIdByName.set(normRole(r.name), r.id));
        // قالب افتراضي لكل وظيفة جديدة (يمكن تعديله لاحقاً)
        const { data: base } = await supabase.from("contract_templates").select("body_html").limit(1).maybeSingle();
        await supabase.from("contract_templates").insert(
          (data as JobRole[]).map((r) => ({
            role_id: r.id,
            title: `عقد عمل — ${r.name}`,
            body_html: base?.body_html ?? "<p>نص العقد…</p>",
          })),
        );
      }
      // دمج مع البيانات الموجودة: الخانة الفارغة في الملف لا تمسح قيمة محفوظة مسبقاً
      const byNid = existingByNid;
      const hasPhone2 = parsed.some((r) => r.phone2);
      const hasExtra = parsed.some((r) => Object.keys(r.extra).length);
      const valid = parsed
        .filter((r) => !r.errors.length)
        .map((r) => {
          const old = byNid.get(r.national_id);
          return {
            full_name: r.full_name || old?.full_name || "",
            national_id: r.national_id,
            // من ليس له إلا الجوال الثاني يصبح هو الأساسي حتى تصله الرسائل
            phone: r.phone || old?.phone || r.phone2 || null,
            ...(hasPhone2 ? { phone2: (r.phone || old?.phone ? r.phone2 : "") || old?.phone2 || null } : {}),
            id_confirmed: r.idConfirmed || Boolean(old?.id_confirmed),
            email: r.email || old?.email || null,
            ...(hasAddressCol ? { national_address: r.national_address || old?.national_address || null } : {}),
            ...(hasGenderCol ? { gender: r.gender || old?.gender || scope || null } : {}),
            ...(hasExtra ? { extra: { ...(old?.extra ?? {}), ...r.extra } } : {}),
            role_id: (r.role && roleIdByName.get(normRole(r.role))) || old?.role_id || null,
            source: old?.source ?? "import",
          };
        });
      let saved = 0;
      for (let i = 0; i < valid.length; i += 500) {
        setImporting(`جارٍ الاستيراد ${Math.min(i + 500, valid.length)} / ${valid.length}…`);
        const { data, error } = await supabase
          .from("employees")
          .upsert(valid.slice(i, i + 500), { onConflict: "national_id" })
          .select("id");
        if (error) throw error;
        saved += data?.length ?? 0;
      }
      // لمن حُدّد نطاقه: أرقام الهوية المسجلة خارج نطاقه يتخطاها الخادم
      const skipped = valid.length - saved;
      if (skipped > 0) toast(`تم استيراد ${saved} موظف، وتُخطّي ${skipped} لأنهم مسجلون خارج نطاق صلاحيتك`, "info");
      else toast(`تم استيراد ${saved} موظف بنجاح`);
      setParsed(null);
      await load();
    } catch (e) {
      const msg = (e as Error).message;
      toast(
        /null value in column "phone"/.test(msg)
          ? "لاستيراد موظفين بدون رقم جوال شغّل ملف التحديث 004_optional_fields.sql في Supabase أولاً"
          : "فشل الاستيراد: " + msg,
        "error",
      );
    } finally {
      setImporting(null);
    }
  };

  // ----------------------------------------------------------------- إدارة
  const saveEmployee = async () => {
    if (!editing) return;
    const full_name = normalizeName(editing.full_name ?? "");
    const national_id = normalizeNationalId(editing.national_id ?? "");
    const phone1 = normalizePhone(editing.phone ?? "", cc);
    const second = normalizePhone(editing.phone2 ?? "", cc);
    // من ليس له إلا الجوال الثاني يصبح هو الأساسي حتى تصله الرسائل
    const phone = phone1 || second;
    const phone2 = phone1 ? second : "";
    const id_confirmed = Boolean(editing.id_confirmed) && isConfirmableId(national_id);
    const email = normalizeEmail(editing.email ?? "");
    const national_address = normalizeNationalAddress(editing.national_address ?? "");
    // الهوية فقط إلزامية؛ الخانات الفارغة مسموحة (تظهر كبيانات ناقصة)، أما القيمة المكتوبة فيجب أن تكون صحيحة
    const err =
      validateNationalId(national_id, settings.strict_id_validation, id_confirmed) ||
      (phone && validatePhone(phone)) ||
      (phone2 && validatePhone(phone2)) ||
      (phone2 && phone2 === phone && "الجوال الثاني مطابق للأول") ||
      (email && validateEmail(email)) ||
      (national_address && validateNationalAddress(national_address));
    if (err) {
      toast(err, "error");
      return;
    }
    const payload = {
      full_name,
      national_id,
      phone: phone || null,
      phone2: phone2 || null,
      id_confirmed,
      email: email || null,
      // يُرسل فقط إن وُجدت قيمة (حتى لا يفشل الحفظ قبل تطبيق 006)
      ...(national_address || editing.national_address != null ? { national_address: national_address || null } : {}),
      role_id: editing.role_id || null,
      gender: scope ?? roleGender(editing.role_id) ?? editing.gender ?? null,
      ...(editing.extra ? { extra: Object.fromEntries(Object.entries(editing.extra).map(([k, v]) => [k, cleanFieldValue(v)]).filter(([, v]) => v)) } : {}),
    };
    const missing = missingFields(payload);
    if (
      editing.id &&
      !(await confirmDialog({
        title: "تأكيد تعديل بيانات الموظف",
        message: (
          <>
            سيتم حفظ التعديلات على بيانات <b>{full_name}</b>. العقود الموقّعة سابقاً تبقى كما هي في الأرشيف.
          </>
        ),
      }))
    )
      return;
    const { error } = editing.id
      ? await supabase.from("employees").update(payload).eq("id", editing.id)
      : await supabase.from("employees").insert({ ...payload, source: "manual" });
    if (error) {
      toast(
        error.code === "23505"
          ? "رقم الهوية مسجل مسبقاً"
          : /null value in column "phone"/.test(error.message)
            ? "لحفظ موظف بدون جوال شغّل ملف التحديث 004_optional_fields.sql في Supabase أولاً"
            : error.message,
        "error",
      );
      return;
    }
    toast(missing.length ? `تم الحفظ — بيانات ناقصة: ${missing.join("، ")}` : "تم الحفظ", missing.length ? "info" : "success");
    setEditing(null);
    void load();
  };

  const editLink = async (e: Employee) => {
    if (!e.phone) return toast("لا يوجد رقم جوال لهذا الموظف، أضفه أولاً", "error");
    const ok = await confirmDialog({
      title: "إرسال رابط تعديل البيانات",
      message: (
        <>
          سيصل <b>{e.full_name || "الموظف"}</b> رابط عبر واتساب يعدّل به بياناته مباشرة دون الحاجة لاعتماد (صالح 7 أيام ولمرة واحدة). إن كان قد وقّع
          عقده فسيُحدَّث ملف العقد بالبيانات الجديدة.
        </>
      ),
      confirmText: "نعم، أرسل الرابط",
    });
    if (!ok) return;
    try {
      const r = await sendEditLink(settings, e.id);
      toast(r?.channel === "api" ? "تم إرسال رابط التعديل عبر واتساب" : "تم فتح واتساب لإرسال رابط التعديل");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  /** تحديد الجنس لمن لم يُحدَّد: موظف واحد، أو كل نتائج البحث الحالية */
  const assignGender = async (gender: Gender, e?: Employee) => {
    if (!e) {
      const ok = await confirmDialog({
        title: "تحديد الجنس للجميع",
        message: (
          <>
            سيُسجَّل <b>{total}</b> موظف في النتائج الحالية (كل الصفحات) بأنهم: <b>{GENDER_LABEL[gender]}</b>.
          </>
        ),
        confirmText: "نعم، سجّلهم",
      });
      if (!ok) return;
    }
    setSettingGender(true);
    try {
      const r = await fetch("/api/admin/employees", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(e ? { id: e.id, gender } : { q: qDebounced, role: roleFilter, gender }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (!e) toast(`تم تحديد الجنس لعدد ${j.updated} موظف`);
      setPage(1);
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSettingGender(false);
    }
  };

  const askToComplete = async (e: Employee) => {
    const missing = missingFields(e);
    if (!e.phone) return toast("لا يوجد رقم جوال لهذا الموظف، أضفه أولاً ليمكن مراسلته", "error");
    try {
      const ch = await requestCompletion(settings, { ...e, phone: e.phone, role_name: roleById.get(e.role_id ?? "")?.name }, missing);
      toast(ch === "api" ? "تم إرسال طلب إكمال البيانات عبر واتساب" : "تم فتح واتساب لإرسال الطلب");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const remove = async (e: Employee) => {
    const ok = await confirmDialog({
      title: "تأكيد حذف الموظف",
      message: (
        <>
          سيتم حذف <b>{e.full_name}</b> نهائياً مع جميع عقوده الموقّعة وملفاتها من الأرشيف. لا يمكن التراجع عن هذا الإجراء.
        </>
      ),
      danger: true,
    });
    if (!ok) return;
    const { data: cs } = await supabase.from("contracts").select(CONTRACT_FILE_COLUMNS.join(",")).eq("employee_id", e.id);
    const files = (cs ?? []).flatMap((c) => contractFiles(c));
    const { error } = await supabase.from("employees").delete().eq("id", e.id);
    if (!error && files.length) await supabase.storage.from(BUCKET_SIGNED).remove(files);
    if (error) toast(error.message, "error");
    else {
      toast("تم الحذف");
      void load();
    }
  };

  const missingById = useMemo(() => new Map(employees.map((e) => [e.id, missingFields(e)])), [employees]);
  const list = employees;
  const pages = Math.max(1, Math.ceil(total / 20));

  return (
    <div>
      <PageHeader
        title="الموظفون"
        subtitle="استيراد قائمة المستهدفين من Excel/CSV وإدارتها"
        actions={
          can("employees.edit") && (
            <button className="btn-primary" onClick={() => setEditing({ role_id: roles[0]?.id })}>
              <Plus className="size-4" /> إضافة موظف
            </button>
          )
        }
      />

      {/* الاستيراد */}
      {can("employees.import") && (
      <section className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-bold text-gray-900">رفع ملف إكسل (Excel/CSV)</h2>
            <p className="mt-1 text-sm text-gray-500">
              الأعمدة: <b>الاسم الثلاثي</b>، <b>رقم الهوية</b>، <b>رقم الجوال</b>، <b>رقم الجوال الثاني</b> (اختياري)، <b>البريد الإلكتروني</b>، <b>الوظيفة</b>، <b>العنوان الوطني المختصر</b>، <b>الجنس</b> (ذكر أو أنثى). رقم الهوية فقط إلزامي، والبيانات الناقصة تُستورد وتظهر بعلامة لإكمالها. الموظفون الموجودون مسبقاً تُحدَّث بياناتهم دون مسح ما هو محفوظ.
            </p>
          </div>
          <button className="btn-outline" onClick={downloadTemplate}>
            <Download className="size-4" /> تحميل النموذج
          </button>
        </div>

        <label
          className="mt-4 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-gray-300 bg-gray-50 px-4 py-8 text-center transition hover:border-brand-400 hover:bg-brand-50/40"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void onFile(f);
          }}
        >
          <FileUp className="size-8 text-brand-500" />
          <span className="font-semibold text-gray-700">اسحب الملف هنا أو اضغط للاختيار</span>
          <span className="text-xs text-gray-500">xlsx, xls, csv</span>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
            className="hidden"
            onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
          />
        </label>

        {parsed && summary && (
          <div className="mt-5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold text-gray-700">{fileName}</span>
              <span className="badge bg-gray-100 text-gray-700">{summary.total} صف</span>
              <span className="badge bg-brand-50 text-brand-700">{summary.valid} صالح</span>
              {summary.updates > 0 && <span className="badge bg-blue-50 text-blue-700">{summary.updates} تحديث</span>}
              {summary.incomplete > 0 && <span className="badge bg-amber-50 text-amber-700">{summary.incomplete} بيانات ناقصة</span>}
              {summary.errs > 0 && <span className="badge bg-red-50 text-red-700">{summary.errs} خطأ في الهوية</span>}
            </div>
            {summary.newRoles.length > 0 && (
              <label className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
                {can("roles.edit") && (
                  <input type="checkbox" className="mt-1 accent-brand-600" checked={createRoles} onChange={(e) => setCreateRoles(e.target.checked)} />
                )}
                <span>
                  وظائف غير موجودة: <b>{summary.newRoles.join("، ")}</b> —{" "}
                  {can("roles.edit")
                    ? "إنشاؤها تلقائياً (بقالب عقد افتراضي يمكنك تعديله لاحقاً)"
                    : "سيُستورد أصحابها بدون وظيفة لأن حسابك لا يملك صلاحية إضافة الوظائف"}
                </span>
              </label>
            )}
            <div className="mt-3 max-h-80 overflow-auto rounded-xl border border-gray-200">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-gray-50 text-gray-500">
                  <tr>
                    <th className="px-3 py-2 text-right">#</th>
                    <th className="px-3 py-2 text-right">الاسم</th>
                    <th className="px-3 py-2 text-right">الهوية</th>
                    <th className="px-3 py-2 text-right">الجوال</th>
                    {hasEmailCol && <th className="px-3 py-2 text-right">البريد</th>}
                    {hasAddressCol && <th className="px-3 py-2 text-right">العنوان</th>}
                    <th className="px-3 py-2 text-right">الوظيفة</th>
                    <th className="px-3 py-2 text-right">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {parsed.slice(0, 500).map((r) => (
                    <tr key={r.line} className={r.errors.length ? "bg-red-50/50" : r.warnings.length ? "bg-amber-50/40" : ""}>
                      <td className="px-3 py-1.5 text-gray-400">{r.line}</td>
                      <td className="px-3 py-1.5">{r.full_name}</td>
                      <td className="px-3 py-1.5 tabular-nums">{r.national_id}</td>
                      <td className="px-3 py-1.5 tabular-nums" dir="ltr" style={{ textAlign: "right" }}>
                        {displayPhone(r.phone, cc)}
                        {r.phone2 && <span className="block text-gray-500">{displayPhone(r.phone2, cc)}</span>}
                      </td>
                      {hasEmailCol && (
                        <td className="px-3 py-1.5" dir="ltr" style={{ textAlign: "right" }}>
                          {r.email}
                        </td>
                      )}
                      {hasAddressCol && (
                        <td className="px-3 py-1.5" dir="ltr" style={{ textAlign: "right" }}>
                          {r.national_address}
                        </td>
                      )}
                      <td className="px-3 py-1.5">
                        {r.role}
                        {r.newRole && <span className="mr-1 text-amber-600">(جديدة)</span>}
                      </td>
                      <td className="px-3 py-1.5">
                        {r.errors.length ? (
                          <span className="flex items-center gap-1 text-red-600">
                            <AlertTriangle className="size-3.5" /> {r.errors.join("، ")}
                          </span>
                        ) : r.warnings.length ? (
                          <span className="flex items-center gap-1 text-amber-700">
                            <CircleAlert className="size-3.5" /> {r.warnings.join("، ")}
                          </span>
                        ) : (
                          <CheckCircle2 className="size-4 text-brand-600" />
                        )}
                        {r.confirmable && (
                          <label className="mt-1 flex w-fit cursor-pointer items-center gap-1.5 font-medium text-gray-700">
                            <input
                              type="checkbox"
                              className="accent-brand-600"
                              checked={r.idConfirmed}
                              disabled={Boolean(importing)}
                              onChange={(e) => setParsed(parsed.map((x) => (x.line === r.line ? withIdConfirmed(x, e.target.checked) : x)))}
                            />
                            طابقته بصورة الهوية، اقبل الرقم
                          </label>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="btn-primary" disabled={!summary.valid || Boolean(importing)} onClick={runImport}>
                {importing ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                {importing ?? `استيراد ${summary.valid} موظف`}
              </button>
              <button className="btn-ghost" onClick={() => setParsed(null)} disabled={Boolean(importing)}>
                إلغاء
              </button>
            </div>
            <p className="mt-2 text-xs text-gray-500">
              {summary.incomplete > 0 && "الصفوف ذات البيانات الناقصة تُستورد، وتظهر بعلامة في القائمة لإكمالها أو مراسلة الموظف. "}
              {summary.errs > 0 && "الصفوف التي فيها خطأ لن تُستورد. إن كان رقم الهوية مطابقاً لصورة الهوية فاقبله من عمود «الحالة»."}
            </p>
          </div>
        )}
      </section>
      )}

      {/* القائمة */}
      <section className="card mt-4 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 p-3">
          <div className="flex flex-wrap items-center gap-2 px-1">
            <h2 className="font-bold text-gray-900">القائمة ({totalAll})</h2>
            {incompleteCount > 0 && (
              <button
                type="button"
                onClick={() => setOnlyIncomplete((v) => !v)}
                className={cn(
                  "badge cursor-pointer",
                  onlyIncomplete ? "bg-amber-500 text-white" : "bg-amber-50 text-amber-700 hover:bg-amber-100",
                )}
              >
                <CircleAlert className="size-3.5" /> {incompleteCount} بيانات ناقصة
              </button>
            )}
          </div>
          {!scope && noGenderCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setNoGender((v) => !v);
                setOnlyIncomplete(false);
              }}
              className={cn("badge cursor-pointer", noGender ? "bg-sky-600 text-white" : "bg-sky-50 text-sky-800 hover:bg-sky-100")}
            >
              <CircleAlert className="size-3.5" /> {noGenderCount} لم يُحدَّد جنسهم
            </button>
          )}
          <select className="input w-full sm:mr-auto sm:w-40" aria-label="الوظيفة" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">كل الوظائف</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-gray-400" />
            <input className="input pr-9" placeholder="بحث بالاسم أو الهوية" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {noGender && !scope && (
          <div className="flex flex-wrap items-center gap-2 border-b border-sky-100 bg-sky-50 p-3 text-sm text-sky-900">
            <p className="min-w-60 flex-1 leading-6">
              لا يظهر هؤلاء لمن صلاحيته الرجال فقط أو النساء فقط. الأسهل أن تحدد نوع العقد (رجالي أو نسائي) في «الوظائف والعقود» فيُسجَّل موظفو الوظيفة تلقائياً. وللعقد المشترك حدّد الجنس هنا لكل موظف أو لكل النتائج دفعة واحدة.
            </p>
            {can("employees.edit") && total > 0 && !settingGender && q === qDebounced && !loading && (
              <>
                <button className="btn-outline bg-white px-3 py-1.5 text-xs" onClick={() => void assignGender("male")}>
                  الكل ذكور ({total})
                </button>
                <button className="btn-outline bg-white px-3 py-1.5 text-xs" onClick={() => void assignGender("female")}>
                  الكل إناث ({total})
                </button>
              </>
            )}
          </div>
        )}
        {loading ? (
          <div className="flex justify-center p-8">
            <Loader2 className="size-5 animate-spin text-gray-400" />
          </div>
        ) : (
          <ul className="max-h-[60vh] divide-y divide-gray-100 overflow-auto">
            {list.map((e) => {
              const missing = missingById.get(e.id) ?? [];
              return (
              <li key={e.id} className={cn("flex items-center justify-between gap-3 px-4 py-3", missing.length > 0 && "bg-amber-50/40")}>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 truncate font-medium text-gray-900">
                    {missing.length > 0 && (
                      <span title={`ناقص: ${missing.join("، ")}`}>
                        <CircleAlert className="size-4 shrink-0 text-amber-500" />
                      </span>
                    )}
                    {e.full_name || <span className="text-gray-400">بدون اسم</span>}
                  </p>
                  <p className="text-xs text-gray-500">
                    <span className="tabular-nums">{e.national_id}</span> ·{" "}
                    {e.phone && (
                      <>
                        <span dir="ltr">{displayPhone(e.phone, cc)}</span> ·{" "}
                      </>
                    )}
                    {e.phone2 && (
                      <>
                        <span dir="ltr">{displayPhone(e.phone2, cc)}</span> ·{" "}
                      </>
                    )}
                    {e.email && (
                      <>
                        <span dir="ltr">{e.email}</span> ·{" "}
                      </>
                    )}
                    {e.national_address && (
                      <>
                        <span dir="ltr">{e.national_address}</span> ·{" "}
                      </>
                    )}
                    {roleById.get(e.role_id ?? "")?.name ?? "بدون وظيفة"}
                    {e.gender && !scope && <> · {GENDER_LABEL[e.gender]}</>}
                    {e.source === "self" && <span className="mr-1 text-amber-600">(سجّل ذاتياً)</span>}
                  </p>
                  {missing.length > 0 && <p className="mt-0.5 text-xs font-medium text-amber-700">ناقص: {missing.join("، ")}</p>}
                  {(e.missing_vars?.length ?? 0) > 0 && (
                    <p className="mt-0.5 text-xs font-medium text-red-700">
                      لا يستطيع التوقيع حتى تُدخل في ملفه: {e.missing_vars!.map(variableLabel).join("، ")}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  {!e.gender && noGender && can("employees.edit") && (
                    <>
                      <button className="btn-outline px-2.5 py-1 text-xs" disabled={settingGender} onClick={() => void assignGender("male", e)}>
                        ذكر
                      </button>
                      <button className="btn-outline px-2.5 py-1 text-xs" disabled={settingGender} onClick={() => void assignGender("female", e)}>
                        أنثى
                      </button>
                    </>
                  )}
                  {missing.length > 0 && can("messages.send") && (
                    <button
                      className="btn-ghost p-2 text-[#128C7E] disabled:opacity-30"
                      onClick={() => askToComplete(e)}
                      disabled={!e.phone}
                      aria-label="طلب إكمال البيانات"
                      title={e.phone ? "إرسال رسالة واتساب للموظف لإكمال بياناته" : "لا يوجد رقم جوال"}
                    >
                      <WhatsAppIcon className="size-4" />
                    </button>
                  )}
                  {can("employees.edit") && (<button
                    className="btn-ghost p-2 disabled:opacity-30"
                    onClick={() => editLink(e)}
                    disabled={!e.phone}
                    aria-label="إرسال رابط تعديل"
                    title="إرسال رابط للموظف ليعدّل بياناته مباشرة"
                  >
                    <Link2 className="size-4" />
                  </button>)}
                  {can("employees.edit") && (<button className="btn-ghost p-2" onClick={() => setEditing({ ...e, phone: displayPhone(e.phone ?? "", cc), phone2: displayPhone(e.phone2 ?? "", cc), email: e.email ?? "" })} aria-label="تعديل">
                    <Pencil className="size-4" />
                  </button>)}
                  {can("employees.delete") && (<button className="btn-ghost p-2 text-red-600" onClick={() => remove(e)} aria-label="حذف">
                    <Trash2 className="size-4" />
                  </button>)}
                </div>
              </li>
              );
            })}
            {!list.length && <li className="p-8 text-center text-sm text-gray-500">لا يوجد موظفون</li>}
          </ul>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 p-3 text-sm">
            <button className="btn-outline px-3 py-1.5 text-xs" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              السابق
            </button>
            <span className="text-xs text-gray-500">
              صفحة {page} من {pages} · {total} نتيجة
            </span>
            <button className="btn-outline px-3 py-1.5 text-xs" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              التالي
            </button>
          </div>
        )}
      </section>

      {editing && (
        <Modal title={editing.id ? "تعديل بيانات موظف" : "إضافة موظف"} onClose={() => setEditing(null)}>
          <div className="space-y-3">
            <div>
              <label className="label">الاسم الثلاثي</label>
              <input className="input" value={editing.full_name ?? ""} onChange={(e) => setEditing({ ...editing, full_name: e.target.value })} />
            </div>
            <div>
              <label className="label">رقم الهوية / الإقامة</label>
              <input className="input" dir="ltr" inputMode="numeric" value={editing.national_id ?? ""} onChange={(e) => setEditing({ ...editing, national_id: e.target.value, id_confirmed: false })} />
              {settings.strict_id_validation && isConfirmableId(normalizeNationalId(editing.national_id ?? "")) && (
                <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
                  <input type="checkbox" className="mt-1 accent-brand-600" checked={Boolean(editing.id_confirmed)} onChange={(e) => setEditing({ ...editing, id_confirmed: e.target.checked })} />
                  <span>هذا الرقم لا يجتاز التحقق، وغالباً فيه خطأ كتابة. إن طابقته بصورة الهوية فأشّر هنا لقبوله ليتمكن صاحبه من التوقيع.</span>
                </label>
              )}
            </div>
            <div>
              <label className="label">رقم الجوال</label>
              <input className="input" dir="ltr" inputMode="tel" placeholder="05XXXXXXXX" value={editing.phone ?? ""} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="emp-phone2">رقم الجوال الثاني (اختياري)</label>
              <input id="emp-phone2" className="input" dir="ltr" inputMode="tel" placeholder="05XXXXXXXX" value={editing.phone2 ?? ""} onChange={(e) => setEditing({ ...editing, phone2: e.target.value })} />
              <p className="mt-1 text-xs text-gray-500">الرسائل تُرسل إلى الرقم الأول، ويُقبل أي من الرقمين عند التحقق في صفحة التوقيع.</p>
            </div>
            <div>
              <label className="label">البريد الإلكتروني</label>
              <input className="input" dir="ltr" type="email" inputMode="email" placeholder="name@example.com" value={editing.email ?? ""} onChange={(e) => setEditing({ ...editing, email: e.target.value })} />
            </div>
            <div>
              <label className="label">العنوان الوطني المختصر</label>
              <input
                className="input uppercase tracking-widest"
                dir="ltr"
                maxLength={9}
                placeholder="RRRD2929"
                value={editing.national_address ?? ""}
                onChange={(e) => setEditing({ ...editing, national_address: normalizeNationalAddress(e.target.value).slice(0, 8) })}
              />
            </div>
            <div>
              <label className="label">الوظيفة</label>
              <select className="input" value={editing.role_id ?? ""} onChange={(e) => setEditing({ ...editing, role_id: e.target.value })}>
                <option value="">اختر…</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            {!scope && (
              <div>
                <label className="label" htmlFor="emp-gender">الجنس</label>
                <select id="emp-gender" className="input" value={roleGender(editing.role_id) ?? editing.gender ?? ""} disabled={Boolean(roleGender(editing.role_id))} onChange={(e) => setEditing({ ...editing, gender: (e.target.value || null) as Gender | null })}>
                  <option value="">لم يُحدَّد</option>
                  <option value="male">ذكر</option>
                  <option value="female">أنثى</option>
                </select>
                {roleGender(editing.role_id) && <p className="mt-1 text-xs text-gray-500">يحدده نوع عقد الوظيفة ({contractTypeLabel(roleGender(editing.role_id))}).</p>}
              </div>
            )}
            {contractVars.length > 0 && <p className="border-t border-gray-100 pt-3 text-sm font-bold text-gray-800">بيانات تظهر في العقد</p>}
            {contractVars.map((v) => (
              <div key={v.key}>
                <label className="label" htmlFor={`emp-${v.key}`}>{variableLabel(v.key)}</label>
                <input
                  id={`emp-${v.key}`}
                  className="input"
                  maxLength={200}
                  placeholder={v.source === "employee" ? "يكتبها الموظف عند التوقيع" : ""}
                  value={editing.extra?.[v.key] ?? ""}
                  onChange={(e) => setEditing({ ...editing, extra: { ...(editing.extra ?? {}), [v.key]: e.target.value } })}
                />
              </div>
            ))}
          </div>
          <div className="mt-5 flex gap-2">
            <button className="btn-primary flex-1" onClick={saveEmployee}>
              حفظ
            </button>
            <button className="btn-outline" onClick={() => setEditing(null)}>
              إلغاء
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

import type { Gender } from "./utils";

export type Margins = { top: number; right: number; bottom: number; left: number };
export type SignatureBox = { x: number; y: number; w: number; h: number };

export interface JobRole {
  id: string;
  name: string;
  folder_name: string;
  slug: string;
  sort_order: number;
  is_active: boolean;
  /** نوع العقد: رجالي أو نسائي، أو null للمشترك */
  gender?: Gender | null;
  created_at?: string;
}

export interface ContractTemplate {
  id: string;
  role_id: string;
  mode: "editor" | "pdf";
  title: string;
  body_html: string;
  background_path: string | null;
  margins: Margins;
  font_size: number;
  source_file_path: string | null;
  source_file_type: "docx" | "pdf" | null;
  pdf_page_paths: string[];
  signature_box: SignatureBox;
  show_employee_block: boolean;
  signature_placement: "table" | "free";
  signature_size: number;
  updated_at: string;
}

/**
 * متغير تضيفه الإدارة. بدون source: القيمة نفسها في كل العقود.
 * admin: قيمة لكل موظف تدخلها الإدارة في ملفه. employee: يكتبها الموظف قبل التوقيع.
 */
export interface ContractVariable {
  key: string;
  value: string;
  source?: "admin" | "employee";
}

/** خانة يكتبها الموظف قبل عرض العقد */
export interface ContractField {
  key: string;
  value: string;
}

export interface AppSettings {
  id: number;
  org_name: string;
  contract_year: number;
  allow_unregistered: boolean;
  strict_id_validation: boolean;
  default_country_code: string;
  public_base_url: string | null;
  consent_text: string;
  whatsapp_enabled: boolean;
  whatsapp_endpoint: string | null;
  whatsapp_token: string | null;
  whatsapp_auth_header: string;
  whatsapp_token_prefix: string;
  whatsapp_body_format: "json" | "form";
  whatsapp_body_template: string;
  whatsapp_text_endpoint: string | null;
  whatsapp_text_body_template: string;
  whatsapp_contract_message: string;
  whatsapp_reminder_message: string;
  logo_path?: string | null;
  logo_on_contract?: boolean;
  /** الكليشة العامة خلف كل عقود المحرر التي ليس لها كليشة خاصة */
  letterhead_enabled?: boolean;
  /** كليشة مرفوعة (bucket templates)، وإلا فالكليشة المضمّنة في المنصة */
  letterhead_path?: string | null;
  letterhead_margins?: Margins | null;
  contact_men?: string | null;
  contact_women?: string | null;
  /** رابط بطاقة «المواد العلمية» في استمارة الرخصة المهنية (null: لا تظهر البطاقة) */
  license_materials_url?: string | null;
  /** كل العقود تنتظر اعتماد الجمعية وتوقيعها (وإلا فعقود غير المسجلين فقط) */
  approval_required_all?: boolean;
  contract_variables?: ContractVariable[];
}

export interface EmployeeStatusRow {
  id: string;
  full_name: string;
  national_id: string;
  phone: string | null;
  email: string | null;
  national_address?: string | null;
  approval_status?: "approved" | "pending" | null;
  role_id: string | null;
  role_name: string | null;
  folder_name: string | null;
  invite_token: string;
  source: string;
  reminders_sent: number;
  last_reminded_at: string | null;
  created_at: string;
  contract_id: string | null;
  signed_at: string | null;
  pdf_path: string | null;
  image_path: string | null;
  file_name: string | null;
  whatsapp_status: string | null;
  is_signed: boolean;
  /** أسماء الخانات الناقصة (يحسبها الخادم في لوحة المتابعة) */
  missing?: string[];
}

export interface ContractRow {
  id: string;
  employee_id: string;
  role_id: string | null;
  contract_year: number;
  status: string;
  full_name: string;
  national_id: string;
  phone: string;
  email?: string | null;
  national_address?: string | null;
  approval_status?: "approved" | "pending";
  signature_path?: string | null;
  assoc_name?: string | null;
  assoc_title?: string | null;
  assoc_signature_path?: string | null;
  assoc_stamp_path?: string | null;
  assoc_signed_at?: string | null;
  original_pdf_path?: string | null;
  original_image_path?: string | null;
  /** الملف كما كان قبل تحديث شكله */
  signed_pdf_path?: string | null;
  signed_image_path?: string | null;
  role_name: string;
  folder_name: string;
  file_name: string;
  pdf_path: string | null;
  image_path: string | null;
  signed_at: string | null;
  whatsapp_status: string | null;
}

/** 2: خاتمة التوقيعات في عمودين، وترقيم البنود في عمود مستقل. 3: خانة الطرف الأول تظهر دائماً باسم ممثله ووظيفته */
export const LAYOUT = 3;

/** ممثل الجمعية (الطرف الأول) كما يظهر في العقد قبل الاعتماد، بلا صورة توقيعه */
export interface Representative {
  name: string;
  title: string;
}

/** الكليشة العامة والمساحة المحجوزة لرأسها وتذييلها (مم) */
export interface Letterhead {
  url: string;
  margins: Margins;
}

/** القالب كما يُرسل لواجهة الموظف (بدون مسارات التخزين) */
export interface PublicTemplate {
  id: string;
  mode: "editor" | "pdf";
  title: string;
  body_html: string;
  margins: Margins;
  font_size: number;
  signature_box: SignatureBox;
  show_employee_block: boolean;
  signature_placement: "table" | "free";
  signature_size: number;
  background_url: string | null;
  page_urls: string[];
  version: string;
  representative?: Representative | null;
  /** إصدار شكل العقد (LAYOUT): العقد الموقّع يُعاد إصداره بالشكل الذي وُقّع به */
  layout: number;
  /** الكليشة العامة إن كانت هي الخلفية (margins أعلاه تشمل مساحتها) */
  letterhead?: Letterhead | null;
  /** شعار الجمعية أعلى العقد (لقوالب المحرر بدون كليشة) */
  logo_url?: string | null;
}

export interface PublicConfig {
  org_name: string;
  contract_year: number;
  allow_unregistered: boolean;
  strict_id_validation: boolean;
  default_country_code: string;
  consent_text: string;
  logo_url: string | null;
  contact_men: string | null;
  contact_women: string | null;
  roles: Array<Pick<JobRole, "id" | "name" | "gender">>;
}

/** موقّع الجمعية (الطرف الأول) */
export interface AssociationSignatory {
  name: string;
  title: string;
  signature_data_url: string;
  /** ختم الجمعية (اختياري) */
  stamp_data_url?: string | null;
}

/** شكل أُعيد به إصدار عقد بعد توقيعه، والنص نصّ ما وُقّع عليه */
export interface RestyledLook {
  key: string;
  at: string;
  by: string | null;
  layout: number;
  letterhead: Letterhead | null;
  body_html: string;
  representative: Representative | null;
  format: Pick<ContractTemplate, "margins" | "font_size" | "signature_box" | "show_employee_block" | "signature_placement" | "signature_size" | "background_path">;
}

/** ما يُحفظ مع العقد من القالب وقت التوقيع */
export interface TemplateSnapshot {
  mode?: string;
  body_html?: string;
  updated_at?: string;
  variables?: ContractVariable[];
  letterhead?: Letterhead | null;
  layout?: number;
  representative?: Representative | null;
  restyled?: RestyledLook;
}

export const BUCKET_TEMPLATES = "templates";
export const BUCKET_SIGNED = "signed-contracts";

/** كل ملفات العقد في التخزين (لحذفها مع العقد) */
export const CONTRACT_FILE_COLUMNS = [
  "pdf_path",
  "image_path",
  "signature_path",
  "assoc_signature_path",
  "assoc_stamp_path",
  "original_pdf_path",
  "original_image_path",
  "signed_pdf_path",
  "signed_image_path",
] as const;

export function contractFiles(c: Partial<Record<(typeof CONTRACT_FILE_COLUMNS)[number], string | null>>): string[] {
  return CONTRACT_FILE_COLUMNS.map((k) => c[k]).filter(Boolean) as string[];
}

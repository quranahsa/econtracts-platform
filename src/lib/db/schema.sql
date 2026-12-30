-- مخطط قاعدة البيانات على PostgreSQL (CranL) — يُطبَّق تلقائياً عند تشغيل المنصة، وآمن لإعادة التشغيل

-- المشرفون (تسجيل دخول لوحة التحكم)
create table if not exists public.admins (
  user_id       uuid primary key default gen_random_uuid(),
  email         text not null unique,
  password_hash text not null,
  created_at    timestamptz not null default now()
);
-- إدارة المستخدمين: المشرفون الموجودون قبل هذا التحديث يصبحون "مدير كامل الصلاحيات" (القيمة الافتراضية لحظة إضافة العمود)،
-- ثم تصبح القيمة الافتراضية false فلا يحصل أي حساب جديد على كل الصلاحيات إلا صراحة
alter table public.admins add column if not exists is_super boolean not null default true;
alter table public.admins alter column is_super set default false;
alter table public.admins add column if not exists permissions text[] not null default '{}';
alter table public.admins add column if not exists full_name text;
alter table public.admins add column if not exists is_active boolean not null default true;
alter table public.admins add column if not exists last_login_at timestamptz;
-- نطاق المستخدم: male (الرجال فقط) أو female (النساء فقط) أو null (الجميع)
alter table public.admins add column if not exists gender_scope text check (gender_scope in ('male', 'female'));

-- تخزين الملفات داخل قاعدة البيانات (يُستخدم فقط إذا لم يُضبط تخزين S3)
create table if not exists public.storage_objects (
  bucket       text not null,
  path         text not null,
  content_type text,
  data         bytea not null,
  size         int not null,
  updated_at   timestamptz not null default now(),
  primary key (bucket, path)
);

-- قيم داخلية للمنصة (مثل البادئة السرية لمسارات ملفات S3)
create table if not exists public.app_kv (
  key   text primary key,
  value text not null
);
insert into public.app_kv (key, value)
values ('storage_prefix', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- -------------------------------------------------------------------
-- 2) الوظائف (معلم، مشرف، إداري ...)
-- ---------------------------------------------------------------------
create table if not exists public.job_roles (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,                 -- اسم الوظيفة: معلم
  folder_name text not null,                        -- اسم مجلد الأرشفة: المعلمين
  slug        text not null unique,                 -- معرّف لاتيني يُستخدم في مسارات التخزين
  sort_order  int  not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint job_roles_slug_chk check (slug ~ '^[a-z0-9-]+$')
);

-- نوع العقد: male رجالي، female نسائي، null مشترك
alter table public.job_roles add column if not exists gender text check (gender in ('male', 'female'));

-- ---------------------------------------------------------------------
-- 3) قوالب العقود (قالب واحد لكل وظيفة)
-- ---------------------------------------------------------------------
create table if not exists public.contract_templates (
  id                  uuid primary key default gen_random_uuid(),
  role_id             uuid not null unique references public.job_roles(id) on delete cascade,
  mode                text not null default 'editor' check (mode in ('editor', 'pdf')),
  title               text not null default 'عقد عمل',
  body_html           text not null default '',
  background_path     text,                          -- صورة الكليشة (templates bucket)
  margins             jsonb not null default '{"top":45,"right":20,"bottom":30,"left":20}'::jsonb, -- بالمليمتر
  font_size           int  not null default 15,
  source_file_path    text,                          -- ملف Word/PDF الأصلي
  source_file_type    text check (source_file_type in ('docx', 'pdf')),
  pdf_page_paths      text[] not null default '{}',  -- صور صفحات ملف PDF (للعرض)
  signature_box       jsonb not null default '{"x":6,"y":80,"w":40,"h":14}'::jsonb, -- موضع التوقيع بالنسبة المئوية على آخر صفحة (قوالب PDF)
  show_employee_block boolean not null default true, -- إظهار جدول بيانات الموظف أسفل العقد
  signature_placement text not null default 'table' check (signature_placement in ('table', 'free')), -- table: في جدول البيانات، free: موضع حر (signature_box)
  signature_size      int  not null default 90,       -- ارتفاع التوقيع بالبكسل (وضع الجدول)
  updated_at          timestamptz not null default now(),
  updated_by          uuid
);

-- ---------------------------------------------------------------------
-- 4) الموظفون المستهدفون
-- ---------------------------------------------------------------------
create table if not exists public.employees (
  id               uuid primary key default gen_random_uuid(),
  full_name        text not null,
  national_id      text not null,                  -- قد يتكرر: صف لكل وظيفة، ولكل صف عقده (انظر القسم 17)
  phone            text,                           -- بصيغة دولية بدون + (مثال 9665XXXXXXXX)، قد يكون ناقصاً ويُستكمل لاحقاً
  email            text,
  national_address text,                           -- العنوان الوطني المختصر (RRRD2929)
  role_id          uuid references public.job_roles(id) on delete set null,
  invite_token     uuid not null unique default gen_random_uuid(), -- رابط التوقيع الشخصي
  source           text not null default 'import' check (source in ('import', 'manual', 'self')),
  reminders_sent   int not null default 0,
  last_reminded_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint employees_nid_chk check (national_id ~ '^[0-9]{6,15}$')
);
-- الجنس: يحدد من يرى بيانات الموظف من مستخدمي لوحة التحكم (null: لم يُحدَّد بعد)
alter table public.employees add column if not exists gender text check (gender in ('male', 'female'));
create index if not exists employees_gender_idx on public.employees(gender);
create index if not exists employees_role_idx on public.employees(role_id);
create index if not exists employees_name_idx on public.employees using btree (full_name);

-- ---------------------------------------------------------------------
-- 5) العقود الموقعة (الأرشيف)
-- ---------------------------------------------------------------------
create table if not exists public.contracts (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id) on delete cascade,
  role_id            uuid references public.job_roles(id) on delete set null,
  template_id        uuid references public.contract_templates(id) on delete set null,
  contract_year      int  not null,
  status             text not null default 'pending_upload' check (status in ('pending_upload', 'signed')),
  -- لقطة من بيانات الموظف وقت التوقيع (للأرشفة القانونية)
  full_name          text not null,
  national_id        text not null,
  phone              text not null,
  email              text,
  national_address   text,
  approval_status    text not null default 'approved' constraint contracts_approval_status_chk check (approval_status in ('approved', 'pending')), -- pending: هوية غير مسجلة بانتظار اعتماد الإدارة
  role_name          text not null,
  folder_name        text not null,               -- مجلد التصنيف: المعلمين
  file_name          text not null,               -- اسم الملف: أحمد محمد العلي - 2026
  pdf_path           text,                        -- signed-contracts bucket
  image_path         text,
  signature_path     text,
  consent_text       text,
  template_snapshot  jsonb,
  upload_secret_hash text,
  ip_address         text,
  user_agent         text,
  signed_at          timestamptz,
  whatsapp_status    text,                        -- sent | failed | manual | skipped
  whatsapp_error     text,
  created_at         timestamptz not null default now()
);
create index if not exists contracts_employee_idx on public.contracts(employee_id);
create index if not exists contracts_year_idx on public.contracts(contract_year, status);
-- عقد موقّع واحد فقط لكل موظف في السنة
create unique index if not exists contracts_one_signed_per_year
  on public.contracts(employee_id, contract_year) where status = 'signed';

-- ---------------------------------------------------------------------
-- 6) الإعدادات (صف واحد)
-- ---------------------------------------------------------------------
create table if not exists public.app_settings (
  id                        int primary key default 1 check (id = 1),
  org_name                  text not null default 'الجمعية',
  contract_year             int  not null default extract(year from now())::int,
  allow_unregistered        boolean not null default true,   -- السماح لغير المسجلين في القائمة بالتوقيع
  strict_id_validation      boolean not null default true,   -- التحقق من صحة رقم الهوية (10 أرقام + خوارزمية التحقق)
  default_country_code      text not null default '966',
  public_base_url           text,                            -- رابط المنصة المستخدم في رسائل واتساب
  consent_text              text not null default 'أقر بأنني قرأت جميع بنود العقد وأوافق عليها',
  whatsapp_enabled          boolean not null default false,
  whatsapp_endpoint         text,
  whatsapp_token            text,
  whatsapp_auth_header      text not null default 'Authorization',
  whatsapp_token_prefix     text not null default 'Bearer ',
  whatsapp_body_format      text not null default 'json' check (whatsapp_body_format in ('json', 'form')),
  whatsapp_body_template    text not null default '{"phone":"{{phone}}","message":"{{message}}","media_url":"{{media_url}}","file_name":"{{file_name}}"}', -- رسالة مع ملف (العقد الموقع)
  whatsapp_text_endpoint    text,                                                                      -- اختياري: رابط مختلف للرسائل النصية (التذكير)
  whatsapp_text_body_template text not null default '{"phone":"{{phone}}","message":"{{message}}"}',   -- رسالة نصية فقط (التذكير)
  whatsapp_contract_message text not null default 'مرحباً {{الاسم}}، تم توقيع عقدك بنجاح لدى {{الجهة}}. مرفق نسخة العقد الموقّع: {{رابط_العقد}}',
  whatsapp_reminder_message text not null default 'مرحباً {{الاسم}}، نذكّرك بتوقيع عقدك لدى {{الجهة}} عبر الرابط التالي: {{رابط_التوقيع}}',
  updated_at                timestamptz not null default now()
);
alter table public.app_settings add column if not exists whatsapp_text_endpoint text;
alter table public.app_settings add column if not exists logo_path text;                       -- شعار الجمعية (bucket templates)
alter table public.app_settings add column if not exists logo_on_contract boolean not null default true; -- إظهار الشعار أعلى العقد
alter table public.app_settings add column if not exists whatsapp_text_body_template text not null default '{"phone":"{{phone}}","message":"{{message}}"}';
alter table public.app_settings add column if not exists contact_men text;                     -- رقم تواصل الرجال (صفحة التوقيع والرئيسية)
alter table public.app_settings add column if not exists contact_women text;                   -- رقم تواصل النساء
alter table public.app_settings add column if not exists approval_required_all boolean not null default true;  -- كل العقود تنتظر اعتماد الجمعية وتوقيعها قبل إرسالها
alter table public.app_settings add column if not exists contract_variables jsonb not null default '[]'::jsonb; -- متغيرات العقد الخاصة: [{key, value}]
alter table public.app_settings add column if not exists letterhead_enabled boolean not null default true; -- الكليشة العامة خلف كل عقود المحرر
alter table public.app_settings add column if not exists letterhead_path text;                 -- كليشة مرفوعة (bucket templates)، وإلا المضمّنة public/letterhead-1.jpg
alter table public.app_settings add column if not exists letterhead_margins jsonb;             -- مساحة رأس الكليشة وتذييلها (مم)، null: مساحة المضمّنة
alter table public.app_settings add column if not exists license_materials_url text           -- رابط المواد العلمية في استمارة الرخصة المهنية
  default 'https://quranh-my.sharepoint.com/personal/b_farhat_quranahsa_org_sa/_layouts/15/onedrive.aspx?id=%2Fpersonal%2Fb%5Ffarhat%5Fquranahsa%5Forg%5Fsa%2FDocuments%2F%D9%83%D8%AA%D8%A8%D9%8A%D8%A7%D8%AA%20%D8%AE%D9%8A%D8%B1&ga=1';
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- موقّع الجمعية الافتراضي (الطرف الأول): يُعبّأ تلقائياً عند الاعتماد ويمكن تغييره لكل عقد.
-- في جدول مستقل حتى لا تُقرأ صورة التوقيع مع الإعدادات العامة
create table if not exists public.association_signatory (
  id             int primary key default 1 check (id = 1),
  name           text not null default '',
  title          text not null default '',
  signature_path text,                       -- signed-contracts bucket
  updated_at     timestamptz not null default now()
);

-- توقيع الجمعية على كل عقد (لقطة وقت الاعتماد)
alter table public.contracts add column if not exists unregistered boolean;             -- وقّعه رقم هوية غير مسجل (null: عقد قبل هذا التحديث)
alter table public.contracts add column if not exists assoc_name text;
alter table public.contracts add column if not exists assoc_title text;
alter table public.contracts add column if not exists assoc_signature_path text;
alter table public.contracts add column if not exists assoc_stamp_path text;            -- ختم الجمعية كما طُبع على العقد
alter table public.association_signatory add column if not exists stamp_path text;       -- ختم الجمعية المحفوظ (signed-contracts bucket)
alter table public.contracts add column if not exists assoc_signed_at timestamptz;
alter table public.contracts add column if not exists assoc_signed_by uuid;
alter table public.contracts add column if not exists original_pdf_path text;           -- نسخة الموظف قبل توقيع الجمعية
alter table public.contracts add column if not exists original_image_path text;
alter table public.contracts add column if not exists signed_pdf_path text;             -- الملف قبل تحديث شكله (الكليشة والتنسيق)
alter table public.contracts add column if not exists signed_image_path text;

-- ---------------------------------------------------------------------
-- 7) سجل رسائل واتساب
-- ---------------------------------------------------------------------
create table if not exists public.whatsapp_logs (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid references public.employees(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete set null,
  kind        text not null check (kind in ('contract', 'reminder')),
  channel     text not null check (channel in ('api', 'manual')),
  status      text not null,
  response    text,
  created_at  timestamptz not null default now()
);
create index if not exists whatsapp_logs_employee_idx on public.whatsapp_logs(employee_id);

-- ---------------------------------------------------------------------
-- 8) عرض حالة التوقيع لكل موظف حسب سنة العقد الحالية
-- ---------------------------------------------------------------------
create or replace view public.employee_status
with (security_invoker = true) as
select
  e.id,
  e.full_name,
  e.national_id,
  e.phone,
  e.role_id,
  r.name        as role_name,
  r.folder_name as folder_name,
  e.invite_token,
  e.source,
  e.reminders_sent,
  e.last_reminded_at,
  e.created_at,
  c.id          as contract_id,
  c.signed_at,
  c.pdf_path,
  c.image_path,
  c.file_name,
  c.whatsapp_status,
  (c.id is not null) as is_signed,
  e.email,
  e.national_address,
  c.approval_status,
  e.gender
from public.employees e
left join public.job_roles r on r.id = e.role_id
left join public.app_settings s on s.id = 1
left join public.contracts c
  on c.employee_id = e.id
 and c.status = 'signed'
 and c.contract_year = s.contract_year;

-- ---------------------------------------------------------------------
-- 9) تحديث updated_at تلقائياً
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_employees_touch on public.employees;
create trigger trg_employees_touch before update on public.employees
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_templates_touch on public.contract_templates;
create trigger trg_templates_touch before update on public.contract_templates
  for each row execute function public.touch_updated_at();

-- نوع العقد (رجالي/نسائي) على الوظيفة يحدد جنس موظفيها تلقائياً؛ والوظيفة المشتركة (null) لا تغيّر المسجَّل
create or replace function public.employee_gender_from_role()
returns trigger language plpgsql as $$
declare g text;
begin
  if new.role_id is not null then
    select gender into g from public.job_roles where id = new.role_id;
    if g is not null then new.gender = g; end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_employees_gender on public.employees;
create trigger trg_employees_gender before insert or update of role_id, gender on public.employees
  for each row execute function public.employee_gender_from_role();

create or replace function public.role_gender_to_employees()
returns trigger language plpgsql as $$
begin
  if new.gender is not null and new.gender is distinct from old.gender then
    update public.employees set gender = new.gender where role_id = new.id and gender is distinct from new.gender;
  end if;
  return null;
end $$;

drop trigger if exists trg_roles_gender on public.job_roles;
create trigger trg_roles_gender after update of gender on public.job_roles
  for each row execute function public.role_gender_to_employees();

drop trigger if exists trg_settings_touch on public.app_settings;
create trigger trg_settings_touch before update on public.app_settings
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 12b) طلبات تعديل البيانات بعد التوقيع + رابط التعديل المباشر
-- ---------------------------------------------------------------------

create table if not exists public.edit_requests (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id) on delete cascade,
  contract_id        uuid references public.contracts(id) on delete set null,
  source             text not null default 'request' check (source in ('request', 'link')),
  status             text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  old_data           jsonb not null default '{}'::jsonb,   -- {full_name, phone, email}
  new_data           jsonb not null default '{}'::jsonb,
  employee_note      text,
  admin_note         text,
  upload_secret_hash text,                                 -- لتحديث ملف العقد من متصفح الموظف (رابط التعديل)
  created_at         timestamptz not null default now(),
  decided_at         timestamptz,
  decided_by         uuid
);
create index if not exists edit_requests_status_idx on public.edit_requests(status, created_at desc);
create index if not exists edit_requests_employee_idx on public.edit_requests(employee_id);

alter table public.employees add column if not exists edit_token uuid unique;
alter table public.employees add column if not exists edit_token_expires_at timestamptz;


-- ---------------------------------------------------------------------
-- 13) بيانات أولية: وظائف افتراضية مع قالب عقد نموذجي
-- ---------------------------------------------------------------------
-- تُضاف مرة واحدة فقط على قاعدة فارغة، ولا تمس الوظائف الموجودة (حتى لو عُدّلت أسماؤها)
with seeded as (
  insert into public.job_roles (name, folder_name, slug, sort_order)
  select v.name, v.folder_name, v.slug, v.sort_order
  from (values
    ('معلم',  'المعلمين',  'teachers',    1),
    ('مشرف',  'المشرفين',  'supervisors', 2),
    ('إداري', 'الإداريين', 'admins',      3)
  ) as v(name, folder_name, slug, sort_order)
  where not exists (select 1 from public.job_roles)
  on conflict do nothing
  returning id, name
)
insert into public.contract_templates (role_id, title, body_html)
select r.id,
       'عقد عمل — ' || r.name,
       '<h2 style="text-align:center">عقد عمل</h2>'
    || '<p>إنه في يوم {{التاريخ}} تم الاتفاق بين كل من:</p>'
    || '<p><b>الطرف الأول:</b> {{الجهة}}.</p>'
    || '<p><b>الطرف الثاني:</b> {{الاسم}}، رقم الهوية/الإقامة: {{الهوية}}، رقم الجوال: {{الجوال}}، البريد الإلكتروني: {{البريد}}.</p>'
    || '<p>على أن يعمل الطرف الثاني لدى الطرف الأول بوظيفة <b>{{الوظيفة}}</b> وفق البنود التالية:</p>'
    || '<ol><li>مدة العقد سنة واحدة تبدأ من تاريخ التوقيع.</li>'
    || '<li>يلتزم الطرف الثاني بأداء المهام المسندة إليه بأمانة وإخلاص.</li>'
    || '<li>يلتزم الطرف الثاني بأنظمة ولوائح الجمعية.</li>'
    || '<li>تسري أحكام نظام العمل فيما لم يرد به نص في هذا العقد.</li></ol>'
from seeded r
on conflict (role_id) do nothing;

-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- 14) فهارس الأداء (Indexes) لكل عمود نبحث فيه أو نرتّب حسبه
-- ---------------------------------------------------------------------
-- العقود: البحث بالموظف والسنة والحالة (صفحة التوقيع، حالة المتابعة، إعادة الإرسال)
create index if not exists contracts_emp_year_status_idx on public.contracts(employee_id, contract_year, status);
-- الأرشيف: العقود الموقعة مرتبة بالمجلد ثم اسم الملف
create index if not exists contracts_archive_idx on public.contracts(folder_name, file_name) where status = 'signed';
-- الطلبات: العقود بانتظار الاعتماد مرتبة بتاريخ التوقيع (والشارة في القائمة)
create index if not exists contracts_pending_approval_idx on public.contracts(signed_at desc)
  where status = 'signed' and approval_status = 'pending';
-- تنظيف محاولات التوقيع غير المكتملة
create index if not exists contracts_pending_upload_idx on public.contracts(created_at) where status = 'pending_upload';
-- مفاتيح خارجية (تسرّع الحذف والتحديث المتسلسل)
create index if not exists contracts_role_idx on public.contracts(role_id);
create index if not exists contracts_template_idx on public.contracts(template_id);
create index if not exists edit_requests_contract_idx on public.edit_requests(contract_id);
create index if not exists whatsapp_logs_contract_idx on public.whatsapp_logs(contract_id);
create index if not exists whatsapp_logs_created_idx on public.whatsapp_logs(created_at);
-- الموظفون: الترتيب بالاسم داخل الوظيفة، والبحث بالجوال
create index if not exists employees_role_name_idx on public.employees(role_id, full_name);
create index if not exists employees_phone_idx on public.employees(phone);
create index if not exists employees_edit_token_exp_idx on public.employees(edit_token_expires_at) where edit_token is not null;

-- البحث الجزئي بالاسم/الهوية/الجوال (ilike '%...%') يحتاج فهرس trigram؛ يُتخطى بهدوء إن لم يسمح الخادم بالإضافة
do $$
begin
  create extension if not exists pg_trgm;
exception when others then
  raise notice 'pg_trgm not available: %', sqlerrm;
end $$;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_trgm') then
    execute 'create index if not exists employees_search_trgm_idx on public.employees using gin ((full_name || '' '' || national_id || '' '' || coalesce(phone, '''') || '' '' || coalesce(email, '''')) gin_trgm_ops)';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 15) المهام في الخلفية (Background jobs): رسائل واتساب، التذكير الجماعي، التنظيف، النسخ الاحتياطي
-- ---------------------------------------------------------------------
create table if not exists public.jobs (
  id           bigserial primary key,
  kind         text not null,
  payload      jsonb not null default '{}'::jsonb,
  status       text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts     int not null default 0,
  max_attempts int not null default 5,
  run_at       timestamptz not null default now(),
  locked_at    timestamptz,
  last_error   text,
  dedupe_key   text unique,          -- يمنع تكرار نفس المهمة (مثل النسخة الاحتياطية اليومية)
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
alter table public.jobs add column if not exists priority int not null default 0; -- الأعلى أولاً: النسخ الاحتياطي ثم نسخة العقد ثم التذكير الجماعي
drop index if exists public.jobs_queue_idx;
create index if not exists jobs_queue_prio_idx on public.jobs(priority desc, run_at) where status = 'queued';
create index if not exists jobs_running_idx on public.jobs(locked_at) where status = 'running';
create index if not exists jobs_finished_idx on public.jobs(finished_at) where status in ('done', 'failed');

-- ---------------------------------------------------------------------
-- 16) طلبات التقديم على الرخصة المهنية (الاستمارة /license)
-- ---------------------------------------------------------------------
create table if not exists public.license_applications (
  id          uuid primary key,
  national_id text not null,
  full_name   text not null,
  phone       text not null,
  gender      text not null check (gender in ('male', 'female')),
  data        jsonb not null,                       -- كل خانات الاستمارة (src/lib/license.ts)
  files       jsonb not null default '{}'::jsonb,   -- مسارات المرفقات (license-files bucket)
  status      text not null default 'new' check (status in ('new', 'processing', 'done', 'rejected')),
  admin_note  text,
  decided_by  uuid,
  ip_address  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- طلب واحد مفتوح لكل هوية
create unique index if not exists license_applications_open_idx on public.license_applications(national_id)
  where status in ('new', 'processing');
create index if not exists license_applications_created_idx on public.license_applications(created_at desc);

-- قيم متغيرات العقد الخاصة بكل موظف: {"المبلغ": "3000"}
alter table public.employees add column if not exists extra jsonb not null default '{}'::jsonb;

-- جوال ثانٍ اختياري (يُقبل مع الأول عند التحقق في صفحة التوقيع)، وقبول المشرف لرقم هوية لا يجتاز خوارزمية التحقق
alter table public.employees add column if not exists phone2 text;
alter table public.employees add column if not exists id_confirmed boolean not null default false;

-- إذا صار الجوال الثاني هو الأساسي (اختاره الموظف عند التوقيع مثلاً) يبقى الأول محفوظاً مكانه.
-- عند التحديث فقط: محفّز الإدخال يغيّر القيم المستوردة (excluded) قبل دمجها
create or replace function public.employee_phones_swap()
returns trigger language plpgsql as $$
begin
  if new.phone2 = new.phone then
    new.phone2 = case when old.phone is distinct from new.phone then old.phone end;
  end if;
  return new;
end $$;

drop trigger if exists trg_employees_phones on public.employees;
create trigger trg_employees_phones before update on public.employees
  for each row when (new.phone2 is not null) execute function public.employee_phones_swap();

-- ---------------------------------------------------------------------
-- 17) أكثر من عقد للشخص الواحد: صف في employees لكل وظيفة، ورقم الهوية يجمع صفوف الشخص
-- ---------------------------------------------------------------------
-- القيد القديم (هوية واحدة = صف واحد) يُستبدل بـ: لا تتكرر الوظيفة نفسها للهوية نفسها
do $$
declare c text;
begin
  for c in
    select con.conname from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attname = 'national_id'
     where con.conrelid = 'public.employees'::regclass and con.contype = 'u' and con.conkey = array[a.attnum]
  loop
    execute format('alter table public.employees drop constraint %I', c);
  end loop;
end $$;
create unique index if not exists employees_nid_role_idx on public.employees(national_id, role_id);

-- صف جديد لهوية مسجلة: تُكمَّل بياناته الناقصة من صفها الموجود
create or replace function public.employee_person_fill()
returns trigger language plpgsql as $$
declare p public.employees;
begin
  if tg_op = 'UPDATE' then
    -- تصحيح رقم الهوية لا يدمج شخصين بالخطأ (العمق أكبر من 1: مزامنة صفوف الشخص نفسه)
    if new.national_id is distinct from old.national_id and pg_trigger_depth() = 1
       and exists (select 1 from public.employees where national_id = new.national_id and id <> new.id) then
      raise exception 'national_id already registered' using errcode = 'unique_violation';
    end if;
    return new;
  end if;
  select * into p from public.employees where national_id = new.national_id order by created_at, id limit 1;
  if found then
    if new.role_id is null then
      raise exception 'national_id already registered' using errcode = 'unique_violation';
    end if;
    new.full_name := coalesce(nullif(new.full_name, ''), p.full_name);
    new.phone := coalesce(new.phone, p.phone);
    new.email := coalesce(new.email, p.email);
    new.national_address := coalesce(new.national_address, p.national_address);
    new.gender := coalesce(new.gender, p.gender);
    new.phone2 := nullif(coalesce(new.phone2, p.phone2), new.phone);
    new.id_confirmed := new.id_confirmed or p.id_confirmed;
  end if;
  return new;
end $$;

drop trigger if exists trg_employees_fill on public.employees;
create trigger trg_employees_fill before insert or update of national_id on public.employees
  for each row execute function public.employee_person_fill();

-- بيانات الشخص (الاسم والهوية والتواصل) واحدة في كل صفوفه. العقود الموقّعة لا تتغير
create or replace function public.employee_person_sync()
returns trigger language plpgsql as $$
declare nid text := case when tg_op = 'UPDATE' then old.national_id else new.national_id end;
begin
  update public.employees e
     set national_id = new.national_id, full_name = new.full_name, phone = new.phone, email = new.email,
         national_address = new.national_address, phone2 = new.phone2, id_confirmed = new.id_confirmed
   where e.national_id in (nid, new.national_id) and e.id <> new.id
     and (e.national_id, e.full_name, e.phone, e.email, e.national_address, e.phone2, e.id_confirmed)
         is distinct from (new.national_id, new.full_name, new.phone, new.email, new.national_address, new.phone2, new.id_confirmed);
  -- الجنس يتبع نوع الوظيفة إن كانت رجالية أو نسائية
  if new.gender is not null then
    update public.employees e set gender = new.gender
     where e.national_id = new.national_id and e.id <> new.id and e.gender is distinct from new.gender
       and not exists (select 1 from public.job_roles r where r.id = e.role_id and r.gender <> new.gender);
  end if;
  return null;
end $$;

drop trigger if exists trg_employees_sync on public.employees;
create trigger trg_employees_sync
  after insert or update of national_id, full_name, phone, email, national_address, phone2, id_confirmed, gender, role_id on public.employees
  for each row execute function public.employee_person_sync();

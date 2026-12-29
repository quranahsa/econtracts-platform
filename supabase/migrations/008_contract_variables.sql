-- 008: متغيرات العقد الخاصة التي تضيفها الإدارة [{key, value}]
-- على CranL يُطبَّق تلقائياً من src/lib/db/schema.sql — هذا الملف لمن يستخدم Supabase فقط
alter table public.app_settings add column if not exists contract_variables jsonb not null default '[]'::jsonb;

notify pgrst, 'reload schema';

-- 013: قيم متغيرات العقد الخاصة بكل موظف
-- على CranL يُطبَّق تلقائياً من src/lib/db/schema.sql — هذا الملف لمن يستخدم Supabase فقط
alter table public.employees add column if not exists extra jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';

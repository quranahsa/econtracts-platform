-- 009: قسم الرجال/النساء للموظفين ونوع العقد للوظائف
-- على CranL يُطبَّق تلقائياً من src/lib/db/schema.sql (مع المشغّلات والعرض employee_status) — هذا الملف لمن يستخدم Supabase فقط
alter table public.employees add column if not exists gender text check (gender in ('male', 'female'));
alter table public.job_roles add column if not exists gender text check (gender in ('male', 'female'));

notify pgrst, 'reload schema';

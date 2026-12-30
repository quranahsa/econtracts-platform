-- 014: جوال ثانٍ، وقبول المشرف لرقم هوية لا يجتاز التحقق
-- على CranL يُطبَّق تلقائياً من src/lib/db/schema.sql — هذا الملف لمن يستخدم Supabase فقط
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

notify pgrst, 'reload schema';

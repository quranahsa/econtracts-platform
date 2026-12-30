-- يُطبَّق تلقائياً عند إقلاع المنصة (src/lib/db/schema.sql، القسم 17)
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

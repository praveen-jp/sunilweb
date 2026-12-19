-- Sunil Stickering & Digitals — Migration 006
-- CRITICAL SECURITY FIX: Physically separate Admin (Owner) and Staff accounts.
--
-- Fixes these loopholes:
--   1. Previously, public.admin_users had `role default 'owner'`, so running
--      `insert into public.admin_users (user_id) values ('STAFF-UUID')`
--      silently granted FULL ADMIN / OWNER privileges to staff!
--   2. Previously, staff and owners shared the same table (public.admin_users).
--   3. Previously, public.is_sunil_admin() returned true for staff too.
--   4. Previously, staff could forge audit_logs.actor_id on insert.
--
-- New architecture:
--   - public.admin_users  -> OWNERS / ADMINS ONLY (role locked to 'owner', NO default)
--   - public.staff_users  -> SHOP STAFF ONLY (walk-in work & daily money flow only)
--   - Mutual exclusion triggers prevent ANY user_id from existing in both tables.
--   - public.is_sunil_admin() now strictly equals public.is_sunil_owner().
--   - public.is_sunil_staff() checks ONLY active public.staff_users rows.
--   - public.is_sunil_shop_member() = is_sunil_owner() OR is_sunil_staff().
--
-- Run in Supabase SQL Editor after migrations 002, 003, 004, and 005.

-- 1. Create dedicated public.staff_users table (completely separate from admin_users)
create table if not exists public.staff_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  is_active boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists staff_users_set_updated_at on public.staff_users;
create trigger staff_users_set_updated_at
before update on public.staff_users
for each row execute function public.set_updated_at();

alter table public.staff_users enable row level security;

-- 2. Move any existing role='staff' rows OUT of public.admin_users into public.staff_users
insert into public.staff_users (user_id, display_name, is_active, created_at)
select
  a.user_id,
  coalesce(nullif(trim(a.display_name), ''), 'Staff'),
  coalesce(a.is_active, true),
  a.created_at
from public.admin_users a
where a.role = 'staff'
on conflict (user_id) do update set
  display_name = case when excluded.display_name <> '' then excluded.display_name else public.staff_users.display_name end,
  is_active = excluded.is_active;

delete from public.admin_users where role = 'staff';

-- 3. Lock down public.admin_users so ONLY explicit owners can ever exist in it
--    Dropping the default prevents bare `insert into public.admin_users (user_id) values (...)`
--    from silently granting owner privileges!
alter table public.admin_users alter column role drop default;

alter table public.admin_users drop constraint if exists admin_users_role_check;
alter table public.admin_users drop constraint if exists admin_users_owner_only_check;
alter table public.admin_users
  add constraint admin_users_owner_only_check check (role = 'owner');

-- 4. Mutual-exclusion triggers: no auth user UUID may ever exist in BOTH tables
create or replace function public.prevent_staff_in_admin_users()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.staff_users where user_id = new.user_id) then
    raise exception 'Security rule: this user UUID is registered in public.staff_users. Remove them from staff_users before granting owner access.';
  end if;
  return new;
end;
$$;

drop trigger if exists admin_users_no_staff_overlap on public.admin_users;
create trigger admin_users_no_staff_overlap
before insert or update on public.admin_users
for each row execute function public.prevent_staff_in_admin_users();

create or replace function public.prevent_admin_in_staff_users()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.admin_users where user_id = new.user_id) then
    raise exception 'Security rule: this user UUID is registered in public.admin_users (Owner). Owners and Staff must be in separate tables.';
  end if;
  return new;
end;
$$;

drop trigger if exists staff_users_no_admin_overlap on public.staff_users;
create trigger staff_users_no_admin_overlap
before insert or update on public.staff_users
for each row execute function public.prevent_admin_in_staff_users();

-- 5. Hardened, strictly separated authorization functions (fail-closed)
create or replace function public.is_sunil_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.admin_users a
      where a.user_id = (select auth.uid())
        and a.is_active = true
        and a.role = 'owner'
    )
    and not exists (
      select 1 from public.staff_users s
      where s.user_id = (select auth.uid())
    );
$$;

create or replace function public.is_sunil_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.staff_users s
      where s.user_id = (select auth.uid())
        and s.is_active = true
    )
    and not exists (
      select 1 from public.admin_users a
      where a.user_id = (select auth.uid())
    );
$$;

create or replace function public.is_sunil_shop_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_sunil_owner() or public.is_sunil_staff();
$$;

-- CRITICAL DEFENSE-IN-DEPTH:
-- Any legacy policy calling is_sunil_admin() now strictly means OWNER ONLY!
create or replace function public.is_sunil_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_sunil_owner();
$$;

revoke all on function public.is_sunil_owner() from public, anon;
grant execute on function public.is_sunil_owner() to authenticated;

revoke all on function public.is_sunil_staff() from public, anon;
grant execute on function public.is_sunil_staff() to authenticated;

revoke all on function public.is_sunil_shop_member() from public, anon;
grant execute on function public.is_sunil_shop_member() to authenticated;

revoke all on function public.is_sunil_admin() from public, anon;
grant execute on function public.is_sunil_admin() to authenticated;

-- 6. Strict RLS on public.admin_users (staff get ZERO visibility into admin_users)
drop policy if exists "Admins can read admin allow-list" on public.admin_users;
drop policy if exists "Owners can manage admin allow-list" on public.admin_users;
drop policy if exists "Owners read admin_users" on public.admin_users;
drop policy if exists "Owners manage admin_users" on public.admin_users;

create policy "Owners read admin_users"
on public.admin_users for select to authenticated
using (public.is_sunil_owner());

create policy "Owners manage admin_users"
on public.admin_users for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

-- 7. Strict RLS on public.staff_users (staff read ONLY their own row; only owners write)
drop policy if exists "Staff read own row or owners read all" on public.staff_users;
drop policy if exists "Owners manage staff_users" on public.staff_users;

create policy "Staff read own row or owners read all"
on public.staff_users for select to authenticated
using (user_id = (select auth.uid()) or public.is_sunil_owner());

create policy "Owners manage staff_users"
on public.staff_users for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

-- 8. Shop-floor tables explicitly grant ONLY minimal Staff Desk permissions via is_sunil_shop_member()
-- work_entries: staff can select/insert/update active jobs; ONLY owner can delete/cancel
drop policy if exists "Admins select work_entries" on public.work_entries;
drop policy if exists "Admins insert work_entries" on public.work_entries;
drop policy if exists "Admins update work_entries" on public.work_entries;
drop policy if exists "Owners delete work_entries" on public.work_entries;

create policy "Shop members select work_entries"
on public.work_entries for select to authenticated
using (public.is_sunil_shop_member());

create policy "Shop members insert work_entries"
on public.work_entries for insert to authenticated
with check (public.is_sunil_shop_member());

create policy "Shop members update work_entries"
on public.work_entries for update to authenticated
using (public.is_sunil_shop_member())
with check (public.is_sunil_shop_member());

create policy "Owners delete work_entries"
on public.work_entries for delete to authenticated
using (public.is_sunil_owner());

-- customers: staff can select/insert/update; ONLY owner can delete
drop policy if exists "Admins select customers" on public.customers;
drop policy if exists "Admins insert customers" on public.customers;
drop policy if exists "Admins update customers" on public.customers;
drop policy if exists "Owners delete customers" on public.customers;

create policy "Shop members select customers"
on public.customers for select to authenticated
using (public.is_sunil_shop_member());

create policy "Shop members insert customers"
on public.customers for insert to authenticated
with check (public.is_sunil_shop_member());

create policy "Shop members update customers"
on public.customers for update to authenticated
using (public.is_sunil_shop_member())
with check (public.is_sunil_shop_member());

create policy "Owners delete customers"
on public.customers for delete to authenticated
using (public.is_sunil_owner());

-- work_attachments: staff can select/insert; ONLY owner can update/delete
drop policy if exists "Admins select work_attachments" on public.work_attachments;
drop policy if exists "Admins insert work_attachments" on public.work_attachments;
drop policy if exists "Owners update work_attachments" on public.work_attachments;
drop policy if exists "Owners delete work_attachments" on public.work_attachments;

create policy "Shop members select work_attachments"
on public.work_attachments for select to authenticated
using (public.is_sunil_shop_member());

create policy "Shop members insert work_attachments"
on public.work_attachments for insert to authenticated
with check (public.is_sunil_shop_member());

create policy "Owners update work_attachments"
on public.work_attachments for update to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

create policy "Owners delete work_attachments"
on public.work_attachments for delete to authenticated
using (public.is_sunil_owner());

-- suppliers & inventory_items: read-only for staff; full write strictly owner-only
drop policy if exists "Admins select suppliers" on public.suppliers;
drop policy if exists "Owners manage suppliers" on public.suppliers;

create policy "Shop members select suppliers"
on public.suppliers for select to authenticated
using (public.is_sunil_shop_member());

create policy "Owners manage suppliers"
on public.suppliers for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins select inventory_items" on public.inventory_items;
drop policy if exists "Owners manage inventory_items" on public.inventory_items;

create policy "Shop members select inventory_items"
on public.inventory_items for select to authenticated
using (public.is_sunil_shop_member());

create policy "Owners manage inventory_items"
on public.inventory_items for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

-- payments & expenses: read for shop members; writes ONLY via audited RPCs; reversals/deletes owner-only
drop policy if exists "Admins read payments" on public.payments;
create policy "Shop members read payments"
on public.payments for select to authenticated
using (public.is_sunil_shop_member());

drop policy if exists "Admins read expenses" on public.expenses;
create policy "Shop members read expenses"
on public.expenses for select to authenticated
using (public.is_sunil_shop_member());

-- audit_logs: prevent actor_id spoofing + allow shop members to append own audit events; ONLY owner can read
create or replace function public.enforce_audit_log_actor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.actor_id := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists audit_logs_enforce_actor on public.audit_logs;
create trigger audit_logs_enforce_actor
before insert on public.audit_logs
for each row execute function public.enforce_audit_log_actor();

drop policy if exists "Admins insert audit_logs" on public.audit_logs;
create policy "Shop members insert audit_logs"
on public.audit_logs for insert to authenticated
with check (public.is_sunil_shop_member() and (actor_id is null or actor_id = (select auth.uid())));

drop policy if exists "Owners read audit_logs" on public.audit_logs;
create policy "Owners read audit_logs"
on public.audit_logs for select to authenticated
using (public.is_sunil_owner());

-- Storage: shop-files read/upload for shop members; update/delete strictly owner-only
drop policy if exists "Admins read shop files" on storage.objects;
drop policy if exists "Admins upload shop files" on storage.objects;
create policy "Shop members read shop files"
on storage.objects for select to authenticated
using (bucket_id = 'shop-files' and public.is_sunil_shop_member());

create policy "Shop members upload shop files"
on storage.objects for insert to authenticated
with check (bucket_id = 'shop-files' and public.is_sunil_shop_member());

-- 9. Update staff-allowed RPCs to check is_sunil_shop_member()
--    (refunds & supplier purchase payoffs remain strictly is_sunil_owner()!)
create or replace function public.rpc_record_payment(
  p_work_id uuid,
  p_customer_id uuid,
  p_entry_type text,
  p_amount numeric,
  p_payment_method text,
  p_payment_date date,
  p_reference_note text default ''
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
  v_customer_id uuid := p_customer_id;
begin
  if not public.is_sunil_shop_member() then
    raise exception 'Access denied: active owner or staff account required';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be greater than zero';
  end if;
  if p_entry_type not in ('advance', 'final_payment', 'walk_in_sale', 'other_income', 'refund') then
    raise exception 'Invalid payment entry type';
  end if;
  if p_entry_type = 'refund' and not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can record customer refunds';
  end if;

  if p_work_id is not null and v_customer_id is null then
    select customer_id into v_customer_id from public.work_entries where id = p_work_id;
  end if;

  insert into public.payments (
    work_id, customer_id, entry_type, amount, payment_method, payment_date, reference_note, created_by
  ) values (
    p_work_id, v_customer_id, p_entry_type, round(p_amount, 2), p_payment_method, coalesce(p_payment_date, public.ist_today()), coalesce(p_reference_note, ''), auth.uid()
  )
  returning * into v_payment;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'payment', v_payment.id::text, 'record_' || p_entry_type, jsonb_build_object(
    'receipt_ref', v_payment.receipt_ref,
    'amount', v_payment.amount,
    'method', v_payment.payment_method,
    'work_id', v_payment.work_id
  ));

  return v_payment;
end;
$$;

create or replace function public.rpc_record_expense(
  p_category text,
  p_amount numeric,
  p_payment_method text,
  p_expense_date date,
  p_description text,
  p_supplier_id uuid default null,
  p_purchase_id uuid default null,
  p_work_id uuid default null,
  p_attachment_path text default null
)
returns public.expenses
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expense public.expenses;
begin
  if not public.is_sunil_shop_member() then
    raise exception 'Access denied: active owner or staff account required';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be greater than zero';
  end if;
  if p_category = 'reversal' then
    raise exception 'Use rpc_reverse_expense for reversals';
  end if;
  if p_purchase_id is not null and not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can record purchase invoice payments';
  end if;

  insert into public.expenses (
    category, supplier_id, purchase_id, work_id, amount, payment_method, expense_date, description, attachment_path, created_by
  ) values (
    p_category, p_supplier_id, p_purchase_id, p_work_id, round(p_amount, 2), p_payment_method, coalesce(p_expense_date, public.ist_today()), trim(p_description), p_attachment_path, auth.uid()
  )
  returning * into v_expense;

  if p_purchase_id is not null then
    update public.purchases
    set amount_paid = least(total_amount, amount_paid + round(p_amount, 2))
    where id = p_purchase_id;
  end if;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'expense', v_expense.id::text, 'record_expense', jsonb_build_object(
    'expense_ref', v_expense.expense_ref,
    'category', v_expense.category,
    'amount', v_expense.amount,
    'purchase_id', p_purchase_id
  ));

  return v_expense;
end;
$$;

revoke all on function public.rpc_record_payment(uuid, uuid, text, numeric, text, date, text) from public, anon;
grant execute on function public.rpc_record_payment(uuid, uuid, text, numeric, text, date, text) to authenticated;

revoke all on function public.rpc_record_expense(text, numeric, text, date, text, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.rpc_record_expense(text, numeric, text, date, text, uuid, uuid, uuid, text) to authenticated;

-- 10. Reference SQL for adding accounts (DO NOT mix these up!):
-- Add an OWNER / ADMIN account:
--   insert into public.admin_users (user_id, display_name, role, is_active)
--   values ('OWNER-AUTH-UUID', 'Shop Owner', 'owner', true);
--
-- Add a SHOP STAFF account (NO admin access):
--   insert into public.staff_users (user_id, display_name, is_active)
--   values ('STAFF-AUTH-UUID', 'Staff Name', true);

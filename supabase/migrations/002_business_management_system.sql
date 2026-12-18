-- Sunil Stickering & Digitals — Business Management System Migration
-- Additive, non-destructive migration preserving all existing tables, data, and public website integration.
-- Run in Supabase SQL Editor after supabase/schema.sql.

create extension if not exists pgcrypto;

-- 1. Extend admin_users with role & active flag (additive, preserves existing admin rows as 'owner')
alter table public.admin_users
  add column if not exists display_name text,
  add column if not exists role text not null default 'owner',
  add column if not exists is_active boolean not null default true;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'admin_users_role_check'
      and conrelid = 'public.admin_users'::regclass
  ) then
    alter table public.admin_users
      add constraint admin_users_role_check check (role in ('owner', 'staff'));
  end if;
end $$;

create or replace function public.is_sunil_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admin_users
    where user_id = (select auth.uid())
      and is_active = true
  );
$$;

create or replace function public.is_sunil_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admin_users
    where user_id = (select auth.uid())
      and is_active = true
      and role = 'owner'
  );
$$;

revoke all on function public.is_sunil_admin() from public;
grant execute on function public.is_sunil_admin() to authenticated;
revoke all on function public.is_sunil_owner() from public;
grant execute on function public.is_sunil_owner() to authenticated;

drop policy if exists "Owners can manage admin allow-list" on public.admin_users;
create policy "Owners can manage admin allow-list"
on public.admin_users for all
to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

-- Helper: Current IST date
create or replace function public.ist_today()
returns date
language sql
stable
as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

-- 2. Sequences for clean human-readable references
create sequence if not exists public.work_ref_seq start 1;
create sequence if not exists public.receipt_ref_seq start 1;
create sequence if not exists public.expense_ref_seq start 1;
create sequence if not exists public.purchase_ref_seq start 1;
create sequence if not exists public.enquiry_ref_seq start 1;

-- 3. Customers directory
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  whatsapp text,
  email text,
  business_name text,
  address text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists customers_phone_idx on public.customers (phone);
create index if not exists customers_name_idx on public.customers (name);

drop trigger if exists customers_set_updated_at on public.customers;
create trigger customers_set_updated_at
before update on public.customers
for each row execute function public.set_updated_at();

-- 4. Suppliers directory (created before inventory/purchases)
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  contact_person text,
  phone text,
  email text,
  address text,
  gstin text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists suppliers_set_updated_at on public.suppliers;
create trigger suppliers_set_updated_at
before update on public.suppliers
for each row execute function public.set_updated_at();

-- 5. Enquiries (Website, WhatsApp, Phone, Walk-in)
create table if not exists public.enquiries (
  id uuid primary key default gen_random_uuid(),
  enquiry_ref text not null unique default ('ENQ-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || lpad(nextval('public.enquiry_ref_seq')::text, 4, '0')),
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text not null,
  customer_phone text,
  customer_email text,
  source text not null default 'whatsapp' check (source in ('website', 'whatsapp', 'phone', 'walk_in', 'other')),
  product_id uuid references public.products(id) on delete set null,
  subject text not null,
  message text not null default '',
  status text not null default 'new' check (status in ('new', 'reviewed', 'accepted', 'converted', 'closed')),
  converted_work_id uuid,
  reviewed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists enquiries_set_updated_at on public.enquiries;
create trigger enquiries_set_updated_at
before update on public.enquiries
for each row execute function public.set_updated_at();

-- 6. Shop Work Register
create table if not exists public.work_entries (
  id uuid primary key default gen_random_uuid(),
  work_ref text not null unique default ('SSD-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || lpad(nextval('public.work_ref_seq')::text, 4, '0')),
  customer_id uuid not null references public.customers(id) on delete restrict,
  enquiry_id uuid references public.enquiries(id) on delete set null,
  source text not null default 'walk_in' check (source in ('walk_in', 'whatsapp', 'phone', 'website', 'other')),
  work_category text not null check (work_category in (
    'ID cards',
    'Number plates',
    'Stickering',
    'Vinyl printing',
    'Acrylic cutting',
    'CO2 laser cutting',
    'LED boards',
    'Sign boards',
    'Steel letters',
    'Gift articles',
    'Other printing and fabrication'
  )),
  title text not null,
  description text not null default '',
  quantity numeric(10,2) not null default 1 check (quantity > 0),
  unit text not null default 'pcs',
  specifications text not null default '',
  required_materials_note text not null default '',
  agreed_amount numeric(12,2) not null default 0 check (agreed_amount >= 0),
  date_received date not null default public.ist_today(),
  expected_completion_date date,
  actual_delivery_date date,
  status text not null default 'received' check (status in (
    'received',
    'pending',
    'started',
    'in_progress',
    'waiting_materials',
    'waiting_customer',
    'completed',
    'ready_for_delivery',
    'delivered',
    'on_hold',
    'cancelled'
  )),
  notes text not null default '',
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'enquiries_converted_work_fk'
      and conrelid = 'public.enquiries'::regclass
  ) then
    alter table public.enquiries
      add constraint enquiries_converted_work_fk
      foreign key (converted_work_id) references public.work_entries(id) on delete set null;
  end if;
end $$;

create index if not exists work_entries_status_idx on public.work_entries (status);
create index if not exists work_entries_date_received_idx on public.work_entries (date_received desc);
create index if not exists work_entries_customer_idx on public.work_entries (customer_id);

drop trigger if exists work_entries_set_updated_at on public.work_entries;
create trigger work_entries_set_updated_at
before update on public.work_entries
for each row execute function public.set_updated_at();

create table if not exists public.work_attachments (
  id uuid primary key default gen_random_uuid(),
  work_id uuid not null references public.work_entries(id) on delete cascade,
  storage_path text not null,
  file_name text not null,
  file_type text,
  uploaded_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

-- 7. Materials & Inventory
create table if not exists public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  sku text unique,
  name text not null,
  category text not null check (category in (
    'Vinyl rolls',
    'Sticker sheets',
    'Acrylic sheets',
    'LED modules',
    'Electrical components',
    'Steel',
    'PVC ID card material',
    'Paper',
    'Ink',
    'Packaging materials',
    'Other'
  )),
  unit text not null default 'pcs',
  current_qty numeric(12,3) not null default 0 check (current_qty >= 0),
  reserved_qty numeric(12,3) not null default 0 check (reserved_qty >= 0),
  min_stock_qty numeric(12,3) not null default 0 check (min_stock_qty >= 0),
  last_unit_cost numeric(12,2) not null default 0 check (last_unit_cost >= 0),
  default_supplier_id uuid references public.suppliers(id) on delete set null,
  notes text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists inventory_items_set_updated_at on public.inventory_items;
create trigger inventory_items_set_updated_at
before update on public.inventory_items
for each row execute function public.set_updated_at();

-- 8. Purchases & Purchase Line Items
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  purchase_ref text not null unique default ('PUR-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || lpad(nextval('public.purchase_ref_seq')::text, 4, '0')),
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  invoice_no text,
  purchase_date date not null default public.ist_today(),
  total_amount numeric(12,2) not null default 0 check (total_amount >= 0),
  amount_paid numeric(12,2) not null default 0 check (amount_paid >= 0),
  status text not null default 'ordered' check (status in ('ordered', 'received', 'cancelled')),
  attachment_path text,
  notes text not null default '',
  received_at timestamptz,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists purchases_set_updated_at on public.purchases;
create trigger purchases_set_updated_at
before update on public.purchases
for each row execute function public.set_updated_at();

create table if not exists public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id) on delete cascade,
  material_id uuid not null references public.inventory_items(id) on delete restrict,
  qty numeric(12,3) not null check (qty > 0),
  unit_cost numeric(12,2) not null check (unit_cost >= 0),
  line_total numeric(12,2) generated always as (round(qty * unit_cost, 2)) stored
);

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  material_id uuid not null references public.inventory_items(id) on delete restrict,
  movement_type text not null check (movement_type in ('received', 'used', 'wasted', 'adjusted', 'reserved', 'released')),
  qty_delta numeric(12,3) not null,
  unit_cost numeric(12,2),
  work_id uuid references public.work_entries(id) on delete set null,
  purchase_id uuid references public.purchases(id) on delete set null,
  notes text not null default '',
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists inventory_movements_material_idx on public.inventory_movements (material_id, created_at desc);
create index if not exists inventory_movements_work_idx on public.inventory_movements (work_id);

-- 9. Auditable Financial Ledgers (Payments / Collections & Expenses / Supplier Payments)
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  receipt_ref text not null unique default ('RCP-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || lpad(nextval('public.receipt_ref_seq')::text, 4, '0')),
  work_id uuid references public.work_entries(id) on delete restrict,
  customer_id uuid references public.customers(id) on delete restrict,
  entry_type text not null check (entry_type in ('advance', 'final_payment', 'walk_in_sale', 'other_income', 'refund', 'reversal')),
  amount numeric(12,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('cash', 'upi', 'bank_transfer', 'other')),
  payment_date date not null default public.ist_today(),
  reference_note text not null default '',
  reversal_of_id uuid references public.payments(id) on delete restrict,
  is_reversed boolean not null default false,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists payments_date_idx on public.payments (payment_date desc);
create index if not exists payments_work_idx on public.payments (work_id);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  expense_ref text not null unique default ('EXP-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || lpad(nextval('public.expense_ref_seq')::text, 4, '0')),
  category text not null check (category in (
    'material',
    'electricity',
    'rent',
    'labour',
    'transport',
    'maintenance',
    'supplier_payment',
    'miscellaneous',
    'reversal'
  )),
  supplier_id uuid references public.suppliers(id) on delete restrict,
  purchase_id uuid references public.purchases(id) on delete restrict,
  work_id uuid references public.work_entries(id) on delete set null,
  amount numeric(12,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('cash', 'upi', 'bank_transfer', 'other')),
  expense_date date not null default public.ist_today(),
  description text not null,
  attachment_path text,
  reversal_of_id uuid references public.expenses(id) on delete restrict,
  is_reversed boolean not null default false,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists expenses_date_idx on public.expenses (expense_date desc);
create index if not exists expenses_supplier_idx on public.expenses (supplier_id);

-- 10. Daily Closing & Checklists
create table if not exists public.daily_closings (
  id uuid primary key default gen_random_uuid(),
  closing_date date not null unique default public.ist_today(),
  opening_cash numeric(12,2) not null default 0,
  expected_cash numeric(12,2) not null default 0,
  actual_cash numeric(12,2) not null default 0,
  expected_upi numeric(12,2) not null default 0,
  actual_upi numeric(12,2) not null default 0,
  expected_bank numeric(12,2) not null default 0,
  actual_bank numeric(12,2) not null default 0,
  opening_checklist jsonb not null default '{}'::jsonb,
  closing_checklist jsonb not null default '{}'::jsonb,
  notes text not null default '',
  is_closed boolean not null default false,
  closed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists daily_closings_set_updated_at on public.daily_closings;
create trigger daily_closings_set_updated_at
before update on public.daily_closings
for each row execute function public.set_updated_at();

-- 11. Reminders
create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  reminder_type text not null default 'general' check (reminder_type in ('work_due', 'customer_followup', 'supplier_due', 'low_stock', 'general')),
  due_date date not null default public.ist_today(),
  work_id uuid references public.work_entries(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete cascade,
  material_id uuid references public.inventory_items(id) on delete cascade,
  is_completed boolean not null default false,
  completed_at timestamptz,
  notes text not null default '',
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

-- 12. Website Management CMS extensions
create table if not exists public.website_gallery (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  caption text not null default '',
  image_url text not null,
  alt_text text not null default '',
  category_slug text,
  display_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists website_gallery_set_updated_at on public.website_gallery;
create trigger website_gallery_set_updated_at
before update on public.website_gallery
for each row execute function public.set_updated_at();

create table if not exists public.website_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  is_public boolean not null default true,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

drop trigger if exists website_settings_set_updated_at on public.website_settings;
create trigger website_settings_set_updated_at
before update on public.website_settings
for each row execute function public.set_updated_at();

-- Seed default public settings safely without overwriting existing values
insert into public.website_settings (key, value, is_public) values
  ('business_profile', '{"name":"Sunil Stickering & Digitals","phones":["+91 99498 94891","+91 99637 21431","+91 73822 66225"],"whatsapp":"919949894891","email":"sunilstickering@gmail.com","address":"Opp Max Care Sai Tirumala Super Speciality Hospital, Arundelpet, Narasaraopeta, Andhra Pradesh 522601","hours":"Monday - Saturday, 9:00 AM - 8:00 PM","google_listing_url":"https://share.google/499Ie1ZfndIezamiZ"}'::jsonb, true),
  ('services_list', '[{"name":"Stickering & Vinyl Printing","slug":"stickering","summary":"Vehicle, shop glass, wall branding and custom sticker cutting."},{"name":"CO2 Laser Cutting & Acrylic","slug":"laser","summary":"Precision acrylic cutting, engraving, name plates and display pieces."},{"name":"LED & Sign Boards","slug":"signage","summary":"Illuminated LED boards, shop signage and steel letters."},{"name":"PVC ID Cards & Gifts","slug":"printing","summary":"School/office ID cards, custom frames, keychains and keepsakes."}]'::jsonb, true),
  ('seo_settings', '{"meta_title":"Sunil Stickering & Digitals | Narasaraopet","meta_description":"Sunil Stickering & Digitals in Arundelpet, Narasaraopet. Custom acrylic work, CO2 laser cutting, LED sign boards, PVC ID cards, number plates and stickering.","canonical_url":"https://sunildigitals.vercel.app/","default_locale":"en-IN","supported_locales":["en-IN","te-IN"]}'::jsonb, true)
on conflict (key) do nothing;

-- 13. Audit History
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null default auth.uid(),
  entity_type text not null,
  entity_id text not null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);

-- 14. Financial & Profitability Summary View (Zero double-counting, security_invoker = true)
create or replace view public.work_financial_summary
with (security_invoker = true) as
with payment_totals as (
  select
    p.work_id,
    coalesce(sum(case when p.entry_type = 'advance' and not p.is_reversed then p.amount else 0 end), 0) as advance_collected,
    coalesce(sum(case
      when p.entry_type in ('advance', 'final_payment', 'walk_in_sale', 'other_income') then p.amount
      when p.entry_type in ('refund', 'reversal') then -p.amount
      else 0
    end), 0) as total_collected
  from public.payments p
  where p.work_id is not null
  group by p.work_id
),
material_totals as (
  select
    m.work_id,
    coalesce(sum(
      case when m.movement_type in ('used', 'wasted')
      then abs(m.qty_delta) * coalesce(m.unit_cost, i.last_unit_cost, 0)
      else 0 end
    ), 0) as material_cost
  from public.inventory_movements m
  join public.inventory_items i on i.id = m.material_id
  where m.work_id is not null
  group by m.work_id
),
expense_totals as (
  select
    e.work_id,
    coalesce(sum(
      case when e.category <> 'reversal' and not e.is_reversed
      then e.amount
      else 0 end
    ), 0) as direct_expense_cost
  from public.expenses e
  where e.work_id is not null
  group by e.work_id
)
select
  w.id,
  w.work_ref,
  w.customer_id,
  c.name as customer_name,
  c.phone as customer_phone,
  w.enquiry_id,
  w.source,
  w.work_category,
  w.title,
  w.description,
  w.quantity,
  w.unit,
  w.specifications,
  w.required_materials_note,
  w.agreed_amount,
  coalesce(pt.advance_collected, 0)::numeric(12,2) as advance_collected,
  coalesce(pt.total_collected, 0)::numeric(12,2) as total_collected,
  greatest(0, w.agreed_amount - coalesce(pt.total_collected, 0))::numeric(12,2) as balance_due,
  coalesce(mt.material_cost, 0)::numeric(12,2) as material_cost,
  coalesce(et.direct_expense_cost, 0)::numeric(12,2) as direct_expense_cost,
  (w.agreed_amount - coalesce(mt.material_cost, 0) - coalesce(et.direct_expense_cost, 0))::numeric(12,2) as estimated_profit,
  w.date_received,
  w.expected_completion_date,
  w.actual_delivery_date,
  w.status,
  w.notes,
  w.created_at,
  w.updated_at
from public.work_entries w
join public.customers c on c.id = w.customer_id
left join payment_totals pt on pt.work_id = w.id
left join material_totals mt on mt.work_id = w.id
left join expense_totals et on et.work_id = w.id;

-- 15. Transactional RPC Functions (Atomic Financial & Inventory Operations)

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
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be greater than zero';
  end if;
  if p_entry_type not in ('advance', 'final_payment', 'walk_in_sale', 'other_income', 'refund') then
    raise exception 'Invalid payment entry type';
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

create or replace function public.rpc_reverse_payment(
  p_payment_id uuid,
  p_reason text
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_orig public.payments;
  v_reversal public.payments;
begin
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;

  select * into v_orig from public.payments where id = p_payment_id for update;
  if not found then
    raise exception 'Payment record not found';
  end if;
  if v_orig.entry_type = 'reversal' or v_orig.is_reversed then
    raise exception 'Payment has already been reversed';
  end if;

  update public.payments set is_reversed = true where id = v_orig.id;

  insert into public.payments (
    work_id, customer_id, entry_type, amount, payment_method, payment_date, reference_note, reversal_of_id, created_by
  ) values (
    v_orig.work_id,
    v_orig.customer_id,
    'reversal',
    v_orig.amount,
    v_orig.payment_method,
    public.ist_today(),
    'Reversal of ' || v_orig.receipt_ref || case when coalesce(trim(p_reason), '') <> '' then ': ' || trim(p_reason) else '' end,
    v_orig.id,
    auth.uid()
  )
  returning * into v_reversal;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'payment', v_orig.id::text, 'reverse_payment', jsonb_build_object(
    'original_ref', v_orig.receipt_ref,
    'reversal_ref', v_reversal.receipt_ref,
    'amount', v_orig.amount,
    'reason', coalesce(p_reason, '')
  ));

  return v_reversal;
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
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be greater than zero';
  end if;
  if p_category = 'reversal' then
    raise exception 'Use rpc_reverse_expense for reversals';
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

create or replace function public.rpc_reverse_expense(
  p_expense_id uuid,
  p_reason text
)
returns public.expenses
language plpgsql
security definer
set search_path = public
as $$
declare
  v_orig public.expenses;
  v_reversal public.expenses;
begin
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;

  select * into v_orig from public.expenses where id = p_expense_id for update;
  if not found then
    raise exception 'Expense record not found';
  end if;
  if v_orig.category = 'reversal' or v_orig.is_reversed then
    raise exception 'Expense has already been reversed';
  end if;

  update public.expenses set is_reversed = true where id = v_orig.id;

  insert into public.expenses (
    category, supplier_id, purchase_id, work_id, amount, payment_method, expense_date, description, reversal_of_id, created_by
  ) values (
    'reversal',
    v_orig.supplier_id,
    v_orig.purchase_id,
    v_orig.work_id,
    v_orig.amount,
    v_orig.payment_method,
    public.ist_today(),
    'Reversal of ' || v_orig.expense_ref || case when coalesce(trim(p_reason), '') <> '' then ': ' || trim(p_reason) else '' end,
    v_orig.id,
    auth.uid()
  )
  returning * into v_reversal;

  if v_orig.purchase_id is not null then
    update public.purchases
    set amount_paid = greatest(0, amount_paid - v_orig.amount)
    where id = v_orig.purchase_id;
  end if;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'expense', v_orig.id::text, 'reverse_expense', jsonb_build_object(
    'original_ref', v_orig.expense_ref,
    'reversal_ref', v_reversal.expense_ref,
    'amount', v_orig.amount,
    'reason', coalesce(p_reason, '')
  ));

  return v_reversal;
end;
$$;

create or replace function public.rpc_log_material_movement(
  p_material_id uuid,
  p_movement_type text,
  p_qty numeric,
  p_unit_cost numeric default null,
  p_work_id uuid default null,
  p_notes text default ''
)
returns public.inventory_movements
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.inventory_items;
  v_delta numeric;
  v_movement public.inventory_movements;
begin
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;
  if p_qty is null or p_qty = 0 then
    raise exception 'Quantity must be non-zero';
  end if;

  select * into v_item from public.inventory_items where id = p_material_id for update;
  if not found then
    raise exception 'Material not found';
  end if;

  if p_movement_type = 'received' then
    v_delta := abs(p_qty);
    update public.inventory_items
    set current_qty = current_qty + v_delta,
        last_unit_cost = coalesce(p_unit_cost, last_unit_cost)
    where id = p_material_id;
  elsif p_movement_type in ('used', 'wasted') then
    v_delta := -abs(p_qty);
    if v_item.current_qty + v_delta < 0 then
      raise exception 'Insufficient stock for % (available: % %)', v_item.name, v_item.current_qty, v_item.unit;
    end if;
    update public.inventory_items
    set current_qty = current_qty + v_delta
    where id = p_material_id;
  elsif p_movement_type = 'adjusted' then
    v_delta := p_qty;
    if v_item.current_qty + v_delta < 0 then
      raise exception 'Stock adjustment cannot reduce quantity below zero';
    end if;
    update public.inventory_items
    set current_qty = current_qty + v_delta
    where id = p_material_id;
  elsif p_movement_type = 'reserved' then
    v_delta := abs(p_qty);
    if (v_item.current_qty - v_item.reserved_qty) < v_delta then
      raise exception 'Insufficient unreserved stock to reserve';
    end if;
    update public.inventory_items
    set reserved_qty = reserved_qty + v_delta
    where id = p_material_id;
  elsif p_movement_type = 'released' then
    v_delta := -least(abs(p_qty), v_item.reserved_qty);
    update public.inventory_items
    set reserved_qty = greatest(0, reserved_qty + v_delta)
    where id = p_material_id;
  else
    raise exception 'Invalid movement type';
  end if;

  insert into public.inventory_movements (
    material_id, movement_type, qty_delta, unit_cost, work_id, notes, created_by
  ) values (
    p_material_id, p_movement_type, v_delta, coalesce(p_unit_cost, v_item.last_unit_cost), p_work_id, coalesce(p_notes, ''), auth.uid()
  )
  returning * into v_movement;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'inventory', p_material_id::text, 'stock_' || p_movement_type, jsonb_build_object(
    'material', v_item.name,
    'qty_delta', v_delta,
    'work_id', p_work_id
  ));

  return v_movement;
end;
$$;

create or replace function public.rpc_receive_purchase(
  p_purchase_id uuid,
  p_paid_now numeric default 0,
  p_payment_method text default 'cash'
)
returns public.purchases
language plpgsql
security definer
set search_path = public
as $$
declare
  v_purchase public.purchases;
  v_item record;
begin
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;

  select * into v_purchase from public.purchases where id = p_purchase_id for update;
  if not found then
    raise exception 'Purchase record not found';
  end if;
  if v_purchase.status = 'received' then
    raise exception 'Purchase has already been received into inventory';
  end if;
  if v_purchase.status = 'cancelled' then
    raise exception 'Cancelled purchase cannot be received';
  end if;

  for v_item in
    select pi.*, ii.name as material_name
    from public.purchase_items pi
    join public.inventory_items ii on ii.id = pi.material_id
    where pi.purchase_id = p_purchase_id
  loop
    update public.inventory_items
    set current_qty = current_qty + v_item.qty,
        last_unit_cost = v_item.unit_cost,
        default_supplier_id = coalesce(default_supplier_id, v_purchase.supplier_id)
    where id = v_item.material_id;

    insert into public.inventory_movements (
      material_id, movement_type, qty_delta, unit_cost, purchase_id, notes, created_by
    ) values (
      v_item.material_id, 'received', v_item.qty, v_item.unit_cost, p_purchase_id,
      'Received via ' || v_purchase.purchase_ref, auth.uid()
    );
  end loop;

  update public.purchases
  set status = 'received',
      received_at = now()
  where id = p_purchase_id
  returning * into v_purchase;

  if coalesce(p_paid_now, 0) > 0 then
    perform public.rpc_record_expense(
      'supplier_payment',
      p_paid_now,
      coalesce(p_payment_method, 'cash'),
      public.ist_today(),
      'Payment on receiving ' || v_purchase.purchase_ref,
      v_purchase.supplier_id,
      p_purchase_id,
      null,
      null
    );
    select * into v_purchase from public.purchases where id = p_purchase_id;
  end if;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'purchase', p_purchase_id::text, 'receive_purchase', jsonb_build_object(
    'purchase_ref', v_purchase.purchase_ref,
    'total_amount', v_purchase.total_amount,
    'paid_now', coalesce(p_paid_now, 0)
  ));

  return v_purchase;
end;
$$;

create or replace function public.rpc_convert_enquiry_to_work(
  p_enquiry_id uuid,
  p_work_category text,
  p_title text,
  p_agreed_amount numeric default 0,
  p_expected_completion_date date default null,
  p_specifications text default ''
)
returns public.work_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enq public.enquiries;
  v_customer_id uuid;
  v_work public.work_entries;
begin
  if not public.is_sunil_admin() then
    raise exception 'Access denied: admin privileges required';
  end if;

  select * into v_enq from public.enquiries where id = p_enquiry_id for update;
  if not found then
    raise exception 'Enquiry not found';
  end if;
  if v_enq.converted_work_id is not null then
    raise exception 'Enquiry has already been converted to a work entry';
  end if;

  v_customer_id := v_enq.customer_id;
  if v_customer_id is null and coalesce(trim(v_enq.customer_phone), '') <> '' then
    select id into v_customer_id
    from public.customers
    where phone = trim(v_enq.customer_phone)
    limit 1;
  end if;

  if v_customer_id is null then
    insert into public.customers (name, phone, whatsapp, email)
    values (v_enq.customer_name, nullif(trim(v_enq.customer_phone), ''), nullif(trim(v_enq.customer_phone), ''), nullif(trim(v_enq.customer_email), ''))
    returning id into v_customer_id;
  end if;

  insert into public.work_entries (
    customer_id, enquiry_id, source, work_category, title, description, specifications, agreed_amount, expected_completion_date, status, created_by
  ) values (
    v_customer_id,
    v_enq.id,
    v_enq.source,
    p_work_category,
    coalesce(nullif(trim(p_title), ''), v_enq.subject),
    v_enq.message,
    coalesce(p_specifications, ''),
    coalesce(p_agreed_amount, 0),
    p_expected_completion_date,
    'received',
    auth.uid()
  )
  returning * into v_work;

  update public.enquiries
  set customer_id = v_customer_id,
      status = 'converted',
      converted_work_id = v_work.id,
      reviewed_by = auth.uid()
  where id = v_enq.id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'enquiry', v_enq.id::text, 'convert_to_work', jsonb_build_object(
    'enquiry_ref', v_enq.enquiry_ref,
    'work_id', v_work.id,
    'work_ref', v_work.work_ref
  ));

  return v_work;
end;
$$;

revoke all on function public.rpc_record_payment(uuid, uuid, text, numeric, text, date, text) from public;
grant execute on function public.rpc_record_payment(uuid, uuid, text, numeric, text, date, text) to authenticated;

revoke all on function public.rpc_reverse_payment(uuid, text) from public;
grant execute on function public.rpc_reverse_payment(uuid, text) to authenticated;

revoke all on function public.rpc_record_expense(text, numeric, text, date, text, uuid, uuid, uuid, text) from public;
grant execute on function public.rpc_record_expense(text, numeric, text, date, text, uuid, uuid, uuid, text) to authenticated;

revoke all on function public.rpc_reverse_expense(uuid, text) from public;
grant execute on function public.rpc_reverse_expense(uuid, text) to authenticated;

revoke all on function public.rpc_log_material_movement(uuid, text, numeric, numeric, uuid, text) from public;
grant execute on function public.rpc_log_material_movement(uuid, text, numeric, numeric, uuid, text) to authenticated;

revoke all on function public.rpc_receive_purchase(uuid, numeric, text) from public;
grant execute on function public.rpc_receive_purchase(uuid, numeric, text) to authenticated;

revoke all on function public.rpc_convert_enquiry_to_work(uuid, text, text, numeric, date, text) from public;
grant execute on function public.rpc_convert_enquiry_to_work(uuid, text, text, numeric, date, text) to authenticated;

-- 16. Row Level Security (RLS)
alter table public.customers enable row level security;
alter table public.suppliers enable row level security;
alter table public.enquiries enable row level security;
alter table public.work_entries enable row level security;
alter table public.work_attachments enable row level security;
alter table public.inventory_items enable row level security;
alter table public.purchases enable row level security;
alter table public.purchase_items enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.payments enable row level security;
alter table public.expenses enable row level security;
alter table public.daily_closings enable row level security;
alter table public.reminders enable row level security;
alter table public.website_gallery enable row level security;
alter table public.website_settings enable row level security;
alter table public.audit_logs enable row level security;

-- Shop management tables: admin-only full access (financial & movement tables block silent deletes)
drop policy if exists "Admins manage customers" on public.customers;
create policy "Admins manage customers" on public.customers for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage suppliers" on public.suppliers;
create policy "Admins manage suppliers" on public.suppliers for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage enquiries" on public.enquiries;
create policy "Admins manage enquiries" on public.enquiries for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage work_entries" on public.work_entries;
create policy "Admins manage work_entries" on public.work_entries for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage work_attachments" on public.work_attachments;
create policy "Admins manage work_attachments" on public.work_attachments for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage inventory_items" on public.inventory_items;
create policy "Admins manage inventory_items" on public.inventory_items for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage purchases" on public.purchases;
create policy "Admins manage purchases" on public.purchases for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage purchase_items" on public.purchase_items;
create policy "Admins manage purchase_items" on public.purchase_items for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins read inventory_movements" on public.inventory_movements;
create policy "Admins read inventory_movements" on public.inventory_movements for select to authenticated using (public.is_sunil_admin());

drop policy if exists "Admins read payments" on public.payments;
create policy "Admins read payments" on public.payments for select to authenticated using (public.is_sunil_admin());

drop policy if exists "Admins read expenses" on public.expenses;
create policy "Admins read expenses" on public.expenses for select to authenticated using (public.is_sunil_admin());

drop policy if exists "Admins manage daily_closings" on public.daily_closings;
create policy "Admins manage daily_closings" on public.daily_closings for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins manage reminders" on public.reminders;
create policy "Admins manage reminders" on public.reminders for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Admins read audit_logs" on public.audit_logs;
create policy "Admins read audit_logs" on public.audit_logs for select to authenticated using (public.is_sunil_admin());

drop policy if exists "Admins insert audit_logs" on public.audit_logs;
create policy "Admins insert audit_logs" on public.audit_logs for insert to authenticated with check (public.is_sunil_admin());

-- Website management tables: public read for active gallery & public settings; admin write
drop policy if exists "Public read active gallery" on public.website_gallery;
create policy "Public read active gallery" on public.website_gallery for select to anon, authenticated using (is_active = true);

drop policy if exists "Admins manage gallery" on public.website_gallery;
create policy "Admins manage gallery" on public.website_gallery for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

drop policy if exists "Public read public settings" on public.website_settings;
create policy "Public read public settings" on public.website_settings for select to anon, authenticated using (is_public = true);

drop policy if exists "Admins manage settings" on public.website_settings;
create policy "Admins manage settings" on public.website_settings for all to authenticated using (public.is_sunil_admin()) with check (public.is_sunil_admin());

-- 17. Private Storage bucket for shop attachments (work files, purchase invoices, expense receipts)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shop-files', 'shop-files', false, 10485760, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Admins read shop files" on storage.objects;
create policy "Admins read shop files"
on storage.objects for select
to authenticated
using (bucket_id = 'shop-files' and public.is_sunil_admin());

drop policy if exists "Admins upload shop files" on storage.objects;
create policy "Admins upload shop files"
on storage.objects for insert
to authenticated
with check (bucket_id = 'shop-files' and public.is_sunil_admin());

drop policy if exists "Admins update shop files" on storage.objects;
create policy "Admins update shop files"
on storage.objects for update
to authenticated
using (bucket_id = 'shop-files' and public.is_sunil_admin())
with check (bucket_id = 'shop-files' and public.is_sunil_admin());

drop policy if exists "Admins delete shop files" on storage.objects;
create policy "Admins delete shop files"
on storage.objects for delete
to authenticated
using (bucket_id = 'shop-files' and public.is_sunil_admin());

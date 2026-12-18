-- Sunil Stickering & Digitals — Migration 003
-- Strict owner vs. worker (staff) RBAC, owner-only work deletion & cancellation.
-- Additive and non-destructive. Run in Supabase SQL Editor after 002_business_management_system.sql.
--
-- Role Matrix:
--   owner (Admin): Full access including permanent work deletion, cancellation, refunds, reversals,
--                  inventory, purchases, enquiries, daily closing, reminders, website CMS, and staff access.
--   staff (Worker): Add & edit active walk-in/shop work entries, add/find customers, and record
--                   daily money flow (collections & expenses) only. Cannot delete or cancel work,
--                   cannot issue refunds or reversals, and cannot edit website/admin/stock settings.

-- 1. Helper notes:
--    public.is_sunil_admin() -> active 'owner' OR active 'staff'
--    public.is_sunil_owner() -> active 'owner' ONLY

-- 2. Trigger: prevent non-owner (staff/worker) from cancelling or un-cancelling work entries via API
create or replace function public.enforce_work_entry_role_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Allow trusted postgres/service-role contexts (e.g. migrations) where auth.uid() is null
  if auth.uid() is null then
    return new;
  end if;

  if not public.is_sunil_owner() then
    if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
      raise exception 'Access denied: only the shop owner can cancel work entries';
    end if;
    if old.status = 'cancelled' then
      raise exception 'Access denied: only the shop owner can modify cancelled work entries';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists work_entries_enforce_role_rules on public.work_entries;
create trigger work_entries_enforce_role_rules
before update on public.work_entries
for each row execute function public.enforce_work_entry_role_rules();

-- Also prevent workers from inserting an already-cancelled work entry
create or replace function public.enforce_work_entry_insert_role_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if not public.is_sunil_owner() and new.status = 'cancelled' then
    raise exception 'Access denied: only the shop owner can create cancelled work entries';
  end if;
  return new;
end;
$$;

drop trigger if exists work_entries_enforce_insert_role_rules on public.work_entries;
create trigger work_entries_enforce_insert_role_rules
before insert on public.work_entries
for each row execute function public.enforce_work_entry_insert_role_rules();

-- 3. RLS: work_entries — staff can select/insert/update; ONLY owner can delete
drop policy if exists "Admins manage work_entries" on public.work_entries;
drop policy if exists "Admins select work_entries" on public.work_entries;
drop policy if exists "Admins insert work_entries" on public.work_entries;
drop policy if exists "Admins update work_entries" on public.work_entries;
drop policy if exists "Owners delete work_entries" on public.work_entries;

create policy "Admins select work_entries"
on public.work_entries for select to authenticated
using (public.is_sunil_admin());

create policy "Admins insert work_entries"
on public.work_entries for insert to authenticated
with check (public.is_sunil_admin());

create policy "Admins update work_entries"
on public.work_entries for update to authenticated
using (public.is_sunil_admin())
with check (public.is_sunil_admin());

create policy "Owners delete work_entries"
on public.work_entries for delete to authenticated
using (public.is_sunil_owner());

-- 4. RLS: customers — staff can select/insert/update (for walk-in work); ONLY owner can delete
drop policy if exists "Admins manage customers" on public.customers;
drop policy if exists "Admins select customers" on public.customers;
drop policy if exists "Admins insert customers" on public.customers;
drop policy if exists "Admins update customers" on public.customers;
drop policy if exists "Owners delete customers" on public.customers;

create policy "Admins select customers"
on public.customers for select to authenticated
using (public.is_sunil_admin());

create policy "Admins insert customers"
on public.customers for insert to authenticated
with check (public.is_sunil_admin());

create policy "Admins update customers"
on public.customers for update to authenticated
using (public.is_sunil_admin())
with check (public.is_sunil_admin());

create policy "Owners delete customers"
on public.customers for delete to authenticated
using (public.is_sunil_owner());

-- 5. RLS: work_attachments — staff can read/upload; ONLY owner can update/delete
drop policy if exists "Admins manage work_attachments" on public.work_attachments;
drop policy if exists "Admins select work_attachments" on public.work_attachments;
drop policy if exists "Admins insert work_attachments" on public.work_attachments;
drop policy if exists "Owners update work_attachments" on public.work_attachments;
drop policy if exists "Owners delete work_attachments" on public.work_attachments;

create policy "Admins select work_attachments"
on public.work_attachments for select to authenticated
using (public.is_sunil_admin());

create policy "Admins insert work_attachments"
on public.work_attachments for insert to authenticated
with check (public.is_sunil_admin());

create policy "Owners update work_attachments"
on public.work_attachments for update to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

create policy "Owners delete work_attachments"
on public.work_attachments for delete to authenticated
using (public.is_sunil_owner());

-- 6. RLS: read-only reference tables for staff (required by work_financial_summary view & expense form)
drop policy if exists "Admins manage suppliers" on public.suppliers;
drop policy if exists "Admins select suppliers" on public.suppliers;
drop policy if exists "Owners manage suppliers" on public.suppliers;
create policy "Admins select suppliers"
on public.suppliers for select to authenticated
using (public.is_sunil_admin());
create policy "Owners manage suppliers"
on public.suppliers for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage inventory_items" on public.inventory_items;
drop policy if exists "Admins select inventory_items" on public.inventory_items;
drop policy if exists "Owners manage inventory_items" on public.inventory_items;
create policy "Admins select inventory_items"
on public.inventory_items for select to authenticated
using (public.is_sunil_admin());
create policy "Owners manage inventory_items"
on public.inventory_items for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

-- 7. RLS: owner-only operational & website CMS tables (workers cannot edit or delete)
drop policy if exists "Admins manage enquiries" on public.enquiries;
drop policy if exists "Owners manage enquiries" on public.enquiries;
create policy "Owners manage enquiries"
on public.enquiries for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage purchases" on public.purchases;
drop policy if exists "Owners manage purchases" on public.purchases;
create policy "Owners manage purchases"
on public.purchases for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage purchase_items" on public.purchase_items;
drop policy if exists "Owners manage purchase_items" on public.purchase_items;
create policy "Owners manage purchase_items"
on public.purchase_items for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage daily_closings" on public.daily_closings;
drop policy if exists "Owners manage daily_closings" on public.daily_closings;
create policy "Owners manage daily_closings"
on public.daily_closings for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage reminders" on public.reminders;
drop policy if exists "Owners manage reminders" on public.reminders;
create policy "Owners manage reminders"
on public.reminders for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins read audit_logs" on public.audit_logs;
drop policy if exists "Owners read audit_logs" on public.audit_logs;
create policy "Owners read audit_logs"
on public.audit_logs for select to authenticated
using (public.is_sunil_owner());

drop policy if exists "Admins manage gallery" on public.website_gallery;
drop policy if exists "Owners manage gallery" on public.website_gallery;
create policy "Owners manage gallery"
on public.website_gallery for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage settings" on public.website_settings;
drop policy if exists "Owners manage settings" on public.website_settings;
create policy "Owners manage settings"
on public.website_settings for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage categories" on public.categories;
drop policy if exists "Owners manage categories" on public.categories;
create policy "Owners manage categories"
on public.categories for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

drop policy if exists "Admins manage all products" on public.products;
drop policy if exists "Owners manage all products" on public.products;
create policy "Owners manage all products"
on public.products for all to authenticated
using (public.is_sunil_owner())
with check (public.is_sunil_owner());

-- 8. Storage RLS: workers can upload/read private shop-files (expense bills); only owner can update/delete
drop policy if exists "Admins update shop files" on storage.objects;
drop policy if exists "Owners update shop files" on storage.objects;
create policy "Owners update shop files"
on storage.objects for update to authenticated
using (bucket_id = 'shop-files' and public.is_sunil_owner())
with check (bucket_id = 'shop-files' and public.is_sunil_owner());

drop policy if exists "Admins delete shop files" on storage.objects;
drop policy if exists "Owners delete shop files" on storage.objects;
create policy "Owners delete shop files"
on storage.objects for delete to authenticated
using (bucket_id = 'shop-files' and public.is_sunil_owner());

-- Public product images: strictly owner-only write/delete
drop policy if exists "Admins upload product images" on storage.objects;
drop policy if exists "Owners upload product images" on storage.objects;
create policy "Owners upload product images"
on storage.objects for insert to authenticated
with check (bucket_id = 'product-images' and public.is_sunil_owner());

drop policy if exists "Admins update product images" on storage.objects;
drop policy if exists "Owners update product images" on storage.objects;
create policy "Owners update product images"
on storage.objects for update to authenticated
using (bucket_id = 'product-images' and public.is_sunil_owner())
with check (bucket_id = 'product-images' and public.is_sunil_owner());

drop policy if exists "Admins delete product images" on storage.objects;
drop policy if exists "Owners delete product images" on storage.objects;
create policy "Owners delete product images"
on storage.objects for delete to authenticated
using (bucket_id = 'product-images' and public.is_sunil_owner());

-- 9. Restrict rpc_record_payment: staff can record collections; ONLY owner can record refunds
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
    raise exception 'Access denied: admin or staff privileges required';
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

-- 10. Restrict rpc_record_expense: prevent staff from attaching expenses to supplier purchase orders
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
    raise exception 'Access denied: admin or staff privileges required';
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

-- 11. Restrict payment & expense reversals strictly to owners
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
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can reverse recorded payments';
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
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can reverse recorded expenses';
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

-- 12. Restrict inventory movement, purchase receiving, and enquiry conversion strictly to owners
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
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can adjust inventory stock';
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
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can receive supplier purchases';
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
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can convert website enquiries';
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

-- 13. Atomic Owner-Only Work Cancellation RPC (preserves financial & audit history)
create or replace function public.rpc_cancel_work_entry(
  p_work_id uuid,
  p_reason text default ''
)
returns public.work_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_work public.work_entries;
  v_note text;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can cancel work entries';
  end if;

  select * into v_work from public.work_entries where id = p_work_id for update;
  if not found then
    raise exception 'Work entry not found';
  end if;
  if v_work.status = 'cancelled' then
    return v_work;
  end if;

  v_note := trim(coalesce(v_work.notes, ''));
  if coalesce(trim(p_reason), '') <> '' then
    v_note := case when v_note = '' then '' else v_note || E'\n' end
      || 'Cancelled on ' || to_char(public.ist_today(), 'DD-MM-YYYY') || ': ' || trim(p_reason);
  end if;

  update public.work_entries
  set status = 'cancelled',
      notes = v_note
  where id = p_work_id
  returning * into v_work;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'work', v_work.id::text, 'cancel_work', jsonb_build_object(
    'work_ref', v_work.work_ref,
    'title', v_work.title,
    'reason', coalesce(trim(p_reason), '')
  ));

  return v_work;
end;
$$;

-- 14. Atomic Owner-Only Permanent Work Deletion RPC
-- Protects financial integrity: blocks deletion if active (non-reversed) payments exist.
create or replace function public.rpc_delete_work_entry(
  p_work_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_work public.work_entries;
  v_active_payments integer;
  v_deleted_paths text[];
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can permanently delete work entries';
  end if;

  select * into v_work from public.work_entries where id = p_work_id for update;
  if not found then
    raise exception 'Work entry not found';
  end if;

  select count(*) into v_active_payments
  from public.payments
  where work_id = p_work_id
    and not is_reversed
    and entry_type <> 'reversal';

  if v_active_payments > 0 then
    raise exception 'Cannot permanently delete % because % active payment(s) are linked. Reverse those payments first or cancel the work instead.', v_work.work_ref, v_active_payments;
  end if;

  -- Preserve historical references on reversed payments, stock movements, and direct expenses before unlinking
  update public.payments
  set work_id = null,
      reference_note = trim(coalesce(reference_note, '') || ' [Deleted work ' || v_work.work_ref || ']')
  where work_id = p_work_id;

  update public.inventory_movements
  set work_id = null,
      notes = trim(coalesce(notes, '') || ' [Deleted work ' || v_work.work_ref || ']')
  where work_id = p_work_id;

  update public.expenses
  set work_id = null,
      description = trim(coalesce(description, '') || ' [Deleted work ' || v_work.work_ref || ']')
  where work_id = p_work_id;

  update public.enquiries
  set converted_work_id = null,
      status = case when status = 'converted' then 'reviewed' else status end
  where converted_work_id = p_work_id;

  select coalesce(array_agg(storage_path), array[]::text[])
  into v_deleted_paths
  from public.work_attachments
  where work_id = p_work_id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'work', v_work.id::text, 'delete_work', jsonb_build_object(
    'work_ref', v_work.work_ref,
    'title', v_work.title,
    'customer_id', v_work.customer_id,
    'agreed_amount', v_work.agreed_amount,
    'status', v_work.status,
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.work_entries where id = p_work_id;

  return jsonb_build_object(
    'deleted', true,
    'work_ref', v_work.work_ref,
    'attachment_paths', to_jsonb(v_deleted_paths)
  );
end;
$$;

revoke all on function public.rpc_cancel_work_entry(uuid, text) from public;
grant execute on function public.rpc_cancel_work_entry(uuid, text) to authenticated;

revoke all on function public.rpc_delete_work_entry(uuid, text) from public;
grant execute on function public.rpc_delete_work_entry(uuid, text) to authenticated;

-- Sunil Stickering & Digitals — Migration 004
-- Owner-only delete RPCs for cleaning up entered/test data + extra privacy hardening.
-- Run in Supabase SQL Editor after 002_business_management_system.sql and 003_work_deletion_and_staff_role.sql.
-- Strictly enforces public.is_sunil_owner() server-side on EVERY delete operation.

-- 1. Extra privacy: ensure staff can only read their own row in admin_users (cannot list other accounts)
drop policy if exists "Admins can read admin allow-list" on public.admin_users;
create policy "Admins can read admin allow-list"
on public.admin_users for select to authenticated
using (user_id = (select auth.uid()) or public.is_sunil_owner());

-- 2. Prevent direct table DELETE on financial/movement ledgers even for owners (force audited RPCs)
drop policy if exists "Owners delete payments" on public.payments;
drop policy if exists "Owners delete expenses" on public.expenses;
drop policy if exists "Owners delete inventory_movements" on public.inventory_movements;

-- 3. Owner-only Delete Payment RPC (handles linked reversals cleanly + logs snapshot)
create or replace function public.rpc_delete_payment(
  p_payment_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay public.payments;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can delete payment entries';
  end if;

  select * into v_pay from public.payments where id = p_payment_id for update;
  if not found then
    raise exception 'Payment record not found';
  end if;

  -- If this row is a reversal, unmark the original payment
  if v_pay.reversal_of_id is not null then
    update public.payments set is_reversed = false where id = v_pay.reversal_of_id;
  end if;

  -- Remove any child reversal pointing to this payment so FK restrict is satisfied
  delete from public.payments where reversal_of_id = p_payment_id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'payment', v_pay.id::text, 'delete_payment', jsonb_build_object(
    'receipt_ref', v_pay.receipt_ref,
    'entry_type', v_pay.entry_type,
    'amount', v_pay.amount,
    'method', v_pay.payment_method,
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.payments where id = p_payment_id;

  return jsonb_build_object('deleted', true, 'receipt_ref', v_pay.receipt_ref);
end;
$$;

-- 4. Owner-only Delete Expense RPC (restores purchase paid amount + returns attachment path)
create or replace function public.rpc_delete_expense(
  p_expense_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exp public.expenses;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can delete expense entries';
  end if;

  select * into v_exp from public.expenses where id = p_expense_id for update;
  if not found then
    raise exception 'Expense record not found';
  end if;

  if v_exp.reversal_of_id is not null then
    update public.expenses set is_reversed = false where id = v_exp.reversal_of_id;
  end if;

  delete from public.expenses where reversal_of_id = p_expense_id;

  if v_exp.purchase_id is not null and v_exp.category <> 'reversal' and not v_exp.is_reversed then
    update public.purchases
    set amount_paid = greatest(0, amount_paid - v_exp.amount)
    where id = v_exp.purchase_id;
  end if;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'expense', v_exp.id::text, 'delete_expense', jsonb_build_object(
    'expense_ref', v_exp.expense_ref,
    'category', v_exp.category,
    'amount', v_exp.amount,
    'description', v_exp.description,
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.expenses where id = p_expense_id;

  return jsonb_build_object(
    'deleted', true,
    'expense_ref', v_exp.expense_ref,
    'attachment_path', v_exp.attachment_path
  );
end;
$$;

-- 5. Owner-only Delete Customer RPC (safe check against linked work/payments)
create or replace function public.rpc_delete_customer(
  p_customer_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cust public.customers;
  v_work_count integer;
  v_pay_count integer;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can delete customers';
  end if;

  select * into v_cust from public.customers where id = p_customer_id for update;
  if not found then
    raise exception 'Customer not found';
  end if;

  select count(*) into v_work_count from public.work_entries where customer_id = p_customer_id;
  if v_work_count > 0 then
    raise exception 'Cannot delete % because % work entr(ies) are linked. Delete those work entries first.', v_cust.name, v_work_count;
  end if;

  select count(*) into v_pay_count from public.payments where customer_id = p_customer_id;
  if v_pay_count > 0 then
    raise exception 'Cannot delete % because % payment record(s) are linked. Delete those payments first.', v_cust.name, v_pay_count;
  end if;

  update public.enquiries set customer_id = null where customer_id = p_customer_id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'customer', v_cust.id::text, 'delete_customer', jsonb_build_object(
    'name', v_cust.name,
    'phone', coalesce(v_cust.phone, ''),
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.customers where id = p_customer_id;

  return jsonb_build_object('deleted', true, 'name', v_cust.name);
end;
$$;

-- 6. Owner-only Delete Purchase RPC (rolls back received stock + unlinks expenses)
create or replace function public.rpc_delete_purchase(
  p_purchase_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pur public.purchases;
  v_mv record;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can delete purchases';
  end if;

  select * into v_pur from public.purchases where id = p_purchase_id for update;
  if not found then
    raise exception 'Purchase not found';
  end if;

  -- Roll back inventory quantities added by this purchase
  for v_mv in
    select material_id, qty_delta from public.inventory_movements where purchase_id = p_purchase_id
  loop
    update public.inventory_items
    set current_qty = greatest(0, current_qty - v_mv.qty_delta)
    where id = v_mv.material_id;
  end loop;

  delete from public.inventory_movements where purchase_id = p_purchase_id;

  update public.expenses
  set purchase_id = null,
      description = trim(coalesce(description, '') || ' [Deleted purchase ' || v_pur.purchase_ref || ']')
  where purchase_id = p_purchase_id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'purchase', v_pur.id::text, 'delete_purchase', jsonb_build_object(
    'purchase_ref', v_pur.purchase_ref,
    'total_amount', v_pur.total_amount,
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.purchases where id = p_purchase_id;

  return jsonb_build_object(
    'deleted', true,
    'purchase_ref', v_pur.purchase_ref,
    'attachment_path', v_pur.attachment_path
  );
end;
$$;

-- 7. Owner-only Delete Material RPC (blocked if purchase_items reference it)
create or replace function public.rpc_delete_material(
  p_material_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mat public.inventory_items;
  v_pi_count integer;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can delete materials';
  end if;

  select * into v_mat from public.inventory_items where id = p_material_id for update;
  if not found then
    raise exception 'Material not found';
  end if;

  select count(*) into v_pi_count from public.purchase_items where material_id = p_material_id;
  if v_pi_count > 0 then
    raise exception 'Cannot delete % because % purchase record(s) use it. Delete those purchases first.', v_mat.name, v_pi_count;
  end if;

  delete from public.inventory_movements where material_id = p_material_id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'inventory', v_mat.id::text, 'delete_material', jsonb_build_object(
    'name', v_mat.name,
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.inventory_items where id = p_material_id;

  return jsonb_build_object('deleted', true, 'name', v_mat.name);
end;
$$;

-- 8. Owner-only Delete Supplier RPC (blocked if purchases or expenses link to it)
create or replace function public.rpc_delete_supplier(
  p_supplier_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_supp public.suppliers;
  v_p_count integer;
  v_e_count integer;
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can delete suppliers';
  end if;

  select * into v_supp from public.suppliers where id = p_supplier_id for update;
  if not found then
    raise exception 'Supplier not found';
  end if;

  select count(*) into v_p_count from public.purchases where supplier_id = p_supplier_id;
  if v_p_count > 0 then
    raise exception 'Cannot delete % because % purchase(s) are linked. Delete those purchases first.', v_supp.name, v_p_count;
  end if;

  select count(*) into v_e_count from public.expenses where supplier_id = p_supplier_id;
  if v_e_count > 0 then
    raise exception 'Cannot delete % because % expense(s) are linked. Delete those expenses first.', v_supp.name, v_e_count;
  end if;

  update public.inventory_items set default_supplier_id = null where default_supplier_id = p_supplier_id;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'supplier', v_supp.id::text, 'delete_supplier', jsonb_build_object(
    'name', v_supp.name,
    'reason', coalesce(trim(p_reason), '')
  ));

  delete from public.suppliers where id = p_supplier_id;

  return jsonb_build_object('deleted', true, 'name', v_supp.name);
end;
$$;

-- 9. Owner-only Clear Entered Shop Test Data RPC
-- Wipes operational shop records entered during testing while PRESERVING admin_users,
-- public catalogue (products/categories/gallery), website settings, and audit_logs.
create or replace function public.rpc_clear_test_shop_data(
  p_confirm text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_paths text[];
begin
  if not public.is_sunil_owner() then
    raise exception 'Access denied: only the shop owner can clear test data';
  end if;
  if coalesce(trim(p_confirm), '') <> 'DELETE' then
    raise exception 'Confirmation text must be exactly DELETE';
  end if;

  select coalesce(array_agg(p), array[]::text[]) into v_paths
  from (
    select storage_path as p from public.work_attachments where storage_path is not null
    union all
    select attachment_path as p from public.expenses where attachment_path is not null
    union all
    select attachment_path as p from public.purchases where attachment_path is not null
  ) files;

  delete from public.payments;
  delete from public.expenses;
  delete from public.inventory_movements;
  delete from public.work_attachments;
  delete from public.purchase_items;
  delete from public.purchases;
  delete from public.reminders;
  delete from public.daily_closings;
  delete from public.enquiries;
  delete from public.work_entries;
  delete from public.inventory_items;
  delete from public.customers;
  delete from public.suppliers;

  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (auth.uid(), 'system', 'shop_data', 'clear_test_shop_data', jsonb_build_object(
    'note', 'Owner cleared entered shop/testing records; preserved accounts, website CMS, and settings',
    'removed_file_count', coalesce(array_length(v_paths, 1), 0)
  ));

  return jsonb_build_object(
    'cleared', true,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

-- Lock down execute privileges strictly to authenticated (each RPC enforces owner role internally)
revoke all on function public.rpc_delete_payment(uuid, text) from public;
grant execute on function public.rpc_delete_payment(uuid, text) to authenticated;

revoke all on function public.rpc_delete_expense(uuid, text) from public;
grant execute on function public.rpc_delete_expense(uuid, text) to authenticated;

revoke all on function public.rpc_delete_customer(uuid, text) from public;
grant execute on function public.rpc_delete_customer(uuid, text) to authenticated;

revoke all on function public.rpc_delete_purchase(uuid, text) from public;
grant execute on function public.rpc_delete_purchase(uuid, text) to authenticated;

revoke all on function public.rpc_delete_material(uuid, text) from public;
grant execute on function public.rpc_delete_material(uuid, text) to authenticated;

revoke all on function public.rpc_delete_supplier(uuid, text) from public;
grant execute on function public.rpc_delete_supplier(uuid, text) to authenticated;

revoke all on function public.rpc_clear_test_shop_data(text) from public;
grant execute on function public.rpc_clear_test_shop_data(text) to authenticated;

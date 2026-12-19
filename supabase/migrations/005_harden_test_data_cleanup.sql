-- Sunil Stickering & Digitals — Migration 005
-- Hardens test data cleanup into a high-risk, owner-only, re-verified operation
-- that ONLY removes previous operational shop entries up to a cutoff date.
--
-- ALWAYS PROTECTED (NEVER TOUCHED BY THIS CLEANUP):
--   - public.products (website catalogue)
--   - public.categories (website categories)
--   - public.website_gallery (website gallery photos)
--   - public.website_settings (SEO, business profile, services)
--   - public.enquiries (customer website/WhatsApp enquiries)
--   - public.admin_users (owner & staff accounts)
--   - public.audit_logs (immutable security history)
--   - ALL Storage bucket images & files (product-images AND shop-files)
--
-- Run in Supabase SQL Editor after migrations 002, 003, and 004.

-- 1. Remove the older single-parameter function so it cannot be used to bypass new safeguards.
drop function if exists public.rpc_clear_test_shop_data(text);

-- 2. Read-only Preview RPC (strictly owner-only) showing exact row counts eligible for cleanup.
create or replace function public.rpc_preview_shop_test_data_cleanup(
  p_cutoff_date date,
  p_include_inventory boolean default false,
  p_include_unused_parties boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payments integer := 0;
  v_expenses integer := 0;
  v_works integer := 0;
  v_works_skipped integer := 0;
  v_reminders integer := 0;
  v_closings integer := 0;
  v_movements integer := 0;
  v_purchases integer := 0;
  v_purchases_skipped integer := 0;
  v_customers integer := 0;
  v_suppliers integer := 0;
begin
  if auth.uid() is null or not public.is_sunil_owner() then
    raise exception 'Access denied: only the active shop owner can preview test data cleanup';
  end if;

  if p_cutoff_date is null then
    raise exception 'A cutoff date is required';
  end if;

  if p_cutoff_date > public.ist_today() then
    raise exception 'Cutoff date cannot be in the future';
  end if;

  -- Payments on or before cutoff (plus any child reversals linked to them)
  select count(*) into v_payments
  from public.payments p
  where p.payment_date <= p_cutoff_date
     or p.reversal_of_id in (select id from public.payments where payment_date <= p_cutoff_date);

  -- Expenses on or before cutoff (plus any child reversals linked to them)
  select count(*) into v_expenses
  from public.expenses e
  where e.expense_date <= p_cutoff_date
     or e.reversal_of_id in (select id from public.expenses where expense_date <= p_cutoff_date);

  -- Work entries received on or before cutoff that will have no surviving payments after payment cleanup
  select count(*) into v_works
  from public.work_entries w
  where w.date_received <= p_cutoff_date
    and not exists (
      select 1 from public.payments p
      where p.work_id = w.id
        and not (
          p.payment_date <= p_cutoff_date
          or p.reversal_of_id in (select id from public.payments where payment_date <= p_cutoff_date)
        )
    );

  select count(*) into v_works_skipped
  from public.work_entries w
  where w.date_received <= p_cutoff_date
    and exists (
      select 1 from public.payments p
      where p.work_id = w.id
        and not (
          p.payment_date <= p_cutoff_date
          or p.reversal_of_id in (select id from public.payments where payment_date <= p_cutoff_date)
        )
    );

  select count(*) into v_reminders
  from public.reminders r
  where r.due_date <= p_cutoff_date;

  select count(*) into v_closings
  from public.daily_closings dc
  where dc.closing_date <= p_cutoff_date;

  if p_include_inventory then
    select count(*) into v_movements
    from public.inventory_movements im
    where (im.created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date;

    select count(*) into v_purchases
    from public.purchases pr
    where pr.purchase_date <= p_cutoff_date
      and not exists (
        select 1 from public.expenses e
        where e.purchase_id = pr.id
          and not (
            e.expense_date <= p_cutoff_date
            or e.reversal_of_id in (select id from public.expenses where expense_date <= p_cutoff_date)
          )
      );

    select count(*) into v_purchases_skipped
    from public.purchases pr
    where pr.purchase_date <= p_cutoff_date
      and exists (
        select 1 from public.expenses e
        where e.purchase_id = pr.id
          and not (
            e.expense_date <= p_cutoff_date
            or e.reversal_of_id in (select id from public.expenses where expense_date <= p_cutoff_date)
          )
      );
  end if;

  if p_include_unused_parties then
    select count(*) into v_customers
    from public.customers c
    where (c.created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date
      and not exists (select 1 from public.enquiries en where en.customer_id = c.id)
      and not exists (
        select 1 from public.work_entries w
        where w.customer_id = c.id
          and not (
            w.date_received <= p_cutoff_date
            and not exists (
              select 1 from public.payments p
              where p.work_id = w.id
                and not (
                  p.payment_date <= p_cutoff_date
                  or p.reversal_of_id in (select id from public.payments where payment_date <= p_cutoff_date)
                )
            )
          )
      )
      and not exists (
        select 1 from public.payments p
        where p.customer_id = c.id
          and not (
            p.payment_date <= p_cutoff_date
            or p.reversal_of_id in (select id from public.payments where payment_date <= p_cutoff_date)
          )
      );

    select count(*) into v_suppliers
    from public.suppliers s
    where (s.created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date
      and not exists (select 1 from public.inventory_items i where i.default_supplier_id = s.id)
      and not exists (
        select 1 from public.expenses e
        where e.supplier_id = s.id
          and not (
            e.expense_date <= p_cutoff_date
            or e.reversal_of_id in (select id from public.expenses where expense_date <= p_cutoff_date)
          )
      )
      and not exists (
        select 1 from public.purchases pr
        where pr.supplier_id = s.id
          and not (
            p_include_inventory
            and pr.purchase_date <= p_cutoff_date
            and not exists (
              select 1 from public.expenses e
              where e.purchase_id = pr.id
                and not (
                  e.expense_date <= p_cutoff_date
                  or e.reversal_of_id in (select id from public.expenses where expense_date <= p_cutoff_date)
                )
            )
          )
      );
  end if;

  return jsonb_build_object(
    'cutoff_date', p_cutoff_date,
    'include_inventory', p_include_inventory,
    'include_unused_parties', p_include_unused_parties,
    'payments', v_payments,
    'expenses', v_expenses,
    'work_entries', v_works,
    'work_entries_skipped_newer_payments', v_works_skipped,
    'reminders', v_reminders,
    'daily_closings', v_closings,
    'inventory_movements', v_movements,
    'purchases', v_purchases,
    'purchases_skipped_newer_expenses', v_purchases_skipped,
    'unused_customers', v_customers,
    'unused_suppliers', v_suppliers
  );
end;
$$;

-- 3. Hardened Cleanup RPC — strictly owner-only, verifies owner email, exact phrase,
--    and cutoff date; NEVER touches website CMS tables, enquiries, accounts, audit logs,
--    or ANY images/files in Supabase Storage.
create or replace function public.rpc_clear_test_shop_data(
  p_confirm_phrase text,
  p_owner_email text,
  p_cutoff_date date,
  p_include_inventory boolean default false,
  p_include_unused_parties boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_real_email text;
  v_pay_ids uuid[];
  v_exp_ids uuid[];
  v_pur_ids uuid[];
  v_mv record;
  v_exp_roll record;
  v_payments_deleted integer := 0;
  v_expenses_deleted integer := 0;
  v_works_deleted integer := 0;
  v_reminders_deleted integer := 0;
  v_closings_deleted integer := 0;
  v_movements_deleted integer := 0;
  v_purchases_deleted integer := 0;
  v_customers_deleted integer := 0;
  v_suppliers_deleted integer := 0;
  v_extra integer := 0;
begin
  v_uid := auth.uid();
  if v_uid is null or not public.is_sunil_owner() then
    raise exception 'Access denied: only the active shop owner can perform high-risk test data cleanup';
  end if;

  select lower(trim(email)) into v_real_email from auth.users where id = v_uid;
  if v_real_email is null or lower(trim(coalesce(p_owner_email, ''))) <> v_real_email then
    raise exception 'Owner email verification failed';
  end if;

  if coalesce(trim(p_confirm_phrase), '') <> 'CLEAR SHOP TEST DATA' then
    raise exception 'Confirmation phrase must be exactly: CLEAR SHOP TEST DATA';
  end if;

  if p_cutoff_date is null then
    raise exception 'A cutoff date is required so only previous shop entries are deleted';
  end if;

  if p_cutoff_date > public.ist_today() then
    raise exception 'Cutoff date cannot be in the future';
  end if;

  -- A. Payments on or before cutoff + any reversal entries linked to them
  select coalesce(array_agg(id), array[]::uuid[]) into v_pay_ids
  from public.payments
  where payment_date <= p_cutoff_date
     or reversal_of_id in (select id from public.payments where payment_date <= p_cutoff_date);

  if array_length(v_pay_ids, 1) > 0 then
    -- Unmark any surviving original payments whose reversal is being removed
    update public.payments orig
    set is_reversed = false
    where orig.id in (
      select reversal_of_id from public.payments
      where id = any(v_pay_ids) and reversal_of_id is not null
    )
      and not (orig.id = any(v_pay_ids));

    -- Delete child reversals first to satisfy reversal_of_id RESTRICT FK
    delete from public.payments
    where id = any(v_pay_ids) and reversal_of_id is not null;
    get diagnostics v_payments_deleted = row_count;

    delete from public.payments
    where id = any(v_pay_ids) and reversal_of_id is null;
    get diagnostics v_extra = row_count;
    v_payments_deleted := v_payments_deleted + v_extra;
  end if;

  -- B. Expenses on or before cutoff + any reversal entries linked to them
  select coalesce(array_agg(id), array[]::uuid[]) into v_exp_ids
  from public.expenses
  where expense_date <= p_cutoff_date
     or reversal_of_id in (select id from public.expenses where expense_date <= p_cutoff_date);

  if array_length(v_exp_ids, 1) > 0 then
    update public.expenses orig
    set is_reversed = false
    where orig.id in (
      select reversal_of_id from public.expenses
      where id = any(v_exp_ids) and reversal_of_id is not null
    )
      and not (orig.id = any(v_exp_ids));

    -- Restore amount_paid on purchases whose payment expense is being deleted
    for v_exp_roll in
      select purchase_id, sum(amount) as total_amt
      from public.expenses
      where id = any(v_exp_ids)
        and purchase_id is not null
        and category <> 'reversal'
        and not is_reversed
      group by purchase_id
    loop
      update public.purchases
      set amount_paid = greatest(0, amount_paid - v_exp_roll.total_amt)
      where id = v_exp_roll.purchase_id;
    end loop;

    delete from public.expenses
    where id = any(v_exp_ids) and reversal_of_id is not null;
    get diagnostics v_expenses_deleted = row_count;

    delete from public.expenses
    where id = any(v_exp_ids) and reversal_of_id is null;
    get diagnostics v_extra = row_count;
    v_expenses_deleted := v_expenses_deleted + v_extra;
  end if;

  -- C. Reminders & Daily Closings on or before cutoff
  delete from public.reminders where due_date <= p_cutoff_date;
  get diagnostics v_reminders_deleted = row_count;

  delete from public.daily_closings where closing_date <= p_cutoff_date;
  get diagnostics v_closings_deleted = row_count;

  -- D. Optional: Previous Inventory Movements & Purchases (rolls back stock deltas; keeps materials catalog & bills in Storage)
  if p_include_inventory then
    for v_mv in
      select material_id, qty_delta
      from public.inventory_movements
      where (created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date
    loop
      update public.inventory_items
      set current_qty = greatest(0, current_qty - v_mv.qty_delta)
      where id = v_mv.material_id;
    end loop;

    delete from public.inventory_movements
    where (created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date;
    get diagnostics v_movements_deleted = row_count;

    select coalesce(array_agg(pr.id), array[]::uuid[]) into v_pur_ids
    from public.purchases pr
    where pr.purchase_date <= p_cutoff_date
      and not exists (select 1 from public.expenses e where e.purchase_id = pr.id);

    if array_length(v_pur_ids, 1) > 0 then
      -- Roll back any remaining movements linked to these purchases (e.g. posted later)
      for v_mv in
        select material_id, qty_delta
        from public.inventory_movements
        where purchase_id = any(v_pur_ids)
      loop
        update public.inventory_items
        set current_qty = greatest(0, current_qty - v_mv.qty_delta)
        where id = v_mv.material_id;
      end loop;

      delete from public.inventory_movements where purchase_id = any(v_pur_ids);
      delete from public.purchases where id = any(v_pur_ids);
      get diagnostics v_purchases_deleted = row_count;
    end if;
  end if;

  -- E. Previous Work Entries (only those with NO surviving payments; enquiries.converted_work_id auto-sets null)
  --    Note: Storage files/images are NOT deleted.
  delete from public.work_entries w
  where w.date_received <= p_cutoff_date
    and not exists (select 1 from public.payments p where p.work_id = w.id);
  get diagnostics v_works_deleted = row_count;

  -- F. Optional: Unused Customers & Suppliers created on/before cutoff (zero remaining references)
  if p_include_unused_parties then
    delete from public.customers c
    where (c.created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date
      and not exists (select 1 from public.enquiries en where en.customer_id = c.id)
      and not exists (select 1 from public.work_entries w where w.customer_id = c.id)
      and not exists (select 1 from public.payments p where p.customer_id = c.id);
    get diagnostics v_customers_deleted = row_count;

    delete from public.suppliers s
    where (s.created_at at time zone 'Asia/Kolkata')::date <= p_cutoff_date
      and not exists (select 1 from public.inventory_items i where i.default_supplier_id = s.id)
      and not exists (select 1 from public.expenses e where e.supplier_id = s.id)
      and not exists (select 1 from public.purchases pr where pr.supplier_id = s.id);
    get diagnostics v_suppliers_deleted = row_count;
  end if;

  -- G. Immutable high-risk audit record (always preserved)
  insert into public.audit_logs (actor_id, entity_type, entity_id, action, details)
  values (v_uid, 'security', 'shop_test_cleanup', 'clear_previous_shop_entries', jsonb_build_object(
    'owner_email', v_real_email,
    'cutoff_date', p_cutoff_date,
    'include_inventory', p_include_inventory,
    'include_unused_parties', p_include_unused_parties,
    'deleted_payments', v_payments_deleted,
    'deleted_expenses', v_expenses_deleted,
    'deleted_work_entries', v_works_deleted,
    'deleted_reminders', v_reminders_deleted,
    'deleted_daily_closings', v_closings_deleted,
    'deleted_inventory_movements', v_movements_deleted,
    'deleted_purchases', v_purchases_deleted,
    'deleted_unused_customers', v_customers_deleted,
    'deleted_unused_suppliers', v_suppliers_deleted,
    'preserved', 'products, categories, website_gallery, website_settings, enquiries, admin_users, audit_logs, and all Storage images/files'
  ));

  return jsonb_build_object(
    'cleared', true,
    'cutoff_date', p_cutoff_date,
    'deleted', jsonb_build_object(
      'payments', v_payments_deleted,
      'expenses', v_expenses_deleted,
      'work_entries', v_works_deleted,
      'reminders', v_reminders_deleted,
      'daily_closings', v_closings_deleted,
      'inventory_movements', v_movements_deleted,
      'purchases', v_purchases_deleted,
      'unused_customers', v_customers_deleted,
      'unused_suppliers', v_suppliers_deleted
    ),
    'storage_preserved', true
  );
end;
$$;

-- Lock down execute privileges strictly to authenticated (each RPC verifies owner role & identity internally)
revoke all on function public.rpc_preview_shop_test_data_cleanup(date, boolean, boolean) from public, anon;
grant execute on function public.rpc_preview_shop_test_data_cleanup(date, boolean, boolean) to authenticated;

revoke all on function public.rpc_clear_test_shop_data(text, text, date, boolean, boolean) from public, anon;
grant execute on function public.rpc_clear_test_shop_data(text, text, date, boolean, boolean) to authenticated;

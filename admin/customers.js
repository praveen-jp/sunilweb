import {
  escapeHtml,
  formatDateIN,
  formatINR,
  statusTone,
  t
} from "./i18n.js";
import { getSupabaseClient, isOwner, isSchemaMissingError, logAudit } from "./supabase.js";
import {
  closeDrawer,
  confirmAction,
  openDrawer,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  toast
} from "./ui.js";

export async function findOrCreateCustomer({ name, phone = "", whatsapp = "", email = "", business_name = "", address = "" }) {
  const client = getSupabaseClient();
  const cleanPhone = String(phone || "").trim();
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Customer name is required.");

  if (cleanPhone) {
    const { data: existing, error: findErr } = await client
      .from("customers")
      .select("*")
      .eq("phone", cleanPhone)
      .limit(1)
      .maybeSingle();
    if (findErr) throw findErr;
    if (existing) return existing;
  }

  const { data: created, error } = await client
    .from("customers")
    .insert({
      name: cleanName,
      phone: cleanPhone || null,
      whatsapp: String(whatsapp || cleanPhone || "").trim() || null,
      email: String(email || "").trim() || null,
      business_name: String(business_name || "").trim() || null,
      address: String(address || "").trim() || null
    })
    .select("*")
    .single();
  if (error) throw error;
  await logAudit("customer", created.id, "create_customer", { name: created.name, phone: created.phone });
  return created;
}

export function openCustomerModal(customer = null, onSaved = null) {
  const isEdit = !!customer;
  openModal({
    eyebrow: "CUSTOMER DIRECTORY",
    title: isEdit ? `Edit ${customer.name}` : "Add Customer",
    html: `
      <form id="customer-form" class="stack-form">
        <div class="form-grid">
          <div class="field">
            <label for="cust-name">Customer Name *</label>
            <input id="cust-name" name="name" type="text" required value="${escapeHtml(customer?.name || "")}">
          </div>
          <div class="field">
            <label for="cust-phone">Phone Number</label>
            <input id="cust-phone" name="phone" type="tel" value="${escapeHtml(customer?.phone || "")}" placeholder="10-digit mobile">
          </div>
          <div class="field">
            <label for="cust-whatsapp">WhatsApp Number</label>
            <input id="cust-whatsapp" name="whatsapp" type="tel" value="${escapeHtml(customer?.whatsapp || "")}" placeholder="Same as phone if applicable">
          </div>
          <div class="field">
            <label for="cust-email">Email</label>
            <input id="cust-email" name="email" type="email" value="${escapeHtml(customer?.email || "")}">
          </div>
          <div class="field span-2">
            <label for="cust-biz">Business / Organisation Name</label>
            <input id="cust-biz" name="business_name" type="text" value="${escapeHtml(customer?.business_name || "")}">
          </div>
          <div class="field span-2">
            <label for="cust-addr">Address</label>
            <input id="cust-addr" name="address" type="text" value="${escapeHtml(customer?.address || "")}">
          </div>
          <div class="field span-2">
            <label for="cust-notes">Notes</label>
            <textarea id="cust-notes" name="notes" rows="2">${escapeHtml(customer?.notes || "")}</textarea>
          </div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary" id="cust-save-btn">${isEdit ? "Update Customer" : "Save Customer"}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector("#customer-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#cust-save-btn");
        const fd = new FormData(e.currentTarget);
        const payload = {
          name: String(fd.get("name") || "").trim(),
          phone: String(fd.get("phone") || "").trim() || null,
          whatsapp: String(fd.get("whatsapp") || "").trim() || null,
          email: String(fd.get("email") || "").trim() || null,
          business_name: String(fd.get("business_name") || "").trim() || null,
          address: String(fd.get("address") || "").trim() || null,
          notes: String(fd.get("notes") || "").trim() || null
        };
        btn.disabled = true;
        try {
          const client = getSupabaseClient();
          let saved;
          if (isEdit) {
            const { data, error } = await client.from("customers").update(payload).eq("id", customer.id).select("*").single();
            if (error) throw error;
            saved = data;
            await logAudit("customer", saved.id, "update_customer", { name: saved.name });
            toast("Customer updated.", "success");
          } else {
            const { data, error } = await client.from("customers").insert(payload).select("*").single();
            if (error) throw error;
            saved = data;
            await logAudit("customer", saved.id, "create_customer", { name: saved.name });
            toast("Customer added.", "success");
          }
          close();
          if (onSaved) onSaved(saved);
        } catch (err) {
          toast(err.message || "Failed to save customer.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

export async function openCustomerDrawer(customerId, onNavigateWork = null) {
  const client = getSupabaseClient();
  openDrawer({
    eyebrow: "CUSTOMER PROFILE",
    title: "Loading customer…",
    html: `<div class="loading-panel">Loading customer history…</div>`
  });

  try {
    const [{ data: customer, error: cErr }, { data: works, error: wErr }, { data: enquiries }] = await Promise.all([
      client.from("customers").select("*").eq("id", customerId).single(),
      client.from("work_financial_summary").select("*").eq("customer_id", customerId).order("date_received", { ascending: false }),
      client.from("enquiries").select("*").eq("customer_id", customerId).order("created_at", { ascending: false })
    ]);
    if (cErr) throw cErr;
    if (wErr) throw wErr;

    const totalAgreed = (works || []).filter((w) => w.status !== "cancelled").reduce((s, w) => s + Number(w.agreed_amount || 0), 0);
    const totalPaid = (works || []).reduce((s, w) => s + Number(w.total_collected || 0), 0);
    const totalDue = (works || []).filter((w) => w.status !== "cancelled").reduce((s, w) => s + Number(w.balance_due || 0), 0);

    document.getElementById("drawer-title").textContent = customer.name;
    const body = document.getElementById("drawer-body");
    body.innerHTML = `
      <div class="panel">
        <div class="panel-header">
          <div>
            <strong>${escapeHtml(customer.name)}</strong>
            ${customer.business_name ? `<div class="muted">${escapeHtml(customer.business_name)}</div>` : ""}
          </div>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn btn-outline btn-sm" id="drawer-edit-cust">
              <i data-lucide="pencil"></i><span>Edit</span>
            </button>
            ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" id="drawer-del-cust">Delete</button>` : ""}
          </div>
        </div>
        <div class="meta-inline">
          <span>Phone: ${escapeHtml(customer.phone || "—")}</span>
          <span>·</span>
          <span>WhatsApp: ${escapeHtml(customer.whatsapp || "—")}</span>
          <span>·</span>
          <span>Email: ${escapeHtml(customer.email || "—")}</span>
        </div>
        ${customer.address ? `<p class="muted" style="margin:8px 0 0">${escapeHtml(customer.address)}</p>` : ""}
        ${customer.notes ? `<p style="margin:8px 0 0;font-size:12px">${escapeHtml(customer.notes)}</p>` : ""}
      </div>

      <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr)">
        <div class="kpi-card"><span class="kpi-label">Total Agreed</span><strong class="kpi-value">${formatINR(totalAgreed)}</strong></div>
        <div class="kpi-card teal"><span class="kpi-label">Collected</span><strong class="kpi-value">${formatINR(totalPaid)}</strong></div>
        <div class="kpi-card ${totalDue > 0 ? "danger" : ""}"><span class="kpi-label">Balance Due</span><strong class="kpi-value">${formatINR(totalDue)}</strong></div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">Shop Work History (${(works || []).length})</h3>
        </div>
        ${(works || []).length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Ref</th><th>Work</th><th>Date</th><th>Status</th><th class="num">Due</th></tr></thead>
              <tbody>
                ${works.map((w) => `
                  <tr>
                    <td class="tabular"><button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)}</button></td>
                    <td>${escapeHtml(w.title)}<div class="muted" style="font-size:11px">${escapeHtml(w.work_category)}</div></td>
                    <td class="tabular">${formatDateIN(w.date_received)}</td>
                    <td><span class="status-label ${statusTone(w.status)}">${escapeHtml(t(`workStatuses.${w.status}`, w.status))}</span></td>
                    <td class="num">${formatINR(w.balance_due)}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : `<p class="muted">No work entries recorded for this customer yet.</p>`}
      </div>

      <div class="panel">
        <div class="panel-header"><h3 class="panel-title">Linked Enquiries (${(enquiries || []).length})</h3></div>
        ${(enquiries || []).length ? `
          <ul class="list-clean">
            ${enquiries.map((e) => `
              <li>
                <div>
                  <strong>${escapeHtml(e.enquiry_ref)} · ${escapeHtml(e.subject)}</strong>
                  <div class="meta-inline"><span>${escapeHtml(e.source)}</span><span>·</span><span>${formatDateIN(e.created_at)}</span></div>
                </div>
                <span class="status-label ${statusTone(e.status)}">${escapeHtml(e.status)}</span>
              </li>
            `).join("")}
          </ul>
        ` : `<p class="muted">No linked enquiries.</p>`}
      </div>
    `;
    refreshIcons(body);

    body.querySelector("#drawer-edit-cust")?.addEventListener("click", () => {
      openCustomerModal(customer, () => openCustomerDrawer(customerId, onNavigateWork));
    });
    body.querySelector("#drawer-del-cust")?.addEventListener("click", async () => {
      if (!isOwner()) return;
      const res = await confirmAction({
        title: `Delete customer "${customer.name}"?`,
        message: "Permanently deletes this customer (blocked if linked work or payment records exist).",
        confirmLabel: "Delete Customer",
        danger: true,
        requireReason: true,
        reasonLabel: "Reason for deletion"
      });
      if (!res.confirmed) return;
      try {
        const { error } = await client.rpc("rpc_delete_customer", {
          p_customer_id: customer.id,
          p_reason: res.reason
        });
        if (error) throw error;
        toast("Customer deleted.", "success");
        closeDrawer();
      } catch (err) {
        toast(err.message, "error");
      }
    });
    body.querySelectorAll("[data-open-work]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (onNavigateWork) onNavigateWork(btn.dataset.openWork);
      });
    });
  } catch (err) {
    document.getElementById("drawer-body").innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

export async function renderCustomersView(ctx) {
  const { root, openWorkDetail } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading customers…</div>`;
  const client = getSupabaseClient();

  try {
    const [{ data: customers, error: cErr }, { data: works, error: wErr }] = await Promise.all([
      client.from("customers").select("*").order("created_at", { ascending: false }),
      client.from("work_financial_summary").select("id,customer_id,agreed_amount,total_collected,balance_due,status")
    ]);
    if (cErr) throw cErr;
    if (wErr) throw wErr;

    const statsByCustomer = new Map();
    for (const w of works || []) {
      const cur = statsByCustomer.get(w.customer_id) || { count: 0, agreed: 0, collected: 0, due: 0 };
      cur.count += 1;
      if (w.status !== "cancelled") {
        cur.agreed += Number(w.agreed_amount || 0);
        cur.due += Number(w.balance_due || 0);
      }
      cur.collected += Number(w.total_collected || 0);
      statsByCustomer.set(w.customer_id, cur);
    }

    let search = "";
    let dueOnly = false;

    const renderList = () => {
      const q = search.trim().toLowerCase();
      const filtered = (customers || []).filter((c) => {
        const st = statsByCustomer.get(c.id) || { due: 0 };
        if (dueOnly && st.due <= 0) return false;
        if (!q) return true;
        return [c.name, c.phone, c.whatsapp, c.business_name, c.email].some((v) =>
          String(v || "").toLowerCase().includes(q)
        );
      });

      const tableHost = root.querySelector("#customers-table-host");
      if (!filtered.length) {
        tableHost.innerHTML = renderEmptyState({
          icon: "users",
          title: "No customers found",
          description: "Add walk-in, WhatsApp, or phone customers here or automatically when creating shop work.",
          actionHtml: `<button class="btn btn-primary btn-sm" type="button" id="empty-add-cust">Add First Customer</button>`
        });
        refreshIcons(tableHost);
        tableHost.querySelector("#empty-add-cust")?.addEventListener("click", () => {
          openCustomerModal(null, () => renderCustomersView(ctx));
        });
        return;
      }

      tableHost.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Contact</th>
                <th class="num">Jobs</th>
                <th class="num">Agreed</th>
                <th class="num">Collected</th>
                <th class="num">Balance Due</th>
                <th class="actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.map((c) => {
                const st = statsByCustomer.get(c.id) || { count: 0, agreed: 0, collected: 0, due: 0 };
                return `
                  <tr>
                    <td>
                      <button type="button" class="row-link" data-view-cust="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>
                      ${c.business_name ? `<div class="muted" style="font-size:11px">${escapeHtml(c.business_name)}</div>` : ""}
                    </td>
                    <td>
                      <span class="tabular">${escapeHtml(c.phone || "—")}</span>
                      ${c.email ? `<div class="muted" style="font-size:11px">${escapeHtml(c.email)}</div>` : ""}
                    </td>
                    <td class="num">${st.count}</td>
                    <td class="num">${formatINR(st.agreed)}</td>
                    <td class="num">${formatINR(st.collected)}</td>
                    <td class="num ${st.due > 0 ? "text-danger" : ""}">${formatINR(st.due)}</td>
                    <td class="actions">
                      <button type="button" class="btn btn-ghost btn-sm" data-edit-cust="${escapeHtml(c.id)}">Edit</button>
                      ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-cust="${escapeHtml(c.id)}">Delete</button>` : ""}
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;

      tableHost.querySelectorAll("[data-view-cust]").forEach((btn) => {
        btn.addEventListener("click", () => openCustomerDrawer(btn.dataset.viewCust, openWorkDetail));
      });
      tableHost.querySelectorAll("[data-edit-cust]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = customers.find((c) => c.id === btn.dataset.editCust);
          if (item) openCustomerModal(item, () => renderCustomersView(ctx));
        });
      });
      tableHost.querySelectorAll("[data-del-cust]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!isOwner()) return;
          const item = customers.find((c) => c.id === btn.dataset.delCust);
          if (!item) return;
          const res = await confirmAction({
            title: `Delete customer "${item.name}"?`,
            message: "Permanently deletes this customer (blocked if linked work or payment records exist).",
            confirmLabel: "Delete Customer",
            danger: true,
            requireReason: true,
            reasonLabel: "Reason for deletion"
          });
          if (!res.confirmed) return;
          try {
            const { error } = await client.rpc("rpc_delete_customer", {
              p_customer_id: item.id,
              p_reason: res.reason
            });
            if (error) throw error;
            toast("Customer deleted.", "success");
            renderCustomersView(ctx);
          } catch (err) {
            toast(err.message, "error");
          }
        });
      });
    };

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Customers</h1>
          <p class="page-subtitle">Unified customer directory shared across enquiries, shop work, and collections.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-accent" id="add-customer-btn">
            <i data-lucide="user-plus"></i><span>Add Customer</span>
          </button>
        </div>
      </div>

      <div class="filter-bar">
        <div class="search-box">
          <input type="search" id="cust-search" placeholder="Search by name, phone, business, email…">
        </div>
        <label class="check-row">
          <input type="checkbox" id="cust-due-filter">
          <span>Has balance due only</span>
        </label>
      </div>

      <div id="customers-table-host"></div>
    `;

    refreshIcons(root);
    root.querySelector("#add-customer-btn").addEventListener("click", () => {
      openCustomerModal(null, () => renderCustomersView(ctx));
    });
    root.querySelector("#cust-search").addEventListener("input", (e) => {
      search = e.target.value;
      renderList();
    });
    root.querySelector("#cust-due-filter").addEventListener("change", (e) => {
      dueOnly = e.target.checked;
      renderList();
    });

    renderList();
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

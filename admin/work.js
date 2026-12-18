import {
  WORK_CATEGORIES,
  WORK_STATUS_ORDER,
  escapeHtml,
  formatDateIN,
  formatINR,
  safeUrl,
  statusTone,
  t,
  todayIST
} from "./i18n.js";
import { findOrCreateCustomer } from "./customers.js";
import {
  deleteShopFiles,
  getShopFileSignedUrl,
  getSupabaseClient,
  isOwner,
  isSchemaMissingError,
  logAudit,
  uploadShopFile
} from "./supabase.js";
import {
  closeDrawer,
  confirmAction,
  exportCsv,
  openDrawer,
  openExternalSafe,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  toast
} from "./ui.js";

const ONGOING_STATUSES = new Set([
  "started",
  "in_progress",
  "waiting_materials",
  "waiting_customer",
  "on_hold"
]);

const PENDING_STATUSES = new Set(["received", "pending"]);

function isOverdue(work) {
  if (!work.expected_completion_date) return false;
  if (["delivered", "cancelled", "completed", "ready_for_delivery"].includes(work.status)) return false;
  return work.expected_completion_date < todayIST();
}

export async function openWorkModal({ work = null, quickWalkIn = false, onSaved = null } = {}) {
  const client = getSupabaseClient();
  const isEdit = !!work;
  const { data: customers = [] } = await client
    .from("customers")
    .select("id,name,phone")
    .order("name")
    .limit(400);

  openModal({
    eyebrow: quickWalkIn ? "QUICK WALK-IN ENTRY" : "SHOP WORK REGISTER",
    title: isEdit ? `Edit Work · ${work.work_ref}` : quickWalkIn ? "Quick Walk-In Work" : "New Shop Work Entry",
    html: `
      <form id="work-form" class="stack-form">
        <div class="form-grid">
          ${isEdit ? "" : `
          <div class="field span-2">
            <label for="wf-existing-cust">Existing Customer (or enter new customer below)</label>
            <select id="wf-existing-cust" name="existing_customer_id">
              <option value="">-- New / Walk-in Customer --</option>
              ${customers.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}${c.phone ? ` (${escapeHtml(c.phone)})` : ""}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="wf-cust-name">Customer Name *</label>
            <input id="wf-cust-name" name="customer_name" type="text" required placeholder="Customer or shop name">
          </div>
          <div class="field">
            <label for="wf-cust-phone">Customer Phone</label>
            <input id="wf-cust-phone" name="customer_phone" type="tel" placeholder="10-digit mobile">
          </div>
          `}

          <div class="field">
            <label for="wf-category">Work Category *</label>
            <select id="wf-category" name="work_category" required>
              ${WORK_CATEGORIES.map((cat) => `<option value="${escapeHtml(cat)}" ${work?.work_category === cat ? "selected" : ""}>${escapeHtml(cat)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="wf-source">Work Source</label>
            <select id="wf-source" name="source">
              ${["walk_in", "whatsapp", "phone", "website", "other"].map((src) => `
                <option value="${src}" ${(work?.source || "walk_in") === src ? "selected" : ""}>${escapeHtml(src.replace("_", " ").toUpperCase())}</option>
              `).join("")}
            </select>
          </div>

          <div class="field span-2">
            <label for="wf-title">Work Title / Item *</label>
            <input id="wf-title" name="title" type="text" required value="${escapeHtml(work?.title || "")}" placeholder="e.g. 4x2 ft LED Glow Sign Board or 50 School PVC ID Cards">
          </div>

          <div class="field">
            <label for="wf-qty">Quantity</label>
            <input id="wf-qty" name="quantity" type="number" step="0.01" min="0.01" value="${escapeHtml(work?.quantity ?? 1)}">
          </div>
          <div class="field">
            <label for="wf-unit">Unit</label>
            <input id="wf-unit" name="unit" type="text" value="${escapeHtml(work?.unit || "pcs")}" placeholder="pcs, sq.ft, sets">
          </div>

          <div class="field">
            <label for="wf-amount">Agreed Amount (₹)</label>
            <input id="wf-amount" name="agreed_amount" type="number" step="0.01" min="0" value="${escapeHtml(work?.agreed_amount ?? 0)}">
          </div>
          ${isEdit ? "" : `
          <div class="field">
            <label for="wf-advance">Advance Collected Now (₹)</label>
            <input id="wf-advance" name="advance_amount" type="number" step="0.01" min="0" value="0">
          </div>
          <div class="field">
            <label for="wf-advance-method">Advance Method</label>
            <select id="wf-advance-method" name="advance_method">
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="other">Other</option>
            </select>
          </div>
          `}

          <div class="field">
            <label for="wf-received">Date Received</label>
            <input id="wf-received" name="date_received" type="date" value="${escapeHtml(work?.date_received || todayIST())}">
          </div>
          <div class="field">
            <label for="wf-expected">Expected Completion Date</label>
            <input id="wf-expected" name="expected_completion_date" type="date" value="${escapeHtml(work?.expected_completion_date || "")}">
          </div>

          <div class="field">
            <label for="wf-status">Work Status</label>
            <select id="wf-status" name="status">
              ${WORK_STATUS_ORDER.filter((st) => isOwner() || st !== "cancelled").map((st) => `
                <option value="${st}" ${(work?.status || "received") === st ? "selected" : ""}>${escapeHtml(t(`workStatuses.${st}`, st))}</option>
              `).join("")}
            </select>
          </div>
          ${isEdit ? `
          <div class="field">
            <label for="wf-delivered">Actual Delivery Date</label>
            <input id="wf-delivered" name="actual_delivery_date" type="date" value="${escapeHtml(work?.actual_delivery_date || "")}">
          </div>
          ` : ""}

          <div class="field span-2">
            <label for="wf-specs">Specifications (Size, Colour, Material, Text)</label>
            <textarea id="wf-specs" name="specifications" rows="2" placeholder="Dimensions, acrylic thickness, font, mounting details…">${escapeHtml(work?.specifications || "")}</textarea>
          </div>
          <div class="field span-2">
            <label for="wf-desc">Work Description &amp; Notes</label>
            <textarea id="wf-desc" name="description" rows="2">${escapeHtml(work?.description || "")}</textarea>
          </div>
          <div class="field span-2">
            <label for="wf-req-mat">Required Materials Note</label>
            <input id="wf-req-mat" name="required_materials_note" type="text" value="${escapeHtml(work?.required_materials_note || "")}" placeholder="e.g. 3mm black acrylic sheet + 12V LED modules">
          </div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-accent" id="wf-submit">${isEdit ? "Update Work Entry" : "Save Work Entry"}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const custSelect = body.querySelector("#wf-existing-cust");
      const custNameInput = body.querySelector("#wf-cust-name");
      const custPhoneInput = body.querySelector("#wf-cust-phone");

      if (custSelect) {
        custSelect.addEventListener("change", () => {
          const selected = customers.find((c) => c.id === custSelect.value);
          if (selected) {
            custNameInput.value = selected.name;
            custPhoneInput.value = selected.phone || "";
          }
        });
      }

      body.querySelector("#work-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#wf-submit");
        const fd = new FormData(e.currentTarget);
        btn.disabled = true;
        try {
          if (isEdit) {
            const newStatus = String(fd.get("status") || "received");
            let actualDelivery = String(fd.get("actual_delivery_date") || "") || null;
            if (newStatus === "delivered" && !actualDelivery) {
              actualDelivery = todayIST();
            } else if (newStatus !== "delivered" && work.status === "delivered" && actualDelivery === work.actual_delivery_date) {
              actualDelivery = null;
            }
            const updatePayload = {
              work_category: String(fd.get("work_category")),
              source: String(fd.get("source")),
              title: String(fd.get("title") || "").trim(),
              quantity: Number(fd.get("quantity") || 1),
              unit: String(fd.get("unit") || "pcs").trim(),
              agreed_amount: Number(fd.get("agreed_amount") || 0),
              date_received: String(fd.get("date_received") || todayIST()),
              expected_completion_date: String(fd.get("expected_completion_date") || "") || null,
              actual_delivery_date: actualDelivery,
              status: newStatus,
              specifications: String(fd.get("specifications") || "").trim(),
              description: String(fd.get("description") || "").trim(),
              required_materials_note: String(fd.get("required_materials_note") || "").trim()
            };
            const { error } = await client.from("work_entries").update(updatePayload).eq("id", work.id);
            if (error) throw error;
            await logAudit("work", work.id, "update_work", { work_ref: work.work_ref, status: newStatus });
            toast("Work entry updated.", "success");
          } else {
            let customerId = String(fd.get("existing_customer_id") || "") || null;
            if (!customerId) {
              const cust = await findOrCreateCustomer({
                name: String(fd.get("customer_name") || ""),
                phone: String(fd.get("customer_phone") || "")
              });
              customerId = cust.id;
            }
            const newStatus = String(fd.get("status") || "received");
            const insertPayload = {
              customer_id: customerId,
              source: String(fd.get("source") || "walk_in"),
              work_category: String(fd.get("work_category")),
              title: String(fd.get("title") || "").trim(),
              quantity: Number(fd.get("quantity") || 1),
              unit: String(fd.get("unit") || "pcs").trim(),
              agreed_amount: Number(fd.get("agreed_amount") || 0),
              date_received: String(fd.get("date_received") || todayIST()),
              expected_completion_date: String(fd.get("expected_completion_date") || "") || null,
              actual_delivery_date: newStatus === "delivered" ? todayIST() : null,
              status: newStatus,
              specifications: String(fd.get("specifications") || "").trim(),
              description: String(fd.get("description") || "").trim(),
              required_materials_note: String(fd.get("required_materials_note") || "").trim()
            };
            const { data: created, error } = await client.from("work_entries").insert(insertPayload).select("*").single();
            if (error) throw error;

            const advanceAmt = Number(fd.get("advance_amount") || 0);
            if (advanceAmt > 0) {
              const { error: payErr } = await client.rpc("rpc_record_payment", {
                p_work_id: created.id,
                p_customer_id: customerId,
                p_entry_type: "advance",
                p_amount: advanceAmt,
                p_payment_method: String(fd.get("advance_method") || "cash"),
                p_payment_date: insertPayload.date_received,
                p_reference_note: `Advance on ${created.work_ref}`
              });
              if (payErr) throw payErr;
            }

            await logAudit("work", created.id, "create_work", {
              work_ref: created.work_ref,
              agreed_amount: created.agreed_amount,
              advance: advanceAmt
            });
            toast(`Created ${created.work_ref}.`, "success");
          }

          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message || "Could not save work entry.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

export function openPaymentModal({ work = null, defaultType = "advance", onSaved = null } = {}) {
  const client = getSupabaseClient();
  openModal({
    eyebrow: "CUSTOMER COLLECTION",
    title: work ? `Record Payment · ${work.work_ref}` : "Record Customer Collection / Sale",
    html: `
      <form id="payment-modal-form" class="stack-form">
        <div class="form-grid">
          <div class="field">
            <label for="pm-type">Collection Type</label>
            <select id="pm-type" name="entry_type">
              <option value="advance" ${defaultType === "advance" ? "selected" : ""}>Advance</option>
              <option value="final_payment" ${defaultType === "final_payment" ? "selected" : ""}>Final Payment</option>
              <option value="walk_in_sale" ${!work && defaultType === "walk_in_sale" ? "selected" : ""}>Walk-in Cash Sale</option>
              <option value="other_income">Other Shop Income</option>
              ${isOwner() ? `<option value="refund">Customer Refund</option>` : ""}
            </select>
          </div>
          <div class="field">
            <label for="pm-method">Payment Method</label>
            <select id="pm-method" name="payment_method">
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div class="field">
            <label for="pm-amount">Amount (₹) *</label>
            <input id="pm-amount" name="amount" type="number" step="0.01" min="1" required value="${escapeHtml(work?.balance_due > 0 ? work.balance_due : "")}">
          </div>
          <div class="field">
            <label for="pm-date">Date</label>
            <input id="pm-date" name="payment_date" type="date" value="${todayIST()}" required>
          </div>
          <div class="field span-2">
            <label for="pm-note">Reference / UPI Note</label>
            <input id="pm-note" name="reference_note" type="text" placeholder="e.g. GPay ref, cash receipt note">
          </div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-accent" id="pm-submit">Save Payment</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector("#payment-modal-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#pm-submit");
        const fd = new FormData(e.currentTarget);
        btn.disabled = true;
        try {
          const { error } = await client.rpc("rpc_record_payment", {
            p_work_id: work?.id || null,
            p_customer_id: work?.customer_id || null,
            p_entry_type: String(fd.get("entry_type")),
            p_amount: Number(fd.get("amount")),
            p_payment_method: String(fd.get("payment_method")),
            p_payment_date: String(fd.get("payment_date") || todayIST()),
            p_reference_note: String(fd.get("reference_note") || "").trim()
          });
          if (error) throw error;
          toast("Payment recorded in ledger.", "success");
          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message || "Failed to record payment.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

export async function openWorkDrawer(workId, onUpdated = null) {
  const client = getSupabaseClient();
  openDrawer({
    eyebrow: "SHOP WORK DETAIL",
    title: "Loading work…",
    html: `<div class="loading-panel">Loading work details…</div>`
  });

  try {
    const [
      { data: work, error: wErr },
      { data: payments = [] },
      { data: movements = [] },
      { data: expenses = [] },
      { data: attachments = [] },
      { data: materials = [] }
    ] = await Promise.all([
      client.from("work_financial_summary").select("*").eq("id", workId).single(),
      client.from("payments").select("*").eq("work_id", workId).order("created_at", { ascending: false }),
      client.from("inventory_movements").select("*,inventory_items(name,unit)").eq("work_id", workId).order("created_at", { ascending: false }),
      client.from("expenses").select("*").eq("work_id", workId).order("created_at", { ascending: false }),
      client.from("work_attachments").select("*").eq("work_id", workId).order("created_at", { ascending: false }),
      client.from("inventory_items").select("id,name,unit,current_qty,last_unit_cost").eq("is_active", true).order("name")
    ]);
    if (wErr) throw wErr;

    document.getElementById("drawer-eyebrow").textContent = `${work.work_ref} · ${work.work_category.toUpperCase()}`;
    document.getElementById("drawer-title").textContent = work.title;

    const waPhone = String(work.customer_phone || "").replace(/\D/g, "");
    const waLink = waPhone ? `https://wa.me/${waPhone.length === 10 ? "91" + waPhone : waPhone}?text=${encodeURIComponent(`Hello ${work.customer_name}, update on your order ${work.work_ref} (${work.title}) at Sunil Stickering & Digitals.`)}` : "";

    const body = document.getElementById("drawer-body");
    body.innerHTML = `
      <div class="panel">
        <div class="panel-header">
          <div>
            <strong>${escapeHtml(work.customer_name)}</strong>
            <div class="meta-inline">
              <span>${escapeHtml(work.customer_phone || "No phone")}</span>
              <span>·</span>
              <span>Received: ${formatDateIN(work.date_received)}</span>
              ${work.expected_completion_date ? `<span>·</span><span>Due: ${formatDateIN(work.expected_completion_date)}</span>` : ""}
            </div>
          </div>
          <div class="page-actions">
            ${waLink ? `<a class="btn btn-outline btn-sm" href="${safeUrl(waLink)}" target="_blank" rel="noopener"><i data-lucide="message-circle"></i><span>WhatsApp</span></a>` : ""}
            <button type="button" class="btn btn-outline btn-sm" id="wd-edit-btn"><i data-lucide="pencil"></i><span>Edit</span></button>
            ${isOwner() && work.status !== "cancelled" ? `<button type="button" class="btn btn-ghost btn-sm" id="wd-cancel-btn"><i data-lucide="ban"></i><span>Cancel</span></button>` : ""}
            ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" id="wd-delete-btn"><i data-lucide="trash-2"></i><span>Delete</span></button>` : ""}
          </div>
        </div>

        <div class="form-grid" style="margin-bottom:12px">
          <div class="field">
            <label for="wd-status-select">Current Status</label>
            <select id="wd-status-select" ${!isOwner() && work.status === "cancelled" ? "disabled" : ""}>
              ${WORK_STATUS_ORDER.filter((st) => isOwner() || st !== "cancelled" || work.status === "cancelled").map((st) => `<option value="${st}" ${work.status === st ? "selected" : ""}>${escapeHtml(t(`workStatuses.${st}`, st))}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Quantity &amp; Source</label>
            <div style="padding:8px 0;font-weight:600">${escapeHtml(work.quantity)} ${escapeHtml(work.unit)} · ${escapeHtml(work.source.replace("_", " ").toUpperCase())}</div>
          </div>
        </div>
        ${work.specifications ? `<p style="font-size:12px;margin-bottom:6px"><strong>Specifications:</strong> ${escapeHtml(work.specifications)}</p>` : ""}
        ${work.description ? `<p style="font-size:12px;margin-bottom:6px"><strong>Description:</strong> ${escapeHtml(work.description)}</p>` : ""}
        ${work.required_materials_note ? `<p style="font-size:12px;margin-bottom:0"><strong>Materials Note:</strong> ${escapeHtml(work.required_materials_note)}</p>` : ""}
      </div>

      <div class="kpi-grid" style="grid-template-columns:repeat(4,1fr)">
        <div class="kpi-card"><span class="kpi-label">Agreed</span><strong class="kpi-value">${formatINR(work.agreed_amount)}</strong></div>
        <div class="kpi-card teal"><span class="kpi-label">Collected</span><strong class="kpi-value">${formatINR(work.total_collected)}</strong></div>
        <div class="kpi-card ${work.balance_due > 0 ? "danger" : ""}"><span class="kpi-label">Balance Due</span><strong class="kpi-value">${formatINR(work.balance_due)}</strong></div>
        <div class="kpi-card"><span class="kpi-label">Est. Profit</span><strong class="kpi-value">${formatINR(work.estimated_profit)}</strong></div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">Payments &amp; Advances</h3>
          <button type="button" class="btn btn-accent btn-sm" id="wd-collect-btn">
            <i data-lucide="indian-rupee"></i><span>Collect Payment</span>
          </button>
        </div>
        ${payments.length ? `
          <ul class="list-clean">
            ${payments.map((p) => `
              <li>
                <div>
                  <strong>${escapeHtml(p.receipt_ref)} · ${escapeHtml(t(`paymentTypes.${p.entry_type}`, p.entry_type))}</strong>
                  <div class="meta-inline">
                    <span>${formatDateIN(p.payment_date)}</span><span>·</span>
                    <span>${escapeHtml(t(`paymentMethods.${p.payment_method}`, p.payment_method))}</span>
                    ${p.is_reversed ? `<span>·</span><span class="text-danger">Reversed</span>` : ""}
                  </div>
                </div>
                <strong class="tabular ${p.entry_type === "reversal" || p.entry_type === "refund" ? "text-danger" : ""}">
                  ${p.entry_type === "reversal" || p.entry_type === "refund" ? "-" : ""}${formatINR(p.amount)}
                </strong>
              </li>
            `).join("")}
          </ul>
        ` : `<p class="muted">No payments recorded for this work yet.</p>`}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">Materials Used (${formatINR(work.material_cost)})</h3>
        </div>
        <form id="wd-mat-form" class="filter-bar" style="margin-bottom:10px">
          <select name="material_id" required style="flex:1">
            <option value="">Select material…</option>
            ${materials.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${m.current_qty} ${escapeHtml(m.unit)})</option>`).join("")}
          </select>
          <input name="qty" type="number" step="0.01" min="0.01" placeholder="Qty" required style="width:90px">
          <select name="movement_type" style="width:110px">
            <option value="used">Used</option>
            <option value="wasted">Wasted</option>
            <option value="reserved">Reserved</option>
          </select>
          <button type="submit" class="btn btn-outline btn-sm">Log</button>
        </form>
        ${movements.length ? `
          <ul class="list-clean">
            ${movements.map((m) => `
              <li>
                <div>
                  <strong>${escapeHtml(m.inventory_items?.name || "Material")}</strong>
                  <div class="meta-inline"><span>${escapeHtml(m.movement_type)}</span><span>·</span><span>${formatDateIN(m.created_at)}</span></div>
                </div>
                <span class="tabular">${m.qty_delta} ${escapeHtml(m.inventory_items?.unit || "")}</span>
              </li>
            `).join("")}
          </ul>
        ` : `<p class="muted">No material usage linked to this work yet.</p>`}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">Attachments (${attachments.length})</h3>
        </div>
        <form id="wd-file-form" class="filter-bar" style="margin-bottom:10px">
          <input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf" required>
          <button type="submit" class="btn btn-outline btn-sm">Upload</button>
        </form>
        ${attachments.length ? `
          <ul class="list-clean">
            ${attachments.map((a) => `
              <li>
                <span>${escapeHtml(a.file_name)}</span>
                <div style="display:flex;gap:6px">
                  <button type="button" class="btn btn-ghost btn-sm" data-open-file="${escapeHtml(a.storage_path)}">Open</button>
                  ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-file="${escapeHtml(a.id)}" data-file-path="${escapeHtml(a.storage_path)}">Remove</button>` : ""}
                </div>
              </li>
            `).join("")}
          </ul>
        ` : `<p class="muted">No design proofs or reference files attached.</p>`}
        ${expenses.length ? `<div class="muted" style="font-size:12px;margin-top:10px">Direct work expenses logged: ${formatINR(work.direct_expense_cost)}</div>` : ""}
      </div>
    `;
    refreshIcons(body);

    body.querySelector("#wd-status-select").addEventListener("change", async (e) => {
      const nextStatus = e.target.value;
      try {
        const updateData = { status: nextStatus };
        if (nextStatus === "delivered" && !work.actual_delivery_date) {
          updateData.actual_delivery_date = todayIST();
        } else if (nextStatus !== "delivered" && work.status === "delivered") {
          updateData.actual_delivery_date = null;
        }
        const { error } = await client.from("work_entries").update(updateData).eq("id", work.id);
        if (error) throw error;
        await logAudit("work", work.id, "change_status", { work_ref: work.work_ref, status: nextStatus });
        toast(`Status updated to ${t(`workStatuses.${nextStatus}`, nextStatus)}.`, "success");
        openWorkDrawer(workId, onUpdated);
        if (onUpdated) onUpdated();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#wd-edit-btn").addEventListener("click", () => {
      openWorkModal({
        work,
        onSaved: () => {
          openWorkDrawer(workId, onUpdated);
          if (onUpdated) onUpdated();
        }
      });
    });

    body.querySelector("#wd-cancel-btn")?.addEventListener("click", async () => {
      const res = await confirmAction({
        title: `Cancel ${work.work_ref}?`,
        message: "This marks the work as Cancelled and preserves all payment & audit history.",
        confirmLabel: "Cancel Work",
        danger: true,
        requireReason: true,
        reasonLabel: "Reason for cancellation"
      });
      if (!res.confirmed) return;
      try {
        const { error } = await client.rpc("rpc_cancel_work_entry", {
          p_work_id: work.id,
          p_reason: res.reason
        });
        if (error) throw error;
        toast(`${work.work_ref} cancelled.`, "success");
        openWorkDrawer(workId, onUpdated);
        if (onUpdated) onUpdated();
      } catch (err) {
        toast(err.message || "Could not cancel work.", "error");
      }
    });

    body.querySelector("#wd-delete-btn")?.addEventListener("click", async () => {
      const res = await confirmAction({
        title: `Permanently delete ${work.work_ref}?`,
        message: "This removes the work entry permanently (blocked automatically if active non-reversed payments exist). Use Cancel Work to keep historical records.",
        confirmLabel: "Delete Permanently",
        danger: true,
        requireReason: true,
        reasonLabel: "Reason for deleting"
      });
      if (!res.confirmed) return;
      try {
        const { data: result, error } = await client.rpc("rpc_delete_work_entry", {
          p_work_id: work.id,
          p_reason: res.reason
        });
        if (error) throw error;
        await deleteShopFiles(result?.attachment_paths || []);
        toast(`${work.work_ref} deleted permanently.`, "success");
        closeDrawer();
        if (onUpdated) onUpdated();
      } catch (err) {
        toast(err.message || "Could not delete work entry.", "error");
      }
    });

    body.querySelector("#wd-collect-btn").addEventListener("click", () => {
      openPaymentModal({
        work,
        defaultType: work.advance_collected > 0 ? "final_payment" : "advance",
        onSaved: () => {
          openWorkDrawer(workId, onUpdated);
          if (onUpdated) onUpdated();
        }
      });
    });

    body.querySelector("#wd-mat-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      try {
        const { error } = await client.rpc("rpc_log_material_movement", {
          p_material_id: String(fd.get("material_id")),
          p_movement_type: String(fd.get("movement_type")),
          p_qty: Number(fd.get("qty")),
          p_unit_cost: null,
          p_work_id: work.id,
          p_notes: `Used on ${work.work_ref}`
        });
        if (error) throw error;
        toast("Material movement logged.", "success");
        openWorkDrawer(workId, onUpdated);
        if (onUpdated) onUpdated();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelector("#wd-file-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const file = new FormData(e.currentTarget).get("file");
      if (!file || !file.name) return;
      try {
        const uploaded = await uploadShopFile(file, `work/${work.id}`);
        const { error } = await client.from("work_attachments").insert({
          work_id: work.id,
          storage_path: uploaded.path,
          file_name: uploaded.fileName,
          file_type: uploaded.fileType
        });
        if (error) throw error;
        toast("Attachment uploaded.", "success");
        openWorkDrawer(workId, onUpdated);
      } catch (err) {
        toast(err.message, "error");
      }
    });

    body.querySelectorAll("[data-open-file]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const signed = await getShopFileSignedUrl(btn.dataset.openFile);
          if (signed) openExternalSafe(signed);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });

    body.querySelectorAll("[data-del-file]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await confirmAction({
          title: "Remove attachment?",
          message: "This deletes the uploaded file from this work entry.",
          confirmLabel: "Remove",
          danger: true
        });
        if (!res.confirmed) return;
        try {
          const { error: dErr } = await client.from("work_attachments").delete().eq("id", btn.dataset.delFile);
          if (dErr) throw dErr;
          await deleteShopFiles([btn.dataset.filePath]);
          toast("Attachment removed.", "success");
          openWorkDrawer(workId, onUpdated);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  } catch (err) {
    document.getElementById("drawer-body").innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

export async function renderWorkRegisterView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Shop Work Register…</div>`;
  const client = getSupabaseClient();

  try {
    const { data: works, error } = await client
      .from("work_financial_summary")
      .select("*")
      .order("date_received", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) throw error;

    let activeTab = "all";
    let search = "";
    let categoryFilter = "all";
    const today = todayIST();

    const filterRows = () => {
      const q = search.trim().toLowerCase();
      return (works || []).filter((w) => {
        if (activeTab === "today" && w.date_received !== today) return false;
        if (activeTab === "pending" && !PENDING_STATUSES.has(w.status)) return false;
        if (activeTab === "ongoing" && !ONGOING_STATUSES.has(w.status)) return false;
        if (activeTab === "completed" && !["completed", "ready_for_delivery"].includes(w.status)) return false;
        if (activeTab === "delivered" && w.status !== "delivered") return false;
        if (activeTab === "cancelled" && w.status !== "cancelled") return false;
        if (activeTab === "overdue" && !isOverdue(w)) return false;
        if (categoryFilter !== "all" && w.work_category !== categoryFilter) return false;
        if (!q) return true;
        return [w.work_ref, w.title, w.customer_name, w.customer_phone, w.work_category].some((v) =>
          String(v || "").toLowerCase().includes(q)
        );
      });
    };

    const renderTable = () => {
      const rows = filterRows();
      const host = root.querySelector("#work-table-host");
      if (!rows.length) {
        host.innerHTML = renderEmptyState({
          icon: "clipboard-list",
          title: "No work entries match this filter",
          description: "Record walk-in, WhatsApp, phone, or enquiry jobs directly into the Shop Work Register.",
          actionHtml: `<button type="button" class="btn btn-accent btn-sm" id="empty-new-work">New Walk-In Work</button>`
        });
        refreshIcons(host);
        host.querySelector("#empty-new-work")?.addEventListener("click", () => {
          openWorkModal({ quickWalkIn: true, onSaved: () => { renderWorkRegisterView(ctx); refreshCounts(); } });
        });
        return;
      }

      host.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Work Ref</th>
                <th>Customer</th>
                <th>Work &amp; Category</th>
                <th>Received / Due</th>
                <th>Status</th>
                <th class="num">Agreed</th>
                <th class="num">Advance / Paid</th>
                <th class="num">Balance Due</th>
                <th class="actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((w) => {
                const overdue = isOverdue(w);
                return `
                  <tr>
                    <td class="tabular">
                      <button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)}</button>
                      <div class="muted" style="font-size:11px">${escapeHtml(w.source.replace("_", " "))}</div>
                    </td>
                    <td>
                      <strong>${escapeHtml(w.customer_name)}</strong>
                      <div class="muted tabular" style="font-size:11px">${escapeHtml(w.customer_phone || "—")}</div>
                    </td>
                    <td>
                      <strong>${escapeHtml(w.title)}</strong>
                      <div class="meta-inline"><span>${escapeHtml(w.work_category)}</span><span>·</span><span>${escapeHtml(w.quantity)} ${escapeHtml(w.unit)}</span></div>
                    </td>
                    <td class="tabular">
                      <div>${formatDateIN(w.date_received)}</div>
                      <div class="${overdue ? "text-danger" : "muted"}" style="font-size:11px">${w.expected_completion_date ? (overdue ? "Overdue: " : "Due: ") + formatDateIN(w.expected_completion_date) : "No due date"}</div>
                    </td>
                    <td>
                      <span class="status-label ${overdue ? "danger" : statusTone(w.status)}">${escapeHtml(t(`workStatuses.${w.status}`, w.status))}</span>
                    </td>
                    <td class="num">${formatINR(w.agreed_amount)}</td>
                    <td class="num">${formatINR(w.total_collected)}</td>
                    <td class="num ${w.balance_due > 0 ? "text-danger" : ""}">${formatINR(w.balance_due)}</td>
                    <td class="actions">
                      ${w.status !== "cancelled" ? `<button type="button" class="btn btn-ghost btn-sm" data-collect="${escapeHtml(w.id)}">Pay</button>` : ""}
                      <button type="button" class="btn btn-ghost btn-sm" data-open-work="${escapeHtml(w.id)}">Open</button>
                      ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-work="${escapeHtml(w.id)}" title="Delete work entry">Delete</button>` : ""}
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;

      host.querySelectorAll("[data-open-work]").forEach((btn) => {
        btn.addEventListener("click", () => {
          openWorkDrawer(btn.dataset.openWork, () => {
            renderWorkRegisterView(ctx);
            refreshCounts();
          });
        });
      });
      host.querySelectorAll("[data-collect]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const w = works.find((item) => item.id === btn.dataset.collect);
          if (w) {
            openPaymentModal({
              work: w,
              defaultType: w.total_collected > 0 ? "final_payment" : "advance",
              onSaved: () => {
                renderWorkRegisterView(ctx);
                refreshCounts();
              }
            });
          }
        });
      });
      host.querySelectorAll("[data-del-work]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const w = works.find((item) => item.id === btn.dataset.delWork);
          if (!w) return;
          const res = await confirmAction({
            title: `Permanently delete ${w.work_ref}?`,
            message: "Work entries with active payments cannot be deleted — reverse those payments first or cancel the work instead.",
            confirmLabel: "Delete Permanently",
            danger: true,
            requireReason: true,
            reasonLabel: "Reason for deleting"
          });
          if (!res.confirmed) return;
          try {
            const { data: result, error: rpcErr } = await client.rpc("rpc_delete_work_entry", {
              p_work_id: w.id,
              p_reason: res.reason
            });
            if (rpcErr) throw rpcErr;
            await deleteShopFiles(result?.attachment_paths || []);
            toast(`${w.work_ref} deleted.`, "success");
            renderWorkRegisterView(ctx);
            refreshCounts();
          } catch (err) {
            toast(err.message || "Could not delete work.", "error");
          }
        });
      });
    };

    const counts = {
      all: works.length,
      today: works.filter((w) => w.date_received === today).length,
      pending: works.filter((w) => PENDING_STATUSES.has(w.status)).length,
      ongoing: works.filter((w) => ONGOING_STATUSES.has(w.status)).length,
      completed: works.filter((w) => ["completed", "ready_for_delivery"].includes(w.status)).length,
      delivered: works.filter((w) => w.status === "delivered").length,
      cancelled: works.filter((w) => w.status === "cancelled").length,
      overdue: works.filter(isOverdue).length
    };

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Shop Work Register</h1>
          <p class="page-subtitle">Internal register for walk-in, WhatsApp, phone, and website enquiry fabrication &amp; printing jobs.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-outline btn-sm" id="export-work-csv">
            <i data-lucide="download"></i><span>Export CSV</span>
          </button>
          <button type="button" class="btn btn-accent" id="new-work-btn">
            <i data-lucide="plus"></i><span>New Work Entry</span>
          </button>
        </div>
      </div>

      <div class="tabs" id="work-tabs">
        ${[
          ["all", `All (${counts.all})`],
          ["today", `Today (${counts.today})`],
          ["pending", `Pending (${counts.pending})`],
          ["ongoing", `Ongoing (${counts.ongoing})`],
          ["completed", `Completed / Ready (${counts.completed})`],
          ["delivered", `Delivered (${counts.delivered})`],
          ["overdue", `Overdue (${counts.overdue})`],
          ["cancelled", `Cancelled (${counts.cancelled})`]
        ].map(([key, label]) => `
          <button type="button" class="tab-btn ${key === "all" ? "active" : ""}" data-tab="${key}">${label}</button>
        `).join("")}
      </div>

      <div class="filter-bar">
        <div class="search-box">
          <input type="search" id="work-search" placeholder="Search work ref, customer, phone, item…">
        </div>
        <select id="work-cat-filter">
          <option value="all">All Work Categories</option>
          ${WORK_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
        </select>
      </div>

      <div id="work-table-host"></div>
    `;

    refreshIcons(root);
    root.querySelector("#new-work-btn").addEventListener("click", () => {
      openWorkModal({
        onSaved: () => {
          renderWorkRegisterView(ctx);
          refreshCounts();
        }
      });
    });

    root.querySelector("#export-work-csv").addEventListener("click", () => {
      const rows = filterRows();
      exportCsv(
        "sunil-shop-work-register",
        ["Work Ref", "Date Received", "Customer", "Phone", "Category", "Title", "Qty", "Unit", "Status", "Agreed (INR)", "Collected (INR)", "Balance Due (INR)", "Expected Date", "Delivered Date"],
        rows.map((w) => [
          w.work_ref,
          formatDateIN(w.date_received),
          w.customer_name,
          w.customer_phone || "",
          w.work_category,
          w.title,
          w.quantity,
          w.unit,
          t(`workStatuses.${w.status}`, w.status),
          w.agreed_amount,
          w.total_collected,
          w.balance_due,
          formatDateIN(w.expected_completion_date),
          formatDateIN(w.actual_delivery_date)
        ])
      );
    });

    root.querySelector("#work-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tab]");
      if (!btn) return;
      activeTab = btn.dataset.tab;
      root.querySelectorAll("#work-tabs .tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderTable();
    });
    root.querySelector("#work-search").addEventListener("input", (e) => {
      search = e.target.value;
      renderTable();
    });
    root.querySelector("#work-cat-filter").addEventListener("change", (e) => {
      categoryFilter = e.target.value;
      renderTable();
    });

    renderTable();
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

export async function renderDailyWorkflowView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Daily Workflow Tracker…</div>`;
  const client = getSupabaseClient();
  const today = todayIST();

  try {
    const { data: works, error } = await client
      .from("work_financial_summary")
      .select("*")
      .neq("status", "cancelled")
      .order("expected_completion_date", { ascending: true, nullsFirst: false })
      .order("date_received", { ascending: false });
    if (error) throw error;

    const groups = [
      {
        title: "Received & Pending",
        nextStatus: "started",
        nextLabel: "Start Work",
        items: (works || []).filter((w) => ["received", "pending"].includes(w.status))
      },
      {
        title: "Started & In Progress",
        nextStatus: "completed",
        nextLabel: "Mark Completed",
        items: (works || []).filter((w) => ["started", "in_progress"].includes(w.status))
      },
      {
        title: "Waiting Material / Customer",
        nextStatus: "in_progress",
        nextLabel: "Resume Work",
        items: (works || []).filter((w) => ["waiting_materials", "waiting_customer", "on_hold"].includes(w.status))
      },
      {
        title: "Completed & Ready",
        nextStatus: "delivered",
        nextLabel: "Mark Delivered",
        items: (works || []).filter((w) => ["completed", "ready_for_delivery"].includes(w.status))
      }
    ];

    const deliveredToday = (works || []).filter((w) => w.status === "delivered" && w.actual_delivery_date === today);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Daily Workflow Tracker</h1>
          <p class="page-subtitle">Active shop floor queue as of ${formatDateIN(today)} (IST).</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-accent" id="wf-quick-add">
            <i data-lucide="plus"></i><span>Quick Walk-In Work</span>
          </button>
        </div>
      </div>

      <div class="workflow-board">
        ${groups.map((col) => `
          <section class="workflow-col">
            <div class="workflow-col-head">
              <span>${escapeHtml(col.title)}</span>
              <span class="tabular muted">${col.items.length}</span>
            </div>
            <div class="workflow-items">
              ${col.items.length ? col.items.map((w) => {
                const overdue = isOverdue(w);
                return `
                  <article class="work-tile">
                    <div class="meta-inline">
                      <button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)}</button>
                      <span>·</span>
                      <span>${escapeHtml(w.work_category)}</span>
                    </div>
                    <div class="work-tile-title">${escapeHtml(w.title)}</div>
                    <div class="meta-inline">
                      <span>${escapeHtml(w.customer_name)}</span>
                      ${w.expected_completion_date ? `<span>·</span><span class="${overdue ? "text-danger" : ""}">${overdue ? "Overdue " : "Due "}${formatDateIN(w.expected_completion_date)}</span>` : ""}
                    </div>
                    <div class="work-tile-actions">
                      <span class="tabular ${w.balance_due > 0 ? "text-danger" : "text-success"}" style="font-size:11px;font-weight:600">
                        Due ${formatINR(w.balance_due)}
                      </span>
                      <button type="button" class="btn btn-outline btn-sm" data-move-work="${escapeHtml(w.id)}" data-next="${col.nextStatus}">${col.nextLabel}</button>
                    </div>
                  </article>
                `;
              }).join("") : `<p class="muted" style="font-size:12px;margin:6px 0">No jobs in this stage.</p>`}
            </div>
          </section>
        `).join("")}
      </div>

      <div class="panel" style="margin-top:18px">
        <div class="panel-header">
          <h3 class="panel-title">Delivered Today (${deliveredToday.length})</h3>
        </div>
        ${deliveredToday.length ? `
          <ul class="list-clean">
            ${deliveredToday.map((w) => `
              <li>
                <div>
                  <button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)} · ${escapeHtml(w.title)}</button>
                  <div class="muted" style="font-size:12px">${escapeHtml(w.customer_name)}</div>
                </div>
                <span class="tabular">Collected ${formatINR(w.total_collected)} / ${formatINR(w.agreed_amount)}</span>
              </li>
            `).join("")}
          </ul>
        ` : `<p class="muted">No deliveries marked today yet.</p>`}
      </div>
    `;

    refreshIcons(root);
    root.querySelector("#wf-quick-add").addEventListener("click", () => {
      openWorkModal({
        quickWalkIn: true,
        onSaved: () => {
          renderDailyWorkflowView(ctx);
          refreshCounts();
        }
      });
    });

    root.querySelectorAll("[data-open-work]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openWorkDrawer(btn.dataset.openWork, () => {
          renderDailyWorkflowView(ctx);
          refreshCounts();
        });
      });
    });

    root.querySelectorAll("[data-move-work]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.moveWork;
        const next = btn.dataset.next;
        btn.disabled = true;
        try {
          const payload = { status: next };
          if (next === "delivered") payload.actual_delivery_date = today;
          const { error: updErr } = await client.from("work_entries").update(payload).eq("id", id);
          if (updErr) throw updErr;
          await logAudit("work", id, "quick_status_move", { status: next });
          toast(`Moved to ${t(`workStatuses.${next}`, next)}.`, "success");
          renderDailyWorkflowView(ctx);
          refreshCounts();
        } catch (err) {
          toast(err.message, "error");
          btn.disabled = false;
        }
      });
    });
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

import {
  MATERIAL_CATEGORIES,
  escapeHtml,
  formatDateIN,
  formatINR,
  statusTone
} from "./i18n.js";
import { openExpenseModal } from "./finance.js";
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
  confirmAction,
  exportCsv,
  openExternalSafe,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  toast
} from "./ui.js";

function openMaterialModal(material = null, suppliers = [], onSaved = null) {
  const isEdit = !!material;
  openModal({
    eyebrow: "MATERIALS & INVENTORY",
    title: isEdit ? `Edit Material · ${material.name}` : "Add Shop Material",
    html: `
      <form id="mat-form" class="stack-form">
        <div class="form-grid">
          <div class="field span-2">
            <label for="mat-name">Material Name *</label>
            <input id="mat-name" name="name" type="text" required value="${escapeHtml(material?.name || "")}" placeholder="e.g. 3mm Cast Black Acrylic Sheet 8x4 ft">
          </div>
          <div class="field">
            <label for="mat-cat">Material Category *</label>
            <select id="mat-cat" name="category" required>
              ${MATERIAL_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${material?.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="mat-sku">SKU / Code (optional)</label>
            <input id="mat-sku" name="sku" type="text" value="${escapeHtml(material?.sku || "")}">
          </div>
          <div class="field">
            <label for="mat-unit">Unit *</label>
            <input id="mat-unit" name="unit" type="text" required value="${escapeHtml(material?.unit || "pcs")}" placeholder="sheets, rolls, pcs, litres, m">
          </div>
          <div class="field">
            <label for="mat-min">Minimum Stock Alert Level</label>
            <input id="mat-min" name="min_stock_qty" type="number" step="0.01" min="0" value="${escapeHtml(material?.min_stock_qty ?? 0)}">
          </div>
          ${isEdit ? "" : `
          <div class="field">
            <label for="mat-init">Opening Stock Quantity</label>
            <input id="mat-init" name="initial_qty" type="number" step="0.01" min="0" value="0">
          </div>
          `}
          <div class="field">
            <label for="mat-cost">Unit Purchase Cost (₹)</label>
            <input id="mat-cost" name="last_unit_cost" type="number" step="0.01" min="0" value="${escapeHtml(material?.last_unit_cost ?? 0)}">
          </div>
          <div class="field span-2">
            <label for="mat-supp">Preferred Supplier</label>
            <select id="mat-supp" name="default_supplier_id">
              <option value="">-- Optional --</option>
              ${suppliers.map((s) => `<option value="${escapeHtml(s.id)}" ${material?.default_supplier_id === s.id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary" id="mat-submit">${isEdit ? "Update Material" : "Add Material"}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector("#mat-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#mat-submit");
        const fd = new FormData(e.currentTarget);
        const client = getSupabaseClient();
        btn.disabled = true;
        try {
          const payload = {
            name: String(fd.get("name") || "").trim(),
            category: String(fd.get("category")),
            sku: String(fd.get("sku") || "").trim() || null,
            unit: String(fd.get("unit") || "pcs").trim(),
            min_stock_qty: Number(fd.get("min_stock_qty") || 0),
            last_unit_cost: Number(fd.get("last_unit_cost") || 0),
            default_supplier_id: String(fd.get("default_supplier_id") || "") || null
          };
          if (isEdit) {
            const { error } = await client.from("inventory_items").update(payload).eq("id", material.id);
            if (error) throw error;
            await logAudit("inventory", material.id, "update_material", { name: payload.name });
            toast("Material updated.", "success");
          } else {
            const { data: created, error } = await client.from("inventory_items").insert(payload).select("*").single();
            if (error) throw error;
            const openingQty = Number(fd.get("initial_qty") || 0);
            if (openingQty > 0) {
              const { error: mvErr } = await client.rpc("rpc_log_material_movement", {
                p_material_id: created.id,
                p_movement_type: "received",
                p_qty: openingQty,
                p_unit_cost: payload.last_unit_cost,
                p_work_id: null,
                p_notes: "Initial opening stock"
              });
              if (mvErr) throw mvErr;
            }
            toast("Material added.", "success");
          }
          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message || "Failed to save material.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

function openStockMovementModal(material, activeWorks = [], onSaved = null) {
  openModal({
    eyebrow: "STOCK MOVEMENT",
    title: `${material.name} (${material.current_qty} ${material.unit})`,
    html: `
      <form id="mv-form" class="stack-form">
        <div class="form-grid">
          <div class="field">
            <label for="mv-type">Movement Type *</label>
            <select id="mv-type" name="movement_type">
              <option value="received">Stock Received (+)</option>
              <option value="used">Stock Used on Work (-)</option>
              <option value="wasted">Stock Wasted / Damaged (-)</option>
              <option value="adjusted">Manual Stock Adjustment (+/-)</option>
              <option value="reserved">Reserve for Work</option>
              <option value="released">Release Reserved Stock</option>
            </select>
          </div>
          <div class="field">
            <label for="mv-qty">Quantity (${escapeHtml(material.unit)}) *</label>
            <input id="mv-qty" name="qty" type="number" step="0.01" required placeholder="Use negative only for downward adjustment">
          </div>
          <div class="field">
            <label for="mv-cost">Unit Cost (₹, optional)</label>
            <input id="mv-cost" name="unit_cost" type="number" step="0.01" min="0" value="${escapeHtml(material.last_unit_cost ?? 0)}">
          </div>
          <div class="field">
            <label for="mv-work">Link to Shop Work (optional)</label>
            <select id="mv-work" name="work_id">
              <option value="">-- General / No Work --</option>
              ${activeWorks.map((w) => `<option value="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)} · ${escapeHtml(w.title)}</option>`).join("")}
            </select>
          </div>
          <div class="field span-2">
            <label for="mv-notes">Notes *</label>
            <input id="mv-notes" name="notes" type="text" required placeholder="e.g. Cut 2 sheets for LED sign board or physical stock count">
          </div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary" id="mv-submit">Record Stock Movement</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector("#mv-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#mv-submit");
        const fd = new FormData(e.currentTarget);
        const client = getSupabaseClient();
        btn.disabled = true;
        try {
          const { error } = await client.rpc("rpc_log_material_movement", {
            p_material_id: material.id,
            p_movement_type: String(fd.get("movement_type")),
            p_qty: Number(fd.get("qty")),
            p_unit_cost: fd.get("unit_cost") ? Number(fd.get("unit_cost")) : null,
            p_work_id: String(fd.get("work_id") || "") || null,
            p_notes: String(fd.get("notes") || "").trim()
          });
          if (error) throw error;
          toast("Stock movement recorded.", "success");
          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message || "Could not record movement.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

export async function renderMaterialsView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Materials &amp; Inventory…</div>`;
  const client = getSupabaseClient();

  try {
    const [
      { data: materials = [], error: mErr },
      { data: movements = [], error: mvErr },
      { data: suppliers = [] },
      { data: activeWorks = [] }
    ] = await Promise.all([
      client.from("inventory_items").select("*, suppliers(name)").order("name"),
      client.from("inventory_movements").select("*, inventory_items(name,unit), work_entries(work_ref), purchases(purchase_ref)").order("created_at", { ascending: false }).limit(80),
      client.from("suppliers").select("id,name").order("name"),
      client.from("work_entries").select("id,work_ref,title").not("status", "in", "(delivered,cancelled)").order("date_received", { ascending: false }).limit(100)
    ]);
    if (mErr) throw mErr;
    if (mvErr) throw mvErr;

    let tab = "stock";
    let search = "";
    let lowStockOnly = false;

    const renderBody = () => {
      const host = root.querySelector("#mat-host");
      if (tab === "stock") {
        const q = search.trim().toLowerCase();
        const rows = materials.filter((m) => {
          if (lowStockOnly && Number(m.current_qty) > Number(m.min_stock_qty)) return false;
          if (!q) return true;
          return [m.name, m.category, m.sku].some((v) => String(v || "").toLowerCase().includes(q));
        });

        host.innerHTML = rows.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Material</th><th>Category</th><th class="num">On Hand</th><th class="num">Reserved</th><th class="num">Min Stock</th><th class="num">Unit Cost</th><th class="actions">Actions</th></tr></thead>
              <tbody>
                ${rows.map((m) => {
                  const isLow = Number(m.current_qty) <= Number(m.min_stock_qty);
                  return `
                    <tr>
                      <td>
                        <strong>${escapeHtml(m.name)}</strong>
                        <div class="muted" style="font-size:11px">${m.sku ? `SKU: ${escapeHtml(m.sku)} · ` : ""}${escapeHtml(m.suppliers?.name || "No default supplier")}</div>
                      </td>
                      <td>${escapeHtml(m.category)}</td>
                      <td class="num ${isLow ? "text-danger" : ""}"><strong>${m.current_qty} ${escapeHtml(m.unit)}</strong>${isLow ? `<div style="font-size:11px">Low stock</div>` : ""}</td>
                      <td class="num">${m.reserved_qty} ${escapeHtml(m.unit)}</td>
                      <td class="num">${m.min_stock_qty} ${escapeHtml(m.unit)}</td>
                      <td class="num">${formatINR(m.last_unit_cost)}</td>
                      <td class="actions">
                        <button type="button" class="btn btn-outline btn-sm" data-move-mat="${escapeHtml(m.id)}">Stock +/-</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-edit-mat="${escapeHtml(m.id)}">Edit</button>
                        ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-mat="${escapeHtml(m.id)}">Delete</button>` : ""}
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({
          icon: "boxes",
          title: "No materials found",
          description: "Track vinyl rolls, acrylic sheets, LED modules, PVC ID card blanks, ink, and consumables.",
          actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="empty-add-mat">Add First Material</button>`
        });

        refreshIcons(host);
        host.querySelector("#empty-add-mat")?.addEventListener("click", () => {
          openMaterialModal(null, suppliers, () => { renderMaterialsView(ctx); refreshCounts(); });
        });
        host.querySelectorAll("[data-move-mat]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const mat = materials.find((m) => m.id === btn.dataset.moveMat);
            if (mat) openStockMovementModal(mat, activeWorks, () => { renderMaterialsView(ctx); refreshCounts(); });
          });
        });
        host.querySelectorAll("[data-edit-mat]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const mat = materials.find((m) => m.id === btn.dataset.editMat);
            if (mat) openMaterialModal(mat, suppliers, () => { renderMaterialsView(ctx); refreshCounts(); });
          });
        });
        host.querySelectorAll("[data-del-mat]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!isOwner()) return;
            const mat = materials.find((m) => m.id === btn.dataset.delMat);
            if (!mat) return;
            const res = await confirmAction({
              title: `Delete material "${mat.name}"?`,
              message: "Permanently deletes this material and its movement history (blocked if linked purchase records exist).",
              confirmLabel: "Delete Material",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for deletion"
            });
            if (!res.confirmed) return;
            try {
              const { error } = await client.rpc("rpc_delete_material", {
                p_material_id: mat.id,
                p_reason: res.reason
              });
              if (error) throw error;
              toast("Material deleted.", "success");
              renderMaterialsView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
      } else {
        host.innerHTML = movements.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Date</th><th>Material</th><th>Type</th><th class="num">Qty Delta</th><th>Reference</th><th>Notes</th></tr></thead>
              <tbody>
                ${movements.map((mv) => `
                  <tr>
                    <td class="tabular">${formatDateIN(mv.created_at)}</td>
                    <td><strong>${escapeHtml(mv.inventory_items?.name || "Material")}</strong></td>
                    <td><span class="status-label ${mv.qty_delta >= 0 ? "success" : "warn"}">${escapeHtml(mv.movement_type)}</span></td>
                    <td class="num">${mv.qty_delta > 0 ? "+" : ""}${mv.qty_delta} ${escapeHtml(mv.inventory_items?.unit || "")}</td>
                    <td class="tabular">${escapeHtml(mv.work_entries?.work_ref || mv.purchases?.purchase_ref || "—")}</td>
                    <td>${escapeHtml(mv.notes || "—")}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "history", title: "No stock movements yet", description: "Every purchase receipt, job usage, waste, and adjustment is recorded here." });
      }
    };

    const lowCount = materials.filter((m) => Number(m.current_qty) <= Number(m.min_stock_qty)).length;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Materials &amp; Inventory</h1>
          <p class="page-subtitle">Real shop stock tracking with immutable stock movement records (${lowCount} low-stock alert${lowCount === 1 ? "" : "s"}).</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-outline btn-sm" id="mat-csv-btn"><i data-lucide="download"></i><span>Export CSV</span></button>
          <button type="button" class="btn btn-accent" id="add-mat-btn"><i data-lucide="plus"></i><span>Add Material</span></button>
        </div>
      </div>

      <div class="tabs" id="mat-tabs">
        <button type="button" class="tab-btn active" data-mtab="stock">Current Stock (${materials.length})</button>
        <button type="button" class="tab-btn" data-mtab="movements">Movement Ledger (${movements.length})</button>
      </div>

      <div class="filter-bar" id="mat-filters">
        <div class="search-box"><input type="search" id="mat-search" placeholder="Search material name, category, SKU…"></div>
        <label class="check-row"><input type="checkbox" id="mat-low-filter"><span>Low stock only (${lowCount})</span></label>
      </div>

      <div id="mat-host"></div>
    `;

    refreshIcons(root);
    root.querySelector("#add-mat-btn").addEventListener("click", () => {
      openMaterialModal(null, suppliers, () => { renderMaterialsView(ctx); refreshCounts(); });
    });
    root.querySelector("#mat-csv-btn").addEventListener("click", () => {
      exportCsv(
        "sunil-materials-stock",
        ["Name", "Category", "SKU", "Unit", "On Hand", "Reserved", "Min Stock", "Last Unit Cost (INR)"],
        materials.map((m) => [m.name, m.category, m.sku || "", m.unit, m.current_qty, m.reserved_qty, m.min_stock_qty, m.last_unit_cost])
      );
    });
    root.querySelector("#mat-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mtab]");
      if (!btn) return;
      tab = btn.dataset.mtab;
      root.querySelectorAll("#mat-tabs .tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      root.querySelector("#mat-filters").hidden = tab !== "stock";
      renderBody();
    });
    root.querySelector("#mat-search").addEventListener("input", (e) => { search = e.target.value; renderBody(); });
    root.querySelector("#mat-low-filter").addEventListener("change", (e) => { lowStockOnly = e.target.checked; renderBody(); });

    renderBody();
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

function openSupplierModal(supplier = null, onSaved = null) {
  const isEdit = !!supplier;
  openModal({
    eyebrow: "SUPPLIER DIRECTORY",
    title: isEdit ? `Edit ${supplier.name}` : "Add Supplier",
    html: `
      <form id="supp-form" class="stack-form">
        <div class="form-grid">
          <div class="field span-2"><label>Supplier / Vendor Name *</label><input name="name" type="text" required value="${escapeHtml(supplier?.name || "")}"></div>
          <div class="field"><label>Contact Person</label><input name="contact_person" type="text" value="${escapeHtml(supplier?.contact_person || "")}"></div>
          <div class="field"><label>Phone</label><input name="phone" type="tel" value="${escapeHtml(supplier?.phone || "")}"></div>
          <div class="field"><label>Email</label><input name="email" type="email" value="${escapeHtml(supplier?.email || "")}"></div>
          <div class="field"><label>GSTIN (optional)</label><input name="gstin" type="text" value="${escapeHtml(supplier?.gstin || "")}"></div>
          <div class="field span-2"><label>Address</label><input name="address" type="text" value="${escapeHtml(supplier?.address || "")}"></div>
          <div class="field span-2"><label>Notes</label><textarea name="notes" rows="2">${escapeHtml(supplier?.notes || "")}</textarea></div>
        </div>
        <div class="modal-actions"><button type="submit" class="btn btn-primary" id="supp-submit">${isEdit ? "Update Supplier" : "Save Supplier"}</button></div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector("#supp-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#supp-submit");
        const fd = new FormData(e.currentTarget);
        const client = getSupabaseClient();
        btn.disabled = true;
        try {
          const payload = {
            name: String(fd.get("name") || "").trim(),
            contact_person: String(fd.get("contact_person") || "").trim() || null,
            phone: String(fd.get("phone") || "").trim() || null,
            email: String(fd.get("email") || "").trim() || null,
            gstin: String(fd.get("gstin") || "").trim() || null,
            address: String(fd.get("address") || "").trim() || null,
            notes: String(fd.get("notes") || "").trim() || null
          };
          if (isEdit) {
            const { error } = await client.from("suppliers").update(payload).eq("id", supplier.id);
            if (error) throw error;
          } else {
            const { error } = await client.from("suppliers").insert(payload);
            if (error) throw error;
          }
          toast("Supplier saved.", "success");
          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

function openPurchaseModal(suppliers = [], materials = [], onSaved = null) {
  openModal({
    eyebrow: "MATERIAL PURCHASE",
    title: "New Material Purchase",
    html: `
      <form id="pur-form" class="stack-form">
        <div class="form-grid">
          <div class="field">
            <label>Supplier *</label>
            <select name="supplier_id" required>
              <option value="">Select supplier…</option>
              ${suppliers.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Invoice / Bill No</label>
            <input name="invoice_no" type="text" placeholder="Supplier bill number">
          </div>
          <div class="field">
            <label>Purchase Date *</label>
            <input name="purchase_date" type="date" value="${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}" required>
          </div>
          <div class="field">
            <label>Invoice Attachment (optional)</label>
            <input name="attachment" type="file" accept="image/jpeg,image/png,image/webp,application/pdf">
          </div>
        </div>

        <div class="panel" style="margin:4px 0">
          <div class="panel-header">
            <h3 class="panel-title">Material Line Items</h3>
            <button type="button" class="btn btn-outline btn-sm" id="add-pur-line">+ Add Line</button>
          </div>
          <div id="pur-lines" class="stack-form"></div>
        </div>

        <label class="check-row">
          <input type="checkbox" name="receive_now" checked>
          <span>Receive into inventory immediately</span>
        </label>

        <div class="form-grid">
          <div class="field">
            <label>Amount Paid Now (₹)</label>
            <input name="paid_now" type="number" step="0.01" min="0" value="0">
          </div>
          <div class="field">
            <label>Payment Method</label>
            <select name="payment_method">
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="bank_transfer">Bank Transfer</option>
            </select>
          </div>
        </div>

        <div class="modal-actions">
          <button type="submit" class="btn btn-accent" id="pur-submit">Save Purchase</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const linesHost = body.querySelector("#pur-lines");
      const addLine = () => {
        const row = document.createElement("div");
        row.className = "filter-bar";
        row.style.marginBottom = "0";
        row.innerHTML = `
          <select class="pl-mat" required style="flex:2">
            <option value="">Select material…</option>
            ${materials.map((m) => `<option value="${escapeHtml(m.id)}" data-cost="${m.last_unit_cost}">${escapeHtml(m.name)} (${escapeHtml(m.unit)})</option>`).join("")}
          </select>
          <input class="pl-qty" type="number" step="0.01" min="0.01" placeholder="Qty" required style="width:90px">
          <input class="pl-cost" type="number" step="0.01" min="0" placeholder="Unit ₹" required style="width:105px">
          <button type="button" class="icon-btn pl-del" title="Remove"><i data-lucide="trash-2"></i></button>
        `;
        row.querySelector(".pl-mat").addEventListener("change", (e) => {
          const opt = e.target.selectedOptions[0];
          const cost = opt?.dataset.cost;
          if (cost && !row.querySelector(".pl-cost").value) row.querySelector(".pl-cost").value = cost;
        });
        row.querySelector(".pl-del").addEventListener("click", () => row.remove());
        linesHost.appendChild(row);
        refreshIcons(row);
      };
      addLine();
      body.querySelector("#add-pur-line").addEventListener("click", addLine);

      body.querySelector("#pur-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#pur-submit");
        const fd = new FormData(e.currentTarget);
        const items = [...linesHost.children].map((row) => ({
          material_id: row.querySelector(".pl-mat").value,
          qty: Number(row.querySelector(".pl-qty").value || 0),
          unit_cost: Number(row.querySelector(".pl-cost").value || 0)
        })).filter((i) => i.material_id && i.qty > 0);

        if (!items.length) {
          toast("Add at least one material line item.", "error");
          return;
        }
        const totalAmount = items.reduce((s, i) => s + i.qty * i.unit_cost, 0);
        const client = getSupabaseClient();
        btn.disabled = true;
        try {
          let attachmentPath = null;
          const file = fd.get("attachment");
          if (file && file.name) {
            const uploaded = await uploadShopFile(file, "purchases");
            attachmentPath = uploaded.path;
          }
          const { data: pur, error: pErr } = await client
            .from("purchases")
            .insert({
              supplier_id: String(fd.get("supplier_id")),
              invoice_no: String(fd.get("invoice_no") || "").trim() || null,
              purchase_date: String(fd.get("purchase_date")),
              total_amount: Math.round(totalAmount * 100) / 100,
              attachment_path: attachmentPath,
              status: "ordered"
            })
            .select("*")
            .single();
          if (pErr) throw pErr;

          const { error: iErr } = await client
            .from("purchase_items")
            .insert(items.map((i) => ({ ...i, purchase_id: pur.id })));
          if (iErr) throw iErr;

          if (fd.get("receive_now") === "on") {
            const { error: rErr } = await client.rpc("rpc_receive_purchase", {
              p_purchase_id: pur.id,
              p_paid_now: Number(fd.get("paid_now") || 0),
              p_payment_method: String(fd.get("payment_method") || "cash")
            });
            if (rErr) throw rErr;
          }

          toast("Purchase recorded.", "success");
          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message || "Failed to save purchase.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

export async function renderSuppliersView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Suppliers &amp; Purchases…</div>`;
  const client = getSupabaseClient();

  try {
    const [
      { data: suppliers = [], error: sErr },
      { data: purchases = [], error: pErr },
      { data: materials = [] }
    ] = await Promise.all([
      client.from("suppliers").select("*").order("name"),
      client.from("purchases").select("*, suppliers(name), purchase_items(qty,unit_cost,inventory_items(name,unit))").order("purchase_date", { ascending: false }),
      client.from("inventory_items").select("id,name,unit,last_unit_cost").eq("is_active", true).order("name")
    ]);
    if (sErr) throw sErr;
    if (pErr) throw pErr;

    let tab = "purchases";

    const renderBody = () => {
      const host = root.querySelector("#supp-host");
      if (tab === "purchases") {
        host.innerHTML = purchases.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Supplier &amp; Items</th><th>Status</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Balance</th><th class="actions">Actions</th></tr></thead>
              <tbody>
                ${purchases.map((p) => {
                  const due = Math.max(0, Number(p.total_amount) - Number(p.amount_paid));
                  const itemList = (p.purchase_items || []).map((pi) => `${pi.inventory_items?.name || "Item"} (${pi.qty})`).join(", ");
                  return `
                    <tr>
                      <td class="tabular"><strong>${escapeHtml(p.purchase_ref)}</strong>${p.invoice_no ? `<div class="muted" style="font-size:11px">Inv: ${escapeHtml(p.invoice_no)}</div>` : ""}</td>
                      <td class="tabular">${formatDateIN(p.purchase_date)}</td>
                      <td><strong>${escapeHtml(p.suppliers?.name || "Supplier")}</strong><div class="muted" style="font-size:11px">${escapeHtml(itemList || "No items")}</div></td>
                      <td><span class="status-label ${statusTone(p.status)}">${escapeHtml(p.status)}</span></td>
                      <td class="num">${formatINR(p.total_amount)}</td>
                      <td class="num">${formatINR(p.amount_paid)}</td>
                      <td class="num ${due > 0 ? "text-danger" : ""}">${formatINR(due)}</td>
                      <td class="actions">
                        ${p.attachment_path ? `<button type="button" class="btn btn-ghost btn-sm" data-open-pur-file="${escapeHtml(p.attachment_path)}">Bill</button>` : ""}
                        ${p.status === "ordered" ? `<button type="button" class="btn btn-teal btn-sm" data-rec-pur="${escapeHtml(p.id)}">Receive Stock</button>` : ""}
                        ${due > 0 ? `<button type="button" class="btn btn-outline btn-sm" data-pay-pur="${escapeHtml(p.id)}">Pay</button>` : ""}
                        ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-pur="${escapeHtml(p.id)}">Delete</button>` : ""}
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "truck", title: "No material purchases recorded", description: "Create a purchase record to receive stock into inventory and track supplier dues." });

        host.querySelectorAll("[data-open-pur-file]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            try {
              const url = await getShopFileSignedUrl(btn.dataset.openPurFile);
              if (url) openExternalSafe(url);
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
        host.querySelectorAll("[data-rec-pur]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              const { error } = await client.rpc("rpc_receive_purchase", {
                p_purchase_id: btn.dataset.recPur,
                p_paid_now: 0,
                p_payment_method: "cash"
              });
              if (error) throw error;
              toast("Stock received into inventory.", "success");
              renderSuppliersView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
              btn.disabled = false;
            }
          });
        });
        host.querySelectorAll("[data-pay-pur]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const p = purchases.find((item) => item.id === btn.dataset.payPur);
            if (p) openExpenseModal({ purchase: p, onSaved: () => { renderSuppliersView(ctx); refreshCounts(); } });
          });
        });
        host.querySelectorAll("[data-del-pur]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!isOwner()) return;
            const p = purchases.find((item) => item.id === btn.dataset.delPur);
            if (!p) return;
            const res = await confirmAction({
              title: `Delete purchase ${p.purchase_ref}?`,
              message: "Permanently deletes this purchase invoice and rolls back received inventory quantities.",
              confirmLabel: "Delete Purchase",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for deletion"
            });
            if (!res.confirmed) return;
            try {
              const { data, error } = await client.rpc("rpc_delete_purchase", {
                p_purchase_id: p.id,
                p_reason: res.reason
              });
              if (error) throw error;
              if (data?.attachment_path) {
                await deleteShopFiles([data.attachment_path]).catch(() => {});
              }
              toast("Purchase deleted.", "success");
              renderSuppliersView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
      } else {
        host.innerHTML = suppliers.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Supplier</th><th>Contact</th><th>GSTIN / Address</th><th class="num">Total Purchased</th><th class="num">Balance Due</th><th class="actions">Actions</th></tr></thead>
              <tbody>
                ${suppliers.map((s) => {
                  const sp = purchases.filter((p) => p.supplier_id === s.id && p.status !== "cancelled");
                  const tot = sp.reduce((sum, p) => sum + Number(p.total_amount || 0), 0);
                  const due = sp.reduce((sum, p) => sum + Math.max(0, Number(p.total_amount) - Number(p.amount_paid)), 0);
                  return `
                    <tr>
                      <td><strong>${escapeHtml(s.name)}</strong>${s.contact_person ? `<div class="muted" style="font-size:11px">${escapeHtml(s.contact_person)}</div>` : ""}</td>
                      <td class="tabular">${escapeHtml(s.phone || "—")}${s.email ? `<div class="muted" style="font-size:11px">${escapeHtml(s.email)}</div>` : ""}</td>
                      <td>${escapeHtml(s.gstin || "—")}${s.address ? `<div class="muted" style="font-size:11px">${escapeHtml(s.address)}</div>` : ""}</td>
                      <td class="num">${formatINR(tot)}</td>
                      <td class="num ${due > 0 ? "text-danger" : ""}">${formatINR(due)}</td>
                      <td class="actions">
                        <button type="button" class="btn btn-ghost btn-sm" data-edit-supp="${escapeHtml(s.id)}">Edit</button>
                        ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-supp="${escapeHtml(s.id)}">Delete</button>` : ""}
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "truck", title: "No suppliers yet", description: "Add your vinyl, acrylic, LED, steel, and printing material vendors." });

        host.querySelectorAll("[data-edit-supp]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const s = suppliers.find((item) => item.id === btn.dataset.editSupp);
            if (s) openSupplierModal(s, () => renderSuppliersView(ctx));
          });
        });
        host.querySelectorAll("[data-del-supp]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!isOwner()) return;
            const s = suppliers.find((item) => item.id === btn.dataset.delSupp);
            if (!s) return;
            const res = await confirmAction({
              title: `Delete supplier "${s.name}"?`,
              message: "Permanently deletes this supplier (blocked if linked purchases or expenses exist).",
              confirmLabel: "Delete Supplier",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for deletion"
            });
            if (!res.confirmed) return;
            try {
              const { error } = await client.rpc("rpc_delete_supplier", {
                p_supplier_id: s.id,
                p_reason: res.reason
              });
              if (error) throw error;
              toast("Supplier deleted.", "success");
              renderSuppliersView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
      }
    };

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Suppliers &amp; Purchases</h1>
          <p class="page-subtitle">Manage material vendors, purchase invoices, transactional stock receiving, and supplier dues.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-outline" id="add-supp-btn"><i data-lucide="user-plus"></i><span>Add Supplier</span></button>
          <button type="button" class="btn btn-accent" id="add-pur-btn"><i data-lucide="plus"></i><span>New Purchase</span></button>
        </div>
      </div>

      <div class="tabs" id="supp-tabs">
        <button type="button" class="tab-btn active" data-stab="purchases">Purchases (${purchases.length})</button>
        <button type="button" class="tab-btn" data-stab="suppliers">Suppliers (${suppliers.length})</button>
      </div>

      <div id="supp-host"></div>
    `;

    refreshIcons(root);
    root.querySelector("#add-supp-btn").addEventListener("click", () => openSupplierModal(null, () => renderSuppliersView(ctx)));
    root.querySelector("#add-pur-btn").addEventListener("click", () => {
      if (!suppliers.length || !materials.length) {
        toast("Add at least one supplier and one material before creating a purchase.", "error");
        return;
      }
      openPurchaseModal(suppliers, materials, () => { renderSuppliersView(ctx); refreshCounts(); });
    });
    root.querySelector("#supp-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-stab]");
      if (!btn) return;
      tab = btn.dataset.stab;
      root.querySelectorAll("#supp-tabs .tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderBody();
    });

    renderBody();
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

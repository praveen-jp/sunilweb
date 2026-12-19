import {
  escapeHtml,
  formatDateIN,
  formatINR,
  statusTone,
  t,
  todayIST
} from "./i18n.js";
import { getSupabaseClient, isOwner, isSchemaMissingError } from "./supabase.js";
import {
  confirmAction,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  toast
} from "./ui.js";
import { openExpenseModal } from "./finance.js";
import { openPaymentModal, openWorkDrawer, openWorkModal } from "./work.js";

function netPay(p) {
  return p.entry_type === "refund" || p.entry_type === "reversal" ? -Number(p.amount || 0) : Number(p.amount || 0);
}
function netExp(e) {
  return e.category === "reversal" ? -Number(e.amount || 0) : Number(e.amount || 0);
}

export async function renderDashboardView(ctx) {
  const { root, navigate, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Shop &amp; Web Overview…</div>`;
  const client = getSupabaseClient();
  const today = todayIST();

  try {
    const [
      { data: works = [], error: wErr },
      { data: todayPayments = [], error: pErr },
      { data: todayExpenses = [], error: eErr },
      { data: materials = [], error: mErr },
      { data: purchases = [], error: puErr },
      { data: reminders = [], error: rErr },
      { data: closing },
      { data: enquiries = [] }
    ] = await Promise.all([
      client.from("work_financial_summary").select("*").order("expected_completion_date", { ascending: true, nullsFirst: false }),
      client.from("payments").select("*").eq("payment_date", today),
      client.from("expenses").select("*").eq("expense_date", today),
      client.from("inventory_items").select("id,name,current_qty,min_stock_qty,unit").eq("is_active", true),
      client.from("purchases").select("id,total_amount,amount_paid,status").neq("status", "cancelled"),
      client.from("reminders").select("*").eq("is_completed", false).order("due_date", { ascending: true }).limit(20),
      client.from("daily_closings").select("is_closed,opening_checklist,closing_checklist").eq("closing_date", today).maybeSingle(),
      client.from("enquiries").select("id,status").in("status", ["new", "reviewed"])
    ]);

    if (wErr) throw wErr;
    if (pErr) throw pErr;
    if (eErr) throw eErr;
    if (mErr) throw mErr;
    if (puErr) throw puErr;
    if (rErr) throw rErr;

    const newToday = works.filter((w) => w.date_received === today).length;
    const pendingCount = works.filter((w) => ["received", "pending"].includes(w.status)).length;
    const ongoingCount = works.filter((w) => ["started", "in_progress", "waiting_materials", "waiting_customer", "on_hold"].includes(w.status)).length;
    const completedCount = works.filter((w) => w.status === "completed").length;
    const awaitingDelivery = works.filter((w) => w.status === "ready_for_delivery").length;
    const overdueWorks = works.filter((w) =>
      w.expected_completion_date &&
      w.expected_completion_date < today &&
      !["delivered", "cancelled", "completed", "ready_for_delivery"].includes(w.status)
    );

    const todayCol = todayPayments.reduce((s, p) => s + netPay(p), 0);
    const todayExp = todayExpenses.reduce((s, e) => s + netExp(e), 0);
    const customerDues = works.filter((w) => w.status !== "cancelled").reduce((s, w) => s + Number(w.balance_due || 0), 0);
    const supplierDues = purchases.reduce((s, p) => s + Math.max(0, Number(p.total_amount) - Number(p.amount_paid)), 0);
    const lowStock = materials.filter((m) => Number(m.current_qty) <= Number(m.min_stock_qty));

    const openDone = closing?.opening_checklist && Object.values(closing.opening_checklist).some(Boolean);
    const closeStatus = closing?.is_closed ? "Day Closed" : openDone ? "Opening Checked · Open" : "Opening Checklist Pending";

    const priorityWorks = works
      .filter((w) => !["delivered", "cancelled"].includes(w.status))
      .slice(0, 8);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Business Overview</h1>
          <p class="page-subtitle">Live shop operations &amp; website status for ${formatDateIN(today)} (IST).</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-outline btn-sm" id="dash-exp-btn"><i data-lucide="receipt"></i><span>Log Expense</span></button>
          <button type="button" class="btn btn-outline btn-sm" id="dash-pay-btn"><i data-lucide="indian-rupee"></i><span>Record Payment</span></button>
          <button type="button" class="btn btn-accent btn-sm" id="dash-work-btn"><i data-lucide="plus"></i><span>Walk-In Work</span></button>
        </div>
      </div>

      <div class="notice-bar">
        <div>
          <strong>Daily Status:</strong> ${escapeHtml(closeStatus)}
          <span class="muted" style="margin-left:8px">· ${enquiries.length} open website/WhatsApp enquir${enquiries.length === 1 ? "y" : "ies"}</span>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="dash-open-closing">Daily Opening &amp; Closing</button>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card"><span class="kpi-label">Today's New Work</span><strong class="kpi-value">${newToday}</strong><span class="kpi-sub">Pending: ${pendingCount} · Ongoing: ${ongoingCount}</span></div>
        <div class="kpi-card ${overdueWorks.length ? "danger" : ""}"><span class="kpi-label">Overdue &amp; Delivery Queue</span><strong class="kpi-value">${overdueWorks.length} overdue</strong><span class="kpi-sub">Completed: ${completedCount} · Awaiting delivery: ${awaitingDelivery}</span></div>
        <div class="kpi-card teal"><span class="kpi-label">Today's Collections</span><strong class="kpi-value">${formatINR(todayCol)}</strong><span class="kpi-sub">Today's expenses: ${formatINR(todayExp)}</span></div>
        <div class="kpi-card ${customerDues > 0 ? "warn" : ""}"><span class="kpi-label">Dues &amp; Stock Alerts</span><strong class="kpi-value">${formatINR(customerDues)}</strong><span class="kpi-sub">Supplier dues: ${formatINR(supplierDues)} · Low stock: ${lowStock.length}</span></div>
      </div>

      <div class="split-asym">
        <section class="panel">
          <div class="panel-header">
            <h3 class="panel-title">Active Shop Work Queue</h3>
            <button type="button" class="btn btn-ghost btn-sm" id="dash-all-work">View All</button>
          </div>
          ${priorityWorks.length ? `
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Ref</th><th>Customer &amp; Work</th><th>Due</th><th>Status</th><th class="num">Due ₹</th></tr></thead>
                <tbody>
                  ${priorityWorks.map((w) => {
                    const over = w.expected_completion_date && w.expected_completion_date < today && !["completed", "ready_for_delivery"].includes(w.status);
                    return `
                      <tr>
                        <td class="tabular"><button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)}</button></td>
                        <td><strong>${escapeHtml(w.title)}</strong><div class="muted" style="font-size:11px">${escapeHtml(w.customer_name)} · ${escapeHtml(w.work_category)}</div></td>
                        <td class="tabular ${over ? "text-danger" : ""}">${w.expected_completion_date ? formatDateIN(w.expected_completion_date) : "—"}</td>
                        <td><span class="status-label ${over ? "danger" : statusTone(w.status)}">${escapeHtml(t(`workStatuses.${w.status}`, w.status))}</span></td>
                        <td class="num">${formatINR(w.balance_due)}</td>
                      </tr>
                    `;
                  }).join("")}
                </tbody>
              </table>
            </div>
          ` : renderEmptyState({ icon: "clipboard-list", title: "No active shop work", description: "Use Walk-In Work to log a new job." })}
        </section>

        <div class="stack-form">
          <section class="panel" style="margin-bottom:0">
            <div class="panel-header">
              <h3 class="panel-title">Low Stock Materials (${lowStock.length})</h3>
              <button type="button" class="btn btn-ghost btn-sm" id="dash-all-mat">Inventory</button>
            </div>
            ${lowStock.length ? `
              <ul class="list-clean">
                ${lowStock.slice(0, 6).map((m) => `
                  <li>
                    <span>${escapeHtml(m.name)}</span>
                    <strong class="tabular text-danger">${m.current_qty} / min ${m.min_stock_qty} ${escapeHtml(m.unit)}</strong>
                  </li>
                `).join("")}
              </ul>
            ` : `<p class="muted" style="margin:0">All tracked materials are above minimum stock levels.</p>`}
          </section>

          <section class="panel" style="margin-bottom:0">
            <div class="panel-header">
              <h3 class="panel-title">Upcoming Reminders (${reminders.length})</h3>
              <button type="button" class="btn btn-ghost btn-sm" id="dash-all-rem">Manage</button>
            </div>
            ${reminders.length ? `
              <ul class="list-clean">
                ${reminders.slice(0, 6).map((r) => `
                  <li>
                    <div>
                      <strong>${escapeHtml(r.title)}</strong>
                      <div class="muted" style="font-size:11px">${escapeHtml(r.reminder_type.replace("_", " "))}</div>
                    </div>
                    <span class="tabular ${r.due_date < today ? "text-danger" : "muted"}">${formatDateIN(r.due_date)}</span>
                  </li>
                `).join("")}
              </ul>
            ` : `<p class="muted" style="margin:0">No pending custom reminders.</p>`}
          </section>
        </div>
      </div>
    `;

    refreshIcons(root);
    root.querySelector("#dash-work-btn").addEventListener("click", () => {
      openWorkModal({ quickWalkIn: true, onSaved: () => { renderDashboardView(ctx); refreshCounts(); } });
    });
    root.querySelector("#dash-pay-btn").addEventListener("click", () => {
      openPaymentModal({ defaultType: "walk_in_sale", onSaved: () => { renderDashboardView(ctx); refreshCounts(); } });
    });
    root.querySelector("#dash-exp-btn").addEventListener("click", () => {
      openExpenseModal({ onSaved: () => { renderDashboardView(ctx); refreshCounts(); } });
    });
    root.querySelector("#dash-open-closing").addEventListener("click", () => navigate("closing"));
    root.querySelector("#dash-all-work").addEventListener("click", () => navigate("work"));
    root.querySelector("#dash-all-mat").addEventListener("click", () => navigate("materials"));
    root.querySelector("#dash-all-rem").addEventListener("click", () => navigate("reminders"));
    root.querySelectorAll("[data-open-work]").forEach((btn) => {
      btn.addEventListener("click", () => openWorkDrawer(btn.dataset.openWork, () => { renderDashboardView(ctx); refreshCounts(); }));
    });
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

export async function renderRemindersView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Reminders…</div>`;
  const client = getSupabaseClient();
  const today = todayIST();

  try {
    const [{ data: reminders = [], error }, { data: overdueWorks = [] }, { data: lowMats = [] }] = await Promise.all([
      client.from("reminders").select("*").order("is_completed").order("due_date"),
      client.from("work_financial_summary").select("id,work_ref,title,customer_name,expected_completion_date,status").lte("expected_completion_date", today).not("status", "in", "(delivered,cancelled,completed,ready_for_delivery)"),
      client.from("inventory_items").select("id,name,current_qty,min_stock_qty,unit").eq("is_active", true)
    ]);
    if (error) throw error;

    const autoLow = lowMats.filter((m) => Number(m.current_qty) <= Number(m.min_stock_qty));

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Reminders &amp; Alerts</h1>
          <p class="page-subtitle">Automatic due-work &amp; low-stock alerts paired with custom shop reminders.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-accent" id="add-rem-btn"><i data-lucide="plus"></i><span>Add Reminder</span></button>
        </div>
      </div>

      <div class="split-2">
        <section class="panel">
          <div class="panel-header"><h3 class="panel-title">Live Work Due / Overdue (${overdueWorks.length})</h3></div>
          ${overdueWorks.length ? `
            <ul class="list-clean">
              ${overdueWorks.map((w) => `
                <li>
                  <div>
                    <button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)} · ${escapeHtml(w.title)}</button>
                    <div class="muted" style="font-size:11px">${escapeHtml(w.customer_name)}</div>
                  </div>
                  <span class="tabular ${w.expected_completion_date < today ? "text-danger" : "text-warn"}">${formatDateIN(w.expected_completion_date)}</span>
                </li>
              `).join("")}
            </ul>
          ` : `<p class="muted">No work due today or overdue.</p>`}
        </section>

        <section class="panel">
          <div class="panel-header"><h3 class="panel-title">Low Stock Alerts (${autoLow.length})</h3></div>
          ${autoLow.length ? `
            <ul class="list-clean">
              ${autoLow.map((m) => `
                <li>
                  <span>${escapeHtml(m.name)}</span>
                  <strong class="tabular text-danger">${m.current_qty} / min ${m.min_stock_qty} ${escapeHtml(m.unit)}</strong>
                </li>
              `).join("")}
            </ul>
          ` : `<p class="muted">No materials below minimum stock.</p>`}
        </section>
      </div>

      <section class="panel">
        <div class="panel-header"><h3 class="panel-title">Custom Shop Reminders (${reminders.length})</h3></div>
        ${reminders.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Reminder</th><th>Type</th><th>Due Date</th><th>Status</th><th class="actions">Actions</th></tr></thead>
              <tbody>
                ${reminders.map((r) => `
                  <tr>
                    <td><strong>${escapeHtml(r.title)}</strong>${r.notes ? `<div class="muted" style="font-size:11px">${escapeHtml(r.notes)}</div>` : ""}</td>
                    <td>${escapeHtml(r.reminder_type.replace("_", " "))}</td>
                    <td class="tabular">${formatDateIN(r.due_date)}</td>
                    <td><span class="status-label ${r.is_completed ? "success" : r.due_date < today ? "danger" : "warn"}">${r.is_completed ? "Completed" : r.due_date < today ? "Overdue" : "Pending"}</span></td>
                    <td class="actions">
                      <button type="button" class="btn btn-outline btn-sm" data-toggle-rem="${escapeHtml(r.id)}" data-done="${r.is_completed ? "1" : "0"}">${r.is_completed ? "Reopen" : "Mark Done"}</button>
                      ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-rem="${escapeHtml(r.id)}">Delete</button>` : ""}
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "bell", title: "No custom reminders", description: "Create follow-up reminders for customer quotes, supplier payments, or machine servicing." })}
      </section>
    `;

    refreshIcons(root);
    root.querySelector("#add-rem-btn").addEventListener("click", () => {
      openModal({
        eyebrow: "REMINDERS",
        title: "Add Reminder",
        html: `
          <form id="rem-form" class="stack-form">
            <div class="field"><label>Title *</label><input name="title" type="text" required placeholder="e.g. Call customer for LED board installation date"></div>
            <div class="form-grid">
              <div class="field"><label>Type</label><select name="reminder_type"><option value="general">General</option><option value="customer_followup">Customer Follow-up</option><option value="work_due">Work Due</option><option value="supplier_due">Supplier Payment</option><option value="low_stock">Material Reorder</option></select></div>
              <div class="field"><label>Due Date *</label><input name="due_date" type="date" value="${today}" required></div>
            </div>
            <div class="field"><label>Notes</label><textarea name="notes" rows="2"></textarea></div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary">Save Reminder</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector("#rem-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const { error: insErr } = await client.from("reminders").insert({
              title: String(fd.get("title") || "").trim(),
              reminder_type: String(fd.get("reminder_type")),
              due_date: String(fd.get("due_date")),
              notes: String(fd.get("notes") || "").trim()
            });
            if (insErr) { toast(insErr.message, "error"); return; }
            toast("Reminder saved.", "success");
            close();
            renderRemindersView(ctx);
            refreshCounts();
          });
        }
      });
    });

    root.querySelectorAll("[data-open-work]").forEach((b) => {
      b.addEventListener("click", () => openWorkDrawer(b.dataset.openWork, () => renderRemindersView(ctx)));
    });
    root.querySelectorAll("[data-toggle-rem]").forEach((b) => {
      b.addEventListener("click", async () => {
        const done = b.dataset.done === "1";
        const { error: updErr } = await client
          .from("reminders")
          .update({ is_completed: !done, completed_at: !done ? new Date().toISOString() : null })
          .eq("id", b.dataset.toggleRem);
        if (updErr) { toast(updErr.message, "error"); return; }
        renderRemindersView(ctx);
        refreshCounts();
      });
    });
    root.querySelectorAll("[data-del-rem]").forEach((b) => {
      b.addEventListener("click", async () => {
        if (!isOwner()) return;
        const res = await confirmAction({
          title: "Delete reminder?",
          message: "Permanently deletes this custom shop reminder.",
          confirmLabel: "Delete Reminder",
          danger: true
        });
        if (!res.confirmed) return;
        const { error: delErr } = await client.from("reminders").delete().eq("id", b.dataset.delRem);
        if (delErr) { toast(delErr.message, "error"); return; }
        toast("Reminder deleted.", "success");
        renderRemindersView(ctx);
        refreshCounts();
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

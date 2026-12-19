import {
  escapeHtml,
  formatDateIN,
  formatINR,
  monthStartIST,
  t,
  todayIST
} from "./i18n.js";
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
  printCurrentReport,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  toast
} from "./ui.js";
import { openPaymentModal, openWorkDrawer } from "./work.js";

function signedNetPayment(p) {
  if (p.entry_type === "refund" || p.entry_type === "reversal") return -Number(p.amount || 0);
  return Number(p.amount || 0);
}

function signedNetExpense(e) {
  if (e.category === "reversal") return -Number(e.amount || 0);
  return Number(e.amount || 0);
}

export async function openExpenseModal({ supplier = null, purchase = null, work = null, defaultDate = null, onSaved = null } = {}) {
  const client = getSupabaseClient();
  const { data: suppliers = [] } = await client.from("suppliers").select("id,name").order("name");
  const defaultCategory = supplier || purchase ? "supplier_payment" : "material";
  const defaultBalance = purchase ? Math.max(0, Number(purchase.total_amount) - Number(purchase.amount_paid)) : "";

  openModal({
    eyebrow: "SHOP EXPENSE / SUPPLIER PAYMENT",
    title: purchase ? `Pay Supplier · ${purchase.purchase_ref}` : "Record Expense",
    html: `
      <form id="expense-modal-form" class="stack-form">
        <div class="form-grid">
          <div class="field">
            <label for="ex-cat">Expense Category</label>
            <select id="ex-cat" name="category">
              ${Object.entries(t("expenseCategories"))
                .filter(([k]) => k !== "reversal")
                .map(([key, label]) => `<option value="${key}" ${defaultCategory === key ? "selected" : ""}>${escapeHtml(label)}</option>`)
                .join("")}
            </select>
          </div>
          <div class="field">
            <label for="ex-method">Payment Method</label>
            <select id="ex-method" name="payment_method">
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div class="field">
            <label for="ex-amount">Amount (₹) *</label>
            <input id="ex-amount" name="amount" type="number" step="0.01" min="1" required value="${escapeHtml(defaultBalance)}">
          </div>
          <div class="field">
            <label for="ex-date">Date</label>
            <input id="ex-date" name="expense_date" type="date" value="${escapeHtml(defaultDate || todayIST())}" required>
          </div>
          <div class="field span-2">
            <label for="ex-supplier">Supplier (optional)</label>
            <select id="ex-supplier" name="supplier_id">
              <option value="">-- Not linked to a supplier --</option>
              ${suppliers.map((s) => `<option value="${escapeHtml(s.id)}" ${(supplier?.id || purchase?.supplier_id) === s.id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}
            </select>
          </div>
          <div class="field span-2">
            <label for="ex-desc">Description *</label>
            <input id="ex-desc" name="description" type="text" required value="${escapeHtml(purchase ? `Payment for ${purchase.purchase_ref}` : "")}" placeholder="e.g. Monthly electricity bill, vinyl roll purchase">
          </div>
          <div class="field span-2">
            <label for="ex-file">Bill / Receipt Attachment (optional)</label>
            <input id="ex-file" name="attachment" type="file" accept="image/jpeg,image/png,image/webp,application/pdf">
          </div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary" id="ex-submit">Record Expense</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector("#expense-modal-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = body.querySelector("#ex-submit");
        const fd = new FormData(e.currentTarget);
        btn.disabled = true;
        try {
          let attachmentPath = null;
          const file = fd.get("attachment");
          if (file && file.name) {
            const uploaded = await uploadShopFile(file, "expenses");
            attachmentPath = uploaded.path;
          }
          const { error } = await client.rpc("rpc_record_expense", {
            p_category: String(fd.get("category")),
            p_amount: Number(fd.get("amount")),
            p_payment_method: String(fd.get("payment_method")),
            p_expense_date: String(fd.get("expense_date") || todayIST()),
            p_description: String(fd.get("description") || "").trim(),
            p_supplier_id: String(fd.get("supplier_id") || "") || null,
            p_purchase_id: purchase?.id || null,
            p_work_id: work?.id || null,
            p_attachment_path: attachmentPath
          });
          if (error) throw error;
          toast("Expense recorded in ledger.", "success");
          close();
          if (onSaved) onSaved();
        } catch (err) {
          toast(err.message || "Failed to record expense.", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

export async function renderFinanceView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Finance &amp; Cashbook…</div>`;
  const client = getSupabaseClient();
  const today = todayIST();

  try {
    const [
      { data: payments = [], error: pErr },
      { data: expenses = [], error: eErr },
      { data: works = [], error: wErr },
      { data: purchases = [], error: puErr }
    ] = await Promise.all([
      client.from("payments").select("*, customers(name), work_entries(work_ref,title)").order("payment_date", { ascending: false }).order("created_at", { ascending: false }),
      client.from("expenses").select("*, suppliers(name), purchases(purchase_ref)").order("expense_date", { ascending: false }).order("created_at", { ascending: false }),
      client.from("work_financial_summary").select("*").order("date_received", { ascending: false }),
      client.from("purchases").select("*, suppliers(name)").neq("status", "cancelled").order("purchase_date", { ascending: false })
    ]);
    if (pErr) throw pErr;
    if (eErr) throw eErr;
    if (wErr) throw wErr;
    if (puErr) throw puErr;

    let activeTab = ctx.financeTab || "cashbook";
    let cashbookDate = today;
    let reportMonth = today.slice(0, 7);

    const renderTabBody = () => {
      const host = root.querySelector("#finance-tab-host");

      if (activeTab === "cashbook") {
        const dayPayments = payments.filter((p) => p.payment_date === cashbookDate);
        const dayExpenses = expenses.filter((e) => e.expense_date === cashbookDate);

        const byMethodIn = { cash: 0, upi: 0, bank_transfer: 0, other: 0 };
        const byMethodOut = { cash: 0, upi: 0, bank_transfer: 0, other: 0 };
        for (const p of dayPayments) byMethodIn[p.payment_method] = (byMethodIn[p.payment_method] || 0) + signedNetPayment(p);
        for (const e of dayExpenses) byMethodOut[e.payment_method] = (byMethodOut[e.payment_method] || 0) + signedNetExpense(e);

        const totalIn = Object.values(byMethodIn).reduce((a, b) => a + b, 0);
        const totalOut = Object.values(byMethodOut).reduce((a, b) => a + b, 0);

        const combined = [
          ...dayPayments.map((p) => ({
            date: p.payment_date,
            ref: p.receipt_ref,
            direction: "IN",
            party: p.customers?.name || "Walk-in / Shop",
            detail: `${t(`paymentTypes.${p.entry_type}`, p.entry_type)}${p.work_entries?.work_ref ? ` · ${p.work_entries.work_ref}` : ""}${p.reference_note ? ` (${p.reference_note})` : ""}`,
            method: t(`paymentMethods.${p.payment_method}`, p.payment_method),
            amount: signedNetPayment(p)
          })),
          ...dayExpenses.map((e) => ({
            date: e.expense_date,
            ref: e.expense_ref,
            direction: "OUT",
            party: e.suppliers?.name || "Shop Expense",
            detail: `${t(`expenseCategories.${e.category}`, e.category)} · ${e.description}`,
            method: t(`paymentMethods.${e.payment_method}`, e.payment_method),
            amount: -signedNetExpense(e)
          }))
        ];

        host.innerHTML = `
          <div class="filter-bar">
            <label for="cb-date" style="font-weight:600;font-size:12px">Cashbook Date:</label>
            <input type="date" id="cb-date" value="${cashbookDate}">
            <button type="button" class="btn btn-outline btn-sm" id="cb-export-csv"><i data-lucide="download"></i><span>Export Day CSV</span></button>
          </div>

          <div class="kpi-grid">
            <div class="kpi-card teal"><span class="kpi-label">Collections (${formatDateIN(cashbookDate)})</span><strong class="kpi-value">${formatINR(totalIn)}</strong><span class="kpi-sub">Cash ${formatINR(byMethodIn.cash)} · UPI ${formatINR(byMethodIn.upi)} · Bank ${formatINR(byMethodIn.bank_transfer)}</span></div>
            <div class="kpi-card danger"><span class="kpi-label">Expenses (${formatDateIN(cashbookDate)})</span><strong class="kpi-value">${formatINR(totalOut)}</strong><span class="kpi-sub">Cash ${formatINR(byMethodOut.cash)} · UPI ${formatINR(byMethodOut.upi)} · Bank ${formatINR(byMethodOut.bank_transfer)}</span></div>
            <div class="kpi-card"><span class="kpi-label">Net Cash Movement</span><strong class="kpi-value">${formatINR(byMethodIn.cash - byMethodOut.cash)}</strong><span class="kpi-sub">Cash In minus Cash Out</span></div>
            <div class="kpi-card"><span class="kpi-label">Net UPI / Bank</span><strong class="kpi-value">${formatINR((byMethodIn.upi + byMethodIn.bank_transfer) - (byMethodOut.upi + byMethodOut.bank_transfer))}</strong><span class="kpi-sub">Digital receipts minus outflows</span></div>
          </div>

          ${combined.length ? `
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Ref</th><th>Type</th><th>Party</th><th>Details</th><th>Method</th><th class="num">Net Flow</th></tr></thead>
                <tbody>
                  ${combined.map((row) => `
                    <tr>
                      <td class="tabular">${escapeHtml(row.ref)}</td>
                      <td><span class="status-label ${row.direction === "IN" ? "success" : "danger"}">${row.direction}</span></td>
                      <td>${escapeHtml(row.party)}</td>
                      <td>${escapeHtml(row.detail)}</td>
                      <td>${escapeHtml(row.method)}</td>
                      <td class="num ${row.amount >= 0 ? "text-success" : "text-danger"}">${row.amount >= 0 ? "+" : ""}${formatINR(row.amount)}</td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          ` : renderEmptyState({ icon: "indian-rupee", title: "No cashbook entries on this date", description: "Recorded customer collections, advances, walk-in sales, and shop expenses for this date appear here." })}
        `;
        refreshIcons(host);
        host.querySelector("#cb-date").addEventListener("change", (e) => {
          cashbookDate = e.target.value || today;
          renderTabBody();
        });
        host.querySelector("#cb-export-csv")?.addEventListener("click", () => {
          exportCsv(
            `cashbook-${cashbookDate}`,
            ["Date", "Ref", "Direction", "Party", "Details", "Method", "Net Amount (INR)"],
            combined.map((r) => [formatDateIN(r.date), r.ref, r.direction, r.party, r.detail, r.method, r.amount])
          );
        });
      }

      if (activeTab === "collections") {
        host.innerHTML = payments.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Receipt</th><th>Date</th><th>Customer / Work</th><th>Type</th><th>Method</th><th class="num">Amount</th><th class="actions">Audit</th></tr></thead>
              <tbody>
                ${payments.map((p) => {
                  const isRev = p.entry_type === "reversal" || p.entry_type === "refund";
                  return `
                    <tr>
                      <td class="tabular">${escapeHtml(p.receipt_ref)}</td>
                      <td class="tabular">${formatDateIN(p.payment_date)}</td>
                      <td>
                        <strong>${escapeHtml(p.customers?.name || "Walk-in / General")}</strong>
                        ${p.work_entries?.work_ref ? `<div class="muted" style="font-size:11px">${escapeHtml(p.work_entries.work_ref)} · ${escapeHtml(p.work_entries.title)}</div>` : ""}
                        ${p.reference_note ? `<div class="muted" style="font-size:11px">${escapeHtml(p.reference_note)}</div>` : ""}
                      </td>
                      <td><span class="status-label ${isRev ? "danger" : "info"}">${escapeHtml(t(`paymentTypes.${p.entry_type}`, p.entry_type))}</span></td>
                      <td>${escapeHtml(t(`paymentMethods.${p.payment_method}`, p.payment_method))}</td>
                      <td class="num ${isRev ? "text-danger" : ""}">${isRev ? "-" : ""}${formatINR(p.amount)}</td>
                      <td class="actions">
                        ${p.entry_type !== "reversal" && !p.is_reversed
                          ? (isOwner() ? `<button type="button" class="btn btn-ghost btn-sm" data-rev-pay="${escapeHtml(p.id)}">Reverse</button>` : `<span class="muted" style="font-size:11px">Owner only</span>`)
                          : `<span class="muted" style="font-size:11px">${p.is_reversed ? "Reversed" : "Reversal entry"}</span>`}
                        ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-pay="${escapeHtml(p.id)}">Delete</button>` : ""}
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "indian-rupee", title: "No collections yet", description: "Record advances, final payments, or walk-in sales." });

        host.querySelectorAll("[data-rev-pay]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const p = payments.find((item) => item.id === btn.dataset.revPay);
            if (!p) return;
            const res = await confirmAction({
              title: `Reverse ${p.receipt_ref}`,
              message: `This creates an immutable reversal entry for ${formatINR(p.amount)} instead of deleting the original transaction.`,
              confirmLabel: "Create Reversal",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for reversal"
            });
            if (!res.confirmed) return;
            try {
              const { error } = await client.rpc("rpc_reverse_payment", {
                p_payment_id: p.id,
                p_reason: res.reason
              });
              if (error) throw error;
              toast("Reversal entry recorded.", "success");
              ctx.financeTab = "collections";
              renderFinanceView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });

        host.querySelectorAll("[data-del-pay]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!isOwner()) return;
            const p = payments.find((item) => item.id === btn.dataset.delPay);
            if (!p) return;
            const res = await confirmAction({
              title: `Delete ${p.receipt_ref}?`,
              message: `Permanently deletes this ${formatINR(p.amount)} payment entry (and any linked reversal). Only the shop owner can do this.`,
              confirmLabel: "Delete Payment",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for deletion"
            });
            if (!res.confirmed) return;
            try {
              const { error } = await client.rpc("rpc_delete_payment", {
                p_payment_id: p.id,
                p_reason: res.reason
              });
              if (error) throw error;
              toast("Payment entry deleted.", "success");
              ctx.financeTab = "collections";
              renderFinanceView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
      }

      if (activeTab === "expenses") {
        host.innerHTML = expenses.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Category</th><th>Description / Supplier</th><th>Method</th><th class="num">Amount</th><th class="actions">Audit</th></tr></thead>
              <tbody>
                ${expenses.map((ex) => {
                  const isRev = ex.category === "reversal";
                  return `
                    <tr>
                      <td class="tabular">${escapeHtml(ex.expense_ref)}</td>
                      <td class="tabular">${formatDateIN(ex.expense_date)}</td>
                      <td><span class="status-label ${isRev ? "danger" : "neutral"}">${escapeHtml(t(`expenseCategories.${ex.category}`, ex.category))}</span></td>
                      <td>
                        <div>${escapeHtml(ex.description)}</div>
                        ${ex.suppliers?.name ? `<div class="muted" style="font-size:11px">Supplier: ${escapeHtml(ex.suppliers.name)}</div>` : ""}
                      </td>
                      <td>${escapeHtml(t(`paymentMethods.${ex.payment_method}`, ex.payment_method))}</td>
                      <td class="num ${isRev ? "text-success" : "text-danger"}">${isRev ? "-" : ""}${formatINR(ex.amount)}</td>
                      <td class="actions">
                        ${ex.attachment_path ? `<button type="button" class="btn btn-ghost btn-sm" data-open-exp-file="${escapeHtml(ex.attachment_path)}">Bill</button>` : ""}
                        ${ex.category !== "reversal" && !ex.is_reversed
                          ? (isOwner() ? `<button type="button" class="btn btn-ghost btn-sm" data-rev-exp="${escapeHtml(ex.id)}">Reverse</button>` : `<span class="muted" style="font-size:11px">Owner only</span>`)
                          : `<span class="muted" style="font-size:11px">${ex.is_reversed ? "Reversed" : "Reversal entry"}</span>`}
                        ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-exp="${escapeHtml(ex.id)}">Delete</button>` : ""}
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "receipt", title: "No expenses recorded", description: "Log shop rent, electricity, labour, transport, material purchases, or supplier payments." });

        host.querySelectorAll("[data-open-exp-file]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            try {
              const url = await getShopFileSignedUrl(btn.dataset.openExpFile);
              if (url) openExternalSafe(url);
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });

        host.querySelectorAll("[data-rev-exp]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const ex = expenses.find((item) => item.id === btn.dataset.revExp);
            if (!ex) return;
            const res = await confirmAction({
              title: `Reverse ${ex.expense_ref}`,
              message: `This posts an auditable reversal for ${formatINR(ex.amount)} without deleting history.`,
              confirmLabel: "Create Reversal",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for reversal"
            });
            if (!res.confirmed) return;
            try {
              const { error } = await client.rpc("rpc_reverse_expense", {
                p_expense_id: ex.id,
                p_reason: res.reason
              });
              if (error) throw error;
              toast("Expense reversal recorded.", "success");
              ctx.financeTab = "expenses";
              renderFinanceView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });

        host.querySelectorAll("[data-del-exp]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!isOwner()) return;
            const ex = expenses.find((item) => item.id === btn.dataset.delExp);
            if (!ex) return;
            const res = await confirmAction({
              title: `Delete ${ex.expense_ref}?`,
              message: `Permanently deletes this ${formatINR(ex.amount)} expense entry (and restores supplier purchase paid balance if linked). Only the shop owner can do this.`,
              confirmLabel: "Delete Expense",
              danger: true,
              requireReason: true,
              reasonLabel: "Reason for deletion"
            });
            if (!res.confirmed) return;
            try {
              const { data, error } = await client.rpc("rpc_delete_expense", {
                p_expense_id: ex.id,
                p_reason: res.reason
              });
              if (error) throw error;
              if (data?.attachment_path) {
                await deleteShopFiles([data.attachment_path]).catch(() => {});
              }
              toast("Expense entry deleted.", "success");
              ctx.financeTab = "expenses";
              renderFinanceView(ctx);
              refreshCounts();
            } catch (err) {
              toast(err.message, "error");
            }
          });
        });
      }

      if (activeTab === "cust-dues") {
        const dueWorks = works.filter((w) => w.status !== "cancelled" && Number(w.balance_due) > 0);
        const totalDue = dueWorks.reduce((s, w) => s + Number(w.balance_due || 0), 0);
        host.innerHTML = dueWorks.length ? `
          <div class="notice-bar"><strong>Total Customer Outstanding: ${formatINR(totalDue)}</strong><span>${dueWorks.length} work entries with pending balance</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Work Ref</th><th>Customer</th><th>Work</th><th>Status</th><th class="num">Agreed</th><th class="num">Collected</th><th class="num">Balance Due</th><th class="actions">Collect</th></tr></thead>
              <tbody>
                ${dueWorks.map((w) => `
                  <tr>
                    <td class="tabular"><button type="button" class="row-link" data-open-work="${escapeHtml(w.id)}">${escapeHtml(w.work_ref)}</button></td>
                    <td><strong>${escapeHtml(w.customer_name)}</strong><div class="muted tabular" style="font-size:11px">${escapeHtml(w.customer_phone || "—")}</div></td>
                    <td>${escapeHtml(w.title)}</td>
                    <td>${escapeHtml(t(`workStatuses.${w.status}`, w.status))}</td>
                    <td class="num">${formatINR(w.agreed_amount)}</td>
                    <td class="num">${formatINR(w.total_collected)}</td>
                    <td class="num text-danger"><strong>${formatINR(w.balance_due)}</strong></td>
                    <td class="actions"><button type="button" class="btn btn-accent btn-sm" data-pay-work="${escapeHtml(w.id)}">Collect</button></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "check-circle-2", title: "Zero customer dues", description: "All active work entries have been fully collected." });

        host.querySelectorAll("[data-open-work]").forEach((btn) => {
          btn.addEventListener("click", () => openWorkDrawer(btn.dataset.openWork, () => renderFinanceView(ctx)));
        });
        host.querySelectorAll("[data-pay-work]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const w = dueWorks.find((item) => item.id === btn.dataset.payWork);
            if (w) {
              openPaymentModal({
                work: w,
                defaultType: "final_payment",
                onSaved: () => {
                  ctx.financeTab = "cust-dues";
                  renderFinanceView(ctx);
                  refreshCounts();
                }
              });
            }
          });
        });
      }

      if (activeTab === "supp-dues") {
        const duePurchases = purchases.filter((p) => Number(p.total_amount) - Number(p.amount_paid) > 0);
        const totalDue = duePurchases.reduce((s, p) => s + (Number(p.total_amount) - Number(p.amount_paid)), 0);
        host.innerHTML = duePurchases.length ? `
          <div class="notice-bar"><strong>Total Supplier Outstanding: ${formatINR(totalDue)}</strong><span>${duePurchases.length} unpaid or partial purchase invoices</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Purchase Ref</th><th>Supplier</th><th>Date</th><th>Invoice</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Balance Due</th><th class="actions">Pay</th></tr></thead>
              <tbody>
                ${duePurchases.map((p) => {
                  const due = Number(p.total_amount) - Number(p.amount_paid);
                  return `
                    <tr>
                      <td class="tabular">${escapeHtml(p.purchase_ref)}</td>
                      <td><strong>${escapeHtml(p.suppliers?.name || "Supplier")}</strong></td>
                      <td class="tabular">${formatDateIN(p.purchase_date)}</td>
                      <td>${escapeHtml(p.invoice_no || "—")}</td>
                      <td class="num">${formatINR(p.total_amount)}</td>
                      <td class="num">${formatINR(p.amount_paid)}</td>
                      <td class="num text-danger"><strong>${formatINR(due)}</strong></td>
                      <td class="actions"><button type="button" class="btn btn-primary btn-sm" data-pay-pur="${escapeHtml(p.id)}">Record Payment</button></td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "check-circle-2", title: "Zero supplier dues", description: "All recorded supplier purchases are settled." });

        host.querySelectorAll("[data-pay-pur]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const p = duePurchases.find((item) => item.id === btn.dataset.payPur);
            if (p) {
              openExpenseModal({
                purchase: p,
                onSaved: () => {
                  ctx.financeTab = "supp-dues";
                  renderFinanceView(ctx);
                  refreshCounts();
                }
              });
            }
          });
        });
      }

      if (activeTab === "reports") {
        const monthPayments = payments.filter((p) => p.payment_date.startsWith(reportMonth));
        const monthExpenses = expenses.filter((e) => e.expense_date.startsWith(reportMonth));
        const monthDelivered = works.filter((w) =>
          ["completed", "ready_for_delivery", "delivered"].includes(w.status) &&
          (w.actual_delivery_date || w.date_received).startsWith(reportMonth)
        );

        const netCollections = monthPayments.reduce((s, p) => s + signedNetPayment(p), 0);
        const netAdvances = monthPayments.filter((p) => p.entry_type === "advance" && !p.is_reversed).reduce((s, p) => s + Number(p.amount), 0);
        const deliveredRevenue = monthDelivered.reduce((s, w) => s + Number(w.agreed_amount || 0), 0);
        const operatingExpenses = monthExpenses.filter((e) => e.category !== "supplier_payment").reduce((s, e) => s + signedNetExpense(e), 0);
        const supplierPayments = monthExpenses.filter((e) => e.category === "supplier_payment").reduce((s, e) => s + signedNetExpense(e), 0);

        host.innerHTML = `
          <div class="filter-bar">
            <label for="rep-month" style="font-weight:600;font-size:12px">Select Month:</label>
            <input type="month" id="rep-month" value="${reportMonth}" style="width:auto">
            <button type="button" class="btn btn-outline btn-sm" id="rep-csv-btn"><i data-lucide="download"></i><span>Export Monthly CSV</span></button>
            <button type="button" class="btn btn-outline btn-sm" id="rep-print-btn"><i data-lucide="printer"></i><span>Print / Save PDF</span></button>
          </div>

          <div class="kpi-grid">
            <div class="kpi-card teal"><span class="kpi-label">Cash/Digital Collections</span><strong class="kpi-value">${formatINR(netCollections)}</strong><span class="kpi-sub">Includes ${formatINR(netAdvances)} advances received</span></div>
            <div class="kpi-card"><span class="kpi-label">Completed &amp; Delivered Revenue</span><strong class="kpi-value">${formatINR(deliveredRevenue)}</strong><span class="kpi-sub">${monthDelivered.length} jobs completed/delivered</span></div>
            <div class="kpi-card danger"><span class="kpi-label">Operating Shop Expenses</span><strong class="kpi-value">${formatINR(operatingExpenses)}</strong><span class="kpi-sub">Excludes supplier invoice payoffs (${formatINR(supplierPayments)})</span></div>
            <div class="kpi-card"><span class="kpi-label">Est. Completed Job Margin</span><strong class="kpi-value">${formatINR(monthDelivered.reduce((s, w) => s + Number(w.estimated_profit || 0), 0))}</strong><span class="kpi-sub">Agreed minus linked material &amp; direct costs</span></div>
          </div>

          <div class="panel">
            <div class="panel-header"><h3 class="panel-title">Work-wise Estimated Profitability (${reportMonth})</h3></div>
            ${monthDelivered.length ? `
              <div class="table-wrap">
                <table class="data-table">
                  <thead><tr><th>Work Ref</th><th>Customer</th><th>Work</th><th class="num">Agreed</th><th class="num">Material Cost</th><th class="num">Direct Exp</th><th class="num">Est. Profit</th></tr></thead>
                  <tbody>
                    ${monthDelivered.map((w) => `
                      <tr>
                        <td class="tabular">${escapeHtml(w.work_ref)}</td>
                        <td>${escapeHtml(w.customer_name)}</td>
                        <td>${escapeHtml(w.title)}</td>
                        <td class="num">${formatINR(w.agreed_amount)}</td>
                        <td class="num">${formatINR(w.material_cost)}</td>
                        <td class="num">${formatINR(w.direct_expense_cost)}</td>
                        <td class="num ${w.estimated_profit >= 0 ? "text-success" : "text-danger"}"><strong>${formatINR(w.estimated_profit)}</strong></td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            ` : `<p class="muted">No completed or delivered work recorded for ${reportMonth}.</p>`}
          </div>
        `;
        refreshIcons(host);
        host.querySelector("#rep-month").addEventListener("change", (e) => {
          if (e.target.value) {
            reportMonth = e.target.value;
            renderTabBody();
          }
        });
        host.querySelector("#rep-print-btn").addEventListener("click", printCurrentReport);
        host.querySelector("#rep-csv-btn").addEventListener("click", () => {
          exportCsv(
            `monthly-profitability-${reportMonth}`,
            ["Work Ref", "Customer", "Work Title", "Category", "Status", "Agreed (INR)", "Collected (INR)", "Material Cost (INR)", "Direct Expense (INR)", "Estimated Profit (INR)"],
            monthDelivered.map((w) => [
              w.work_ref, w.customer_name, w.title, w.work_category, w.status, w.agreed_amount, w.total_collected, w.material_cost, w.direct_expense_cost, w.estimated_profit
            ])
          );
        });
      }
    };

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Finance &amp; Cashbook</h1>
          <p class="page-subtitle">Auditable collections, expenses, dues, and profitability. Use reversals for live records; owner-only Delete cleans up entered test entries.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-outline" id="fin-add-exp"><i data-lucide="receipt"></i><span>Record Expense</span></button>
          <button type="button" class="btn btn-accent" id="fin-add-pay"><i data-lucide="plus"></i><span>Record Collection</span></button>
        </div>
      </div>

      <div class="tabs" id="finance-tabs">
        ${[
          ["cashbook", "Daily Cashbook"],
          ["collections", "Collections Ledger"],
          ["expenses", "Expenses Ledger"],
          ["cust-dues", "Customer Dues"],
          ["supp-dues", "Supplier Dues"],
          ["reports", "Monthly Reports & Profitability"]
        ].map(([k, l]) => `<button type="button" class="tab-btn ${activeTab === k ? "active" : ""}" data-ftab="${k}">${l}</button>`).join("")}
      </div>

      <div id="finance-tab-host"></div>
    `;

    refreshIcons(root);
    root.querySelector("#fin-add-pay").addEventListener("click", () => {
      openPaymentModal({
        defaultType: "walk_in_sale",
        onSaved: () => {
          ctx.financeTab = activeTab;
          renderFinanceView(ctx);
          refreshCounts();
        }
      });
    });
    root.querySelector("#fin-add-exp").addEventListener("click", () => {
      openExpenseModal({
        onSaved: () => {
          ctx.financeTab = activeTab;
          renderFinanceView(ctx);
          refreshCounts();
        }
      });
    });

    root.querySelector("#finance-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ftab]");
      if (!btn) return;
      activeTab = btn.dataset.ftab;
      ctx.financeTab = activeTab;
      root.querySelectorAll("#finance-tabs .tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderTabBody();
    });

    renderTabBody();
  } catch (err) {
    if (isSchemaMissingError(err)) {
      root.innerHTML = renderMigrationNotice();
    } else {
      root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
    }
  }
}

export async function renderDailyClosingView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Daily Opening &amp; Closing…</div>`;
  const client = getSupabaseClient();
  let selectedDate = todayIST();

  const loadForDate = async () => {
    try {
      const [{ data: existing }, { data: dayPayments = [] }, { data: dayExpenses = [] }] = await Promise.all([
        client.from("daily_closings").select("*").eq("closing_date", selectedDate).maybeSingle(),
        client.from("payments").select("*").eq("payment_date", selectedDate),
        client.from("expenses").select("*").eq("expense_date", selectedDate)
      ]);

      const sumMethod = (rows, fn, method) => rows.filter((r) => r.payment_method === method).reduce((s, r) => s + fn(r), 0);
      const cashIn = sumMethod(dayPayments, signedNetPayment, "cash");
      const cashOut = sumMethod(dayExpenses, signedNetExpense, "cash");
      const upiIn = sumMethod(dayPayments, signedNetPayment, "upi");
      const upiOut = sumMethod(dayExpenses, signedNetExpense, "upi");
      const bankIn = sumMethod(dayPayments, signedNetPayment, "bank_transfer");
      const bankOut = sumMethod(dayExpenses, signedNetExpense, "bank_transfer");

      const openingCash = Number(existing?.opening_cash ?? 0);
      const expectedCash = openingCash + cashIn - cashOut;
      const expectedUpi = upiIn - upiOut;
      const expectedBank = bankIn - bankOut;

      const openChk = existing?.opening_checklist || {};
      const closeChk = existing?.closing_checklist || {};

      root.innerHTML = `
        <div class="page-header">
          <div>
            <h1>Daily Opening &amp; Closing</h1>
            <p class="page-subtitle">Daily shop readiness checklist and Cash / UPI / Bank drawer reconciliation.</p>
          </div>
          <div class="page-actions">
            <input type="date" id="dc-date" value="${selectedDate}" style="width:auto">
            <button type="button" class="btn btn-outline btn-sm" id="dc-print"><i data-lucide="printer"></i><span>Print Summary</span></button>
          </div>
        </div>

        <form id="dc-form" class="stack-form">
          <div class="split-2">
            <section class="panel">
              <div class="panel-header"><h3 class="panel-title">Morning Opening Checklist</h3></div>
              <div class="stack-form">
                <div class="field">
                  <label for="dc-open-cash">Opening Cash Drawer Float (₹)</label>
                  <input id="dc-open-cash" name="opening_cash" type="number" step="0.01" value="${openingCash}">
                </div>
                <label class="check-row"><input type="checkbox" name="open_cash_verified" ${openChk.cash_verified ? "checked" : ""}> Opening cash drawer counted &amp; verified</label>
                <label class="check-row"><input type="checkbox" name="open_machines" ${openChk.machines_checked ? "checked" : ""}> CO2 laser, printers &amp; power checked</label>
                <label class="check-row"><input type="checkbox" name="open_priorities" ${openChk.priorities_reviewed ? "checked" : ""}> Pending &amp; due-today work reviewed</label>
                <label class="check-row"><input type="checkbox" name="open_stock" ${openChk.low_stock_checked ? "checked" : ""}> Low-stock materials checked</label>
              </div>
            </section>

            <section class="panel">
              <div class="panel-header"><h3 class="panel-title">Evening Closing Checklist</h3></div>
              <div class="stack-form">
                <label class="check-row"><input type="checkbox" name="close_cash_counted" ${closeChk.cash_counted ? "checked" : ""}> Cash drawer counted against cashbook</label>
                <label class="check-row"><input type="checkbox" name="close_upi_verified" ${closeChk.upi_verified ? "checked" : ""}> UPI &amp; bank transfers verified</label>
                <label class="check-row"><input type="checkbox" name="close_deliveries" ${closeChk.deliveries_notified ? "checked" : ""}> Ready-for-delivery customers notified</label>
                <label class="check-row"><input type="checkbox" name="close_shop_secured" ${closeChk.shop_secured ? "checked" : ""}> Machines shut down &amp; shop secured</label>
              </div>
            </section>
          </div>

          <section class="panel">
            <div class="panel-header">
              <h3 class="panel-title">Balance Reconciliation (${formatDateIN(selectedDate)})</h3>
              <span class="status-label ${existing?.is_closed ? "success" : "warn"}">${existing?.is_closed ? "Day Closed" : "Open / Pending Closing"}</span>
            </div>
            <div class="form-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
              <div class="field">
                <label>Expected Cash: <strong class="tabular">${formatINR(expectedCash)}</strong></label>
                <input name="actual_cash" type="number" step="0.01" value="${existing?.actual_cash ?? expectedCash}" placeholder="Actual counted cash">
                <small>Open ${formatINR(openingCash)} + In ${formatINR(cashIn)} - Out ${formatINR(cashOut)}</small>
              </div>
              <div class="field">
                <label>Expected Net UPI: <strong class="tabular">${formatINR(expectedUpi)}</strong></label>
                <input name="actual_upi" type="number" step="0.01" value="${existing?.actual_upi ?? expectedUpi}" placeholder="Actual UPI">
                <small>In ${formatINR(upiIn)} - Out ${formatINR(upiOut)}</small>
              </div>
              <div class="field">
                <label>Expected Net Bank: <strong class="tabular">${formatINR(expectedBank)}</strong></label>
                <input name="actual_bank" type="number" step="0.01" value="${existing?.actual_bank ?? expectedBank}" placeholder="Actual Bank">
                <small>In ${formatINR(bankIn)} - Out ${formatINR(bankOut)}</small>
              </div>
              <div class="field span-2" style="grid-column:1 / -1">
                <label for="dc-notes">Closing Notes / Variance Explanation</label>
                <textarea id="dc-notes" name="notes" rows="2">${escapeHtml(existing?.notes || "")}</textarea>
              </div>
            </div>
            <div class="modal-actions">
              <button type="submit" class="btn btn-outline" data-close-mode="save">Save Checklist</button>
              <button type="submit" class="btn btn-primary" data-close-mode="close">Complete &amp; Close Day</button>
            </div>
          </section>
        </form>
      `;

      refreshIcons(root);
      root.querySelector("#dc-date").addEventListener("change", (e) => {
        selectedDate = e.target.value || todayIST();
        loadForDate();
      });
      root.querySelector("#dc-print").addEventListener("click", printCurrentReport);

      let submitMode = "save";
      root.querySelectorAll("[data-close-mode]").forEach((b) => {
        b.addEventListener("click", () => { submitMode = b.dataset.closeMode; });
      });

      root.querySelector("#dc-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const openVal = Number(fd.get("opening_cash") || 0);
        const payload = {
          closing_date: selectedDate,
          opening_cash: openVal,
          expected_cash: openVal + cashIn - cashOut,
          actual_cash: Number(fd.get("actual_cash") || 0),
          expected_upi: expectedUpi,
          actual_upi: Number(fd.get("actual_upi") || 0),
          expected_bank: expectedBank,
          actual_bank: Number(fd.get("actual_bank") || 0),
          opening_checklist: {
            cash_verified: fd.get("open_cash_verified") === "on",
            machines_checked: fd.get("open_machines") === "on",
            priorities_reviewed: fd.get("open_priorities") === "on",
            low_stock_checked: fd.get("open_stock") === "on"
          },
          closing_checklist: {
            cash_counted: fd.get("close_cash_counted") === "on",
            upi_verified: fd.get("close_upi_verified") === "on",
            deliveries_notified: fd.get("close_deliveries") === "on",
            shop_secured: fd.get("close_shop_secured") === "on"
          },
          notes: String(fd.get("notes") || "").trim(),
          is_closed: submitMode === "close" ? true : !!existing?.is_closed,
          closed_at: submitMode === "close" ? new Date().toISOString() : existing?.closed_at || null
        };

        try {
          const { error } = await client.from("daily_closings").upsert(payload, { onConflict: "closing_date" });
          if (error) throw error;
          await logAudit("daily_closing", selectedDate, submitMode === "close" ? "close_day" : "save_checklist", {
            actual_cash: payload.actual_cash,
            expected_cash: payload.expected_cash
          });
          toast(submitMode === "close" ? "Day closed and reconciled." : "Checklist saved.", "success");
          loadForDate();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    } catch (err) {
      if (isSchemaMissingError(err)) {
        root.innerHTML = renderMigrationNotice();
      } else {
        root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
      }
    }
  };

  await loadForDate();
}

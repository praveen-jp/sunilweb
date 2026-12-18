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
import { getSupabaseClient, isSchemaMissingError, logAudit } from "./supabase.js";
import { openExpenseModal } from "./finance.js";
import { openPaymentModal, openWorkModal } from "./work.js";
import {
  openModal,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  toast
} from "./ui.js";

function netPay(p) {
  return p.entry_type === "refund" || p.entry_type === "reversal" ? -Number(p.amount || 0) : Number(p.amount || 0);
}
function netExp(e) {
  return e.category === "reversal" ? -Number(e.amount || 0) : Number(e.amount || 0);
}

function quickNextAction(status) {
  if (["received", "pending"].includes(status)) return { next: "in_progress", label: "Start Work" };
  if (["started", "in_progress", "waiting_materials", "waiting_customer", "on_hold"].includes(status)) return { next: "ready_for_delivery", label: "Mark Ready" };
  if (["completed", "ready_for_delivery"].includes(status)) return { next: "delivered", label: "Delivered" };
  return null;
}

export async function renderWorkerDesk({
  root,
  showBackToAdmin = false,
  onBackToAdmin = null,
  onSignOut = null,
  userLabel = "Shop Staff",
  initialTab = "work"
}) {
  const client = getSupabaseClient();
  let activeTab = initialTab;
  let workFilter = "active";
  let search = "";
  let moneyDate = todayIST();

  const loadAndRender = async () => {
    root.innerHTML = `<div class="loading-panel">Loading Shop Desk…</div>`;
    const today = todayIST();
    try {
      const [
        { data: works = [], error: wErr },
        { data: dayPayments = [], error: pErr },
        { data: dayExpenses = [], error: eErr },
        { data: customers = [] }
      ] = await Promise.all([
        client.from("work_financial_summary").select("*").neq("status", "cancelled").order("expected_completion_date", { ascending: true, nullsFirst: false }).order("date_received", { ascending: false }),
        client.from("payments").select("*, customers(name), work_entries(work_ref,title)").eq("payment_date", moneyDate).order("created_at", { ascending: false }),
        client.from("expenses").select("*, suppliers(name)").eq("expense_date", moneyDate).order("created_at", { ascending: false }),
        client.from("customers").select("id,name,phone").order("name").limit(400)
      ]);
      if (wErr) throw wErr;
      if (pErr) throw pErr;
      if (eErr) throw eErr;

      const byMethodIn = { cash: 0, upi: 0, bank_transfer: 0, other: 0 };
      const byMethodOut = { cash: 0, upi: 0, bank_transfer: 0, other: 0 };
      for (const p of dayPayments) byMethodIn[p.payment_method] = (byMethodIn[p.payment_method] || 0) + netPay(p);
      for (const e of dayExpenses) byMethodOut[e.payment_method] = (byMethodOut[e.payment_method] || 0) + netExp(e);

      const totalCollected = Object.values(byMethodIn).reduce((a, b) => a + b, 0);
      const totalPaidOut = Object.values(byMethodOut).reduce((a, b) => a + b, 0);
      const netCashInHand = byMethodIn.cash - byMethodOut.cash;
      const pendingWorks = works.filter((w) => Number(w.balance_due) > 0);
      const totalPending = pendingWorks.reduce((s, w) => s + Number(w.balance_due || 0), 0);

      const updateStatus = async (workObj, nextStatus) => {
        const payload = { status: nextStatus };
        if (nextStatus === "delivered") {
          payload.actual_delivery_date = workObj.actual_delivery_date || today;
        } else if (workObj.status === "delivered") {
          payload.actual_delivery_date = null;
        }
        const { error } = await client.from("work_entries").update(payload).eq("id", workObj.id);
        if (error) throw error;
        await logAudit("work", workObj.id, "worker_status_update", {
          work_ref: workObj.work_ref,
          status: nextStatus
        });
      };

      const renderTabContent = () => {
        const host = root.querySelector("#worker-tab-host");

        if (activeTab === "work") {
          host.innerHTML = `
            <div class="worker-mini-kpis">
              <div class="kpi-card teal"><span class="kpi-label">Collected (${formatDateIN(moneyDate)})</span><strong class="kpi-value">${formatINR(totalCollected)}</strong><span class="kpi-sub">Cash ${formatINR(byMethodIn.cash)} · UPI ${formatINR(byMethodIn.upi)}</span></div>
              <div class="kpi-card ${totalPending > 0 ? "warn" : ""}"><span class="kpi-label">Pending Dues</span><strong class="kpi-value">${formatINR(totalPending)}</strong><span class="kpi-sub">${pendingWorks.length} job${pendingWorks.length === 1 ? "" : "s"} with balance</span></div>
            </div>

            <div class="filter-bar">
              <div class="search-box">
                <input type="search" id="wk-search" value="${escapeHtml(search)}" placeholder="Search customer, phone, item, ref…">
              </div>
              <button type="button" class="btn btn-accent" id="wk-quick-add-btn">
                <i data-lucide="plus"></i><span>Add Work</span>
              </button>
            </div>

            <div class="tabs worker-filter-tabs" id="wk-filter-tabs">
              ${[
                ["active", "Active"],
                ["pending", "Pending"],
                ["in_progress", "In Progress"],
                ["ready", "Ready"],
                ["delivered_today", "Delivered Today"],
                ["all", "All"]
              ].map(([k, l]) => `<button type="button" class="tab-btn ${workFilter === k ? "active" : ""}" data-wf="${k}">${l}</button>`).join("")}
            </div>

            <div id="wk-list-host"></div>
          `;

          const renderWorkList = () => {
            const listHost = host.querySelector("#wk-list-host");
            const q = search.trim().toLowerCase();
            const filtered = works.filter((w) => {
              if (workFilter === "active" && w.status === "delivered") return false;
              if (workFilter === "pending" && !["received", "pending"].includes(w.status)) return false;
              if (workFilter === "in_progress" && !["started", "in_progress", "waiting_materials", "waiting_customer", "on_hold"].includes(w.status)) return false;
              if (workFilter === "ready" && !["completed", "ready_for_delivery"].includes(w.status)) return false;
              if (workFilter === "delivered_today" && !(w.status === "delivered" && w.actual_delivery_date === today)) return false;
              if (!q) return true;
              return [w.work_ref, w.title, w.customer_name, w.customer_phone, w.work_category].some((v) =>
                String(v || "").toLowerCase().includes(q)
              );
            });

            listHost.innerHTML = filtered.length ? `
              <div class="worker-card-grid">
                ${filtered.map((w) => {
                  const overdue = w.expected_completion_date && w.expected_completion_date < today && !["delivered", "completed", "ready_for_delivery"].includes(w.status);
                  const nextAct = quickNextAction(w.status);
                  const phoneClean = String(w.customer_phone || "").replace(/\D/g, "");
                  return `
                    <article class="worker-job-card">
                      <div class="worker-job-top">
                        <div>
                          <div class="meta-inline">
                            <strong class="tabular">${escapeHtml(w.work_ref)}</strong>
                            <span>·</span>
                            <span>${escapeHtml(w.work_category)}</span>
                          </div>
                          <h3 class="worker-job-title">${escapeHtml(w.title)}</h3>
                          <div class="meta-inline">
                            <strong>${escapeHtml(w.customer_name)}</strong>
                            ${phoneClean ? `<span>·</span><a href="tel:${escapeHtml(phoneClean)}" class="text-teal tabular">${escapeHtml(w.customer_phone)}</a>` : ""}
                          </div>
                        </div>
                        <span class="status-label ${overdue ? "danger" : statusTone(w.status)}">${overdue ? "Overdue" : escapeHtml(t(`workStatuses.${w.status}`, w.status))}</span>
                      </div>

                      ${w.expected_completion_date ? `<div class="muted tabular" style="font-size:12px">Due: ${formatDateIN(w.expected_completion_date)}</div>` : ""}
                      ${w.specifications ? `<div class="muted" style="font-size:12px">${escapeHtml(w.specifications)}</div>` : ""}

                      <div class="worker-money-strip">
                        <div><span>Total</span><strong class="tabular">${formatINR(w.agreed_amount)}</strong></div>
                        <div><span>Paid</span><strong class="tabular text-success">${formatINR(w.total_collected)}</strong></div>
                        <div><span>Pending</span><strong class="tabular ${Number(w.balance_due) > 0 ? "text-danger" : ""}">${formatINR(w.balance_due)}</strong></div>
                      </div>

                      <div class="worker-job-actions">
                        <select class="worker-status-sel" data-wk-status="${escapeHtml(w.id)}" aria-label="Change status for ${escapeHtml(w.work_ref)}">
                          ${WORK_STATUS_ORDER.filter((st) => st !== "cancelled").map((st) => `<option value="${st}" ${w.status === st ? "selected" : ""}>${escapeHtml(t(`workStatuses.${st}`, st))}</option>`).join("")}
                        </select>
                        ${nextAct ? `<button type="button" class="btn btn-primary btn-sm" data-wk-next="${escapeHtml(w.id)}" data-next-st="${nextAct.next}">${nextAct.label}</button>` : ""}
                        <button type="button" class="btn btn-accent btn-sm" data-wk-pay="${escapeHtml(w.id)}">Collect ₹</button>
                        <button type="button" class="btn btn-outline btn-sm" data-wk-edit="${escapeHtml(w.id)}">Edit</button>
                      </div>
                    </article>
                  `;
                }).join("")}
              </div>
            ` : renderEmptyState({
              icon: "clipboard-list",
              title: "No jobs in this list",
              description: "Tap Add Work to record a new walk-in, phone, or WhatsApp job."
            });

            refreshIcons(listHost);
            listHost.querySelectorAll("[data-wk-status]").forEach((sel) => {
              sel.addEventListener("change", async () => {
                const w = works.find((item) => item.id === sel.dataset.wkStatus);
                if (!w) return;
                const next = sel.value;
                sel.disabled = true;
                try {
                  await updateStatus(w, next);
                  toast(`Updated to ${t(`workStatuses.${next}`, next)}.`, "success");
                  loadAndRender();
                } catch (err) {
                  toast(err.message, "error");
                  sel.value = w.status;
                  sel.disabled = false;
                }
              });
            });
            listHost.querySelectorAll("[data-wk-next]").forEach((btn) => {
              btn.addEventListener("click", async () => {
                const w = works.find((item) => item.id === btn.dataset.wkNext);
                if (!w) return;
                const next = btn.dataset.nextSt;
                btn.disabled = true;
                try {
                  await updateStatus(w, next);
                  toast(`Marked ${t(`workStatuses.${next}`, next)}.`, "success");
                  loadAndRender();
                } catch (err) {
                  toast(err.message, "error");
                  btn.disabled = false;
                }
              });
            });
            listHost.querySelectorAll("[data-wk-pay]").forEach((btn) => {
              btn.addEventListener("click", () => {
                const w = works.find((item) => item.id === btn.dataset.wkPay);
                if (w) {
                  openPaymentModal({
                    work: w,
                    defaultType: Number(w.total_collected) > 0 ? "final_payment" : "advance",
                    onSaved: () => loadAndRender()
                  });
                }
              });
            });
            listHost.querySelectorAll("[data-wk-edit]").forEach((btn) => {
              btn.addEventListener("click", () => {
                const w = works.find((item) => item.id === btn.dataset.wkEdit);
                if (w) openWorkModal({ work: w, onSaved: () => loadAndRender() });
              });
            });
          };

          refreshIcons(host);
          host.querySelector("#wk-search").addEventListener("input", (e) => {
            search = e.target.value;
            renderWorkList();
          });
          host.querySelector("#wk-quick-add-btn").addEventListener("click", () => {
            activeTab = "add";
            syncNavTabs();
            renderTabContent();
          });
          host.querySelector("#wk-filter-tabs").addEventListener("click", (e) => {
            const btn = e.target.closest("[data-wf]");
            if (!btn) return;
            workFilter = btn.dataset.wf;
            host.querySelectorAll("#wk-filter-tabs .tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
            renderWorkList();
          });

          renderWorkList();
        }

        if (activeTab === "add") {
          host.innerHTML = `
            <section class="panel worker-form-panel">
              <div class="panel-header">
                <h2 class="panel-title">Add New Shop Work</h2>
                <span class="muted" style="font-size:12px">Quick walk-in, WhatsApp, or phone entry</span>
              </div>
              <form id="wk-add-form" class="stack-form">
                <div class="form-grid">
                  <div class="field span-2">
                    <label for="wka-existing">Pick Existing Customer (optional)</label>
                    <select id="wka-existing" name="existing_customer_id">
                      <option value="">-- New Customer --</option>
                      ${customers.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}${c.phone ? ` (${escapeHtml(c.phone)})` : ""}</option>`).join("")}
                    </select>
                  </div>
                  <div class="field">
                    <label for="wka-name">Customer Name *</label>
                    <input id="wka-name" name="customer_name" type="text" required placeholder="Name">
                  </div>
                  <div class="field">
                    <label for="wka-phone">Phone / WhatsApp</label>
                    <input id="wka-phone" name="customer_phone" type="tel" placeholder="10-digit mobile">
                  </div>
                  <div class="field">
                    <label for="wka-cat">Work Category *</label>
                    <select id="wka-cat" name="work_category" required>
                      ${WORK_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
                    </select>
                  </div>
                  <div class="field">
                    <label for="wka-source">Source</label>
                    <select id="wka-source" name="source">
                      <option value="walk_in">Walk-in</option>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="phone">Phone Call</option>
                      <option value="website">Website Enquiry</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div class="field span-2">
                    <label for="wka-title">Work Item / Description *</label>
                    <input id="wka-title" name="title" type="text" required placeholder="e.g. Bike number plate, 30 ID cards, acrylic board">
                  </div>
                  <div class="field">
                    <label for="wka-qty">Quantity</label>
                    <input id="wka-qty" name="quantity" type="number" step="0.01" min="0.01" value="1">
                  </div>
                  <div class="field">
                    <label for="wka-due">Expected Ready Date</label>
                    <input id="wka-due" name="expected_completion_date" type="date" value="${today}">
                  </div>
                  <div class="field">
                    <label for="wka-agreed">Total Amount (₹)</label>
                    <input id="wka-agreed" name="agreed_amount" type="number" step="0.01" min="0" value="0">
                  </div>
                  <div class="field">
                    <label for="wka-adv">Advance Collected Now (₹)</label>
                    <input id="wka-adv" name="advance_amount" type="number" step="0.01" min="0" value="0">
                  </div>
                  <div class="field span-2">
                    <label for="wka-method">Payment Method for Advance</label>
                    <select id="wka-method" name="advance_method">
                      <option value="cash">Cash</option>
                      <option value="upi">UPI</option>
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div class="field span-2">
                    <label for="wka-spec">Size / Colour / Notes</label>
                    <textarea id="wka-spec" name="specifications" rows="2" placeholder="Important details for cutting or printing"></textarea>
                  </div>
                </div>
                <div class="modal-actions">
                  <button type="submit" class="btn btn-accent" id="wka-submit">Save Shop Work</button>
                </div>
              </form>
            </section>
          `;

          const sel = host.querySelector("#wka-existing");
          sel.addEventListener("change", () => {
            const c = customers.find((item) => item.id === sel.value);
            if (c) {
              host.querySelector("#wka-name").value = c.name;
              host.querySelector("#wka-phone").value = c.phone || "";
            }
          });

          host.querySelector("#wk-add-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const btn = host.querySelector("#wka-submit");
            const fd = new FormData(e.currentTarget);
            btn.disabled = true;
            try {
              let customerId = String(fd.get("existing_customer_id") || "") || null;
              if (!customerId) {
                const cust = await findOrCreateCustomer({
                  name: String(fd.get("customer_name") || ""),
                  phone: String(fd.get("customer_phone") || "")
                });
                customerId = cust.id;
              }
              const agreedAmt = Number(fd.get("agreed_amount") || 0);
              const { data: created, error } = await client.from("work_entries").insert({
                customer_id: customerId,
                source: String(fd.get("source") || "walk_in"),
                work_category: String(fd.get("work_category")),
                title: String(fd.get("title") || "").trim(),
                quantity: Number(fd.get("quantity") || 1),
                agreed_amount: agreedAmt,
                date_received: today,
                expected_completion_date: String(fd.get("expected_completion_date") || "") || null,
                status: "received",
                specifications: String(fd.get("specifications") || "").trim()
              }).select("*").single();
              if (error) throw error;

              const adv = Number(fd.get("advance_amount") || 0);
              if (adv > 0) {
                const { error: payErr } = await client.rpc("rpc_record_payment", {
                  p_work_id: created.id,
                  p_customer_id: customerId,
                  p_entry_type: "advance",
                  p_amount: adv,
                  p_payment_method: String(fd.get("advance_method") || "cash"),
                  p_payment_date: today,
                  p_reference_note: `Advance on ${created.work_ref}`
                });
                if (payErr) throw payErr;
              }

              await logAudit("work", created.id, "worker_create_work", {
                work_ref: created.work_ref,
                agreed_amount: agreedAmt,
                advance: adv
              });

              toast(`Saved ${created.work_ref}.`, "success");
              activeTab = "work";
              workFilter = "active";
              syncNavTabs();
              loadAndRender();
            } catch (err) {
              toast(err.message || "Could not save work.", "error");
              btn.disabled = false;
            }
          });
        }

        if (activeTab === "money") {
          const entries = [
            ...dayPayments.map((p) => ({
              time: p.created_at,
              ref: p.receipt_ref,
              dir: "IN",
              title: p.customers?.name || "Walk-in Sale",
              sub: `${t(`paymentTypes.${p.entry_type}`, p.entry_type)}${p.work_entries?.work_ref ? ` · ${p.work_entries.work_ref}` : ""}`,
              method: t(`paymentMethods.${p.payment_method}`, p.payment_method),
              amount: netPay(p)
            })),
            ...dayExpenses.map((e) => ({
              time: e.created_at,
              ref: e.expense_ref,
              dir: "OUT",
              title: e.description,
              sub: t(`expenseCategories.${e.category}`, e.category),
              method: t(`paymentMethods.${e.payment_method}`, e.payment_method),
              amount: -netExp(e)
            }))
          ].sort((a, b) => String(b.time).localeCompare(String(a.time)));

          host.innerHTML = `
            <div class="filter-bar">
              <label for="wkm-date" style="font-weight:600;font-size:13px">Date:</label>
              <input type="date" id="wkm-date" value="${moneyDate}">
              <button type="button" class="btn btn-accent" id="wkm-collect-btn"><i data-lucide="indian-rupee"></i><span>Collect / Sale</span></button>
              <button type="button" class="btn btn-outline" id="wkm-expense-btn"><i data-lucide="receipt"></i><span>Add Expense</span></button>
            </div>

            <div class="kpi-grid">
              <div class="kpi-card teal"><span class="kpi-label">Total Collected</span><strong class="kpi-value">${formatINR(totalCollected)}</strong><span class="kpi-sub">${formatDateIN(moneyDate)} · all modes</span></div>
              <div class="kpi-card"><span class="kpi-label">Cash Collected</span><strong class="kpi-value">${formatINR(byMethodIn.cash)}</strong><span class="kpi-sub">Paid out: ${formatINR(byMethodOut.cash)} · In hand: ${formatINR(netCashInHand)}</span></div>
              <div class="kpi-card"><span class="kpi-label">UPI Collected</span><strong class="kpi-value">${formatINR(byMethodIn.upi)}</strong><span class="kpi-sub">Paid out: ${formatINR(byMethodOut.upi)}</span></div>
              <div class="kpi-card"><span class="kpi-label">Bank &amp; Other</span><strong class="kpi-value">${formatINR(byMethodIn.bank_transfer + byMethodIn.other)}</strong><span class="kpi-sub">Paid out: ${formatINR(byMethodOut.bank_transfer + byMethodOut.other)}</span></div>
            </div>

            <div class="worker-mini-kpis">
              <div class="kpi-card danger"><span class="kpi-label">Total Paid Out (Expenses)</span><strong class="kpi-value">${formatINR(totalPaidOut)}</strong><span class="kpi-sub">${dayExpenses.length} expense entr${dayExpenses.length === 1 ? "y" : "ies"}</span></div>
              <div class="kpi-card warn"><span class="kpi-label">Pending Balance (All Jobs)</span><strong class="kpi-value">${formatINR(totalPending)}</strong><span class="kpi-sub">${pendingWorks.length} unpaid job${pendingWorks.length === 1 ? "" : "s"}</span></div>
            </div>

            <section class="panel">
              <div class="panel-header"><h3 class="panel-title">Money Log · ${formatDateIN(moneyDate)}</h3></div>
              ${entries.length ? `
                <ul class="list-clean">
                  ${entries.map((en) => `
                    <li>
                      <div>
                        <strong>${escapeHtml(en.title)}</strong>
                        <div class="meta-inline">
                          <span>${escapeHtml(en.sub)}</span><span>·</span><span>${escapeHtml(en.method)}</span><span>·</span><span class="tabular">${escapeHtml(en.ref)}</span>
                        </div>
                      </div>
                      <strong class="tabular ${en.amount >= 0 ? "text-success" : "text-danger"}">${en.amount >= 0 ? "+" : ""}${formatINR(en.amount)}</strong>
                    </li>
                  `).join("")}
                </ul>
              ` : `<p class="muted">No collections or expenses recorded on ${formatDateIN(moneyDate)}.</p>`}
            </section>
          `;

          refreshIcons(host);
          host.querySelector("#wkm-date").addEventListener("change", (e) => {
            moneyDate = e.target.value || todayIST();
            loadAndRender();
          });
          host.querySelector("#wkm-collect-btn").addEventListener("click", () => {
            openModal({
              eyebrow: "COLLECT PAYMENT",
              title: "Record Payment or Walk-in Sale",
              html: `
                <form id="wkm-pay-form" class="stack-form">
                  <div class="field">
                    <label>Link to Pending Work (leave empty for walk-in sale)</label>
                    <select name="work_id">
                      <option value="">-- Direct Walk-in Sale / Other Income --</option>
                      ${pendingWorks.map((w) => `<option value="${escapeHtml(w.id)}" data-due="${w.balance_due}" data-paid="${w.total_collected}">${escapeHtml(w.work_ref)} · ${escapeHtml(w.customer_name)} (Pending ${formatINR(w.balance_due)})</option>`).join("")}
                    </select>
                  </div>
                  <div class="form-grid">
                    <div class="field"><label>Amount (₹) *</label><input name="amount" id="wkm-pay-amt" type="number" step="0.01" min="1" required></div>
                    <div class="field"><label>Method *</label><select name="payment_method"><option value="cash">Cash</option><option value="upi">UPI</option><option value="bank_transfer">Bank Transfer</option><option value="other">Other</option></select></div>
                    <div class="field"><label>Type</label><select name="entry_type" id="wkm-pay-type"><option value="walk_in_sale">Walk-in Sale</option><option value="advance">Advance</option><option value="final_payment">Final Payment</option><option value="other_income">Other Income</option></select></div>
                    <div class="field"><label>Date</label><input name="payment_date" type="date" value="${moneyDate}" required></div>
                  </div>
                  <div class="field"><label>Note (UPI ref, customer note)</label><input name="reference_note" type="text"></div>
                  <div class="modal-actions"><button type="submit" class="btn btn-accent" id="wkm-pay-submit">Save Payment</button></div>
                </form>
              `,
              onMount(body, close) {
                const wSel = body.querySelector('select[name="work_id"]');
                wSel.addEventListener("change", () => {
                  const opt = wSel.selectedOptions[0];
                  if (wSel.value) {
                    body.querySelector("#wkm-pay-amt").value = opt?.dataset.due || "";
                    body.querySelector("#wkm-pay-type").value = Number(opt?.dataset.paid || 0) > 0 ? "final_payment" : "advance";
                  } else {
                    body.querySelector("#wkm-pay-type").value = "walk_in_sale";
                  }
                });
                body.querySelector("#wkm-pay-form").addEventListener("submit", async (e) => {
                  e.preventDefault();
                  const btn = body.querySelector("#wkm-pay-submit");
                  const fd = new FormData(e.currentTarget);
                  const workId = String(fd.get("work_id") || "") || null;
                  const workObj = workId ? pendingWorks.find((w) => w.id === workId) : null;
                  btn.disabled = true;
                  try {
                    const { error: rpcErr } = await client.rpc("rpc_record_payment", {
                      p_work_id: workId,
                      p_customer_id: workObj?.customer_id || null,
                      p_entry_type: String(fd.get("entry_type")),
                      p_amount: Number(fd.get("amount")),
                      p_payment_method: String(fd.get("payment_method")),
                      p_payment_date: String(fd.get("payment_date") || moneyDate),
                      p_reference_note: String(fd.get("reference_note") || "").trim()
                    });
                    if (rpcErr) throw rpcErr;
                    toast("Payment saved.", "success");
                    close();
                    loadAndRender();
                  } catch (err) {
                    toast(err.message || "Could not save payment.", "error");
                    btn.disabled = false;
                  }
                });
              }
            });
          });
          host.querySelector("#wkm-expense-btn").addEventListener("click", () => {
            openExpenseModal({ defaultDate: moneyDate, onSaved: () => loadAndRender() });
          });
        }

        if (activeTab === "pending") {
          host.innerHTML = `
            <div class="notice-bar">
              <strong>Total Pending from Customers: ${formatINR(totalPending)}</strong>
              <span>${pendingWorks.length} job${pendingWorks.length === 1 ? "" : "s"}</span>
            </div>
            ${pendingWorks.length ? `
              <div class="worker-card-grid">
                ${pendingWorks.map((w) => {
                  const phoneClean = String(w.customer_phone || "").replace(/\D/g, "");
                  const waUrl = phoneClean ? `https://wa.me/${phoneClean.length === 10 ? "91" + phoneClean : phoneClean}?text=${encodeURIComponent(`Hello ${w.customer_name}, friendly reminder for pending balance of ${formatINR(w.balance_due)} on ${w.work_ref} (${w.title}) at Sunil Stickering & Digitals.`)}` : "";
                  return `
                    <article class="worker-job-card">
                      <div class="worker-job-top">
                        <div>
                          <div class="meta-inline"><strong class="tabular">${escapeHtml(w.work_ref)}</strong><span>·</span><span>${escapeHtml(t(`workStatuses.${w.status}`, w.status))}</span></div>
                          <h3 class="worker-job-title">${escapeHtml(w.customer_name)}</h3>
                          <div class="muted" style="font-size:12px">${escapeHtml(w.title)}</div>
                        </div>
                        <strong class="tabular text-danger" style="font-size:18px">${formatINR(w.balance_due)}</strong>
                      </div>
                      <div class="worker-job-actions">
                        ${phoneClean ? `<a class="btn btn-outline btn-sm" href="tel:${escapeHtml(phoneClean)}"><i data-lucide="phone"></i><span>Call</span></a>` : ""}
                        ${waUrl ? `<a class="btn btn-outline btn-sm" href="${safeUrl(waUrl)}" target="_blank" rel="noopener"><i data-lucide="message-circle"></i><span>WhatsApp</span></a>` : ""}
                        <button type="button" class="btn btn-accent btn-sm" data-pend-pay="${escapeHtml(w.id)}">Collect ₹</button>
                      </div>
                    </article>
                  `;
                }).join("")}
              </div>
            ` : renderEmptyState({ icon: "check-circle-2", title: "No pending dues", description: "All active jobs are fully paid." })}
          `;
          refreshIcons(host);
          host.querySelectorAll("[data-pend-pay]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const w = pendingWorks.find((item) => item.id === btn.dataset.pendPay);
              if (w) openPaymentModal({ work: w, defaultType: Number(w.total_collected) > 0 ? "final_payment" : "advance", onSaved: () => loadAndRender() });
            });
          });
        }
      };

      const syncNavTabs = () => {
        root.querySelectorAll("#worker-main-tabs .worker-nav-btn").forEach((b) => {
          b.classList.toggle("active", b.dataset.wtab === activeTab);
        });
      };

      root.innerHTML = `
        <div class="worker-shell">
          <header class="worker-header">
            <div class="brand-lockup">
              <span class="brand-mark"><img src="/sunil-s-header.svg" alt=""></span>
              <span><strong>SUNIL</strong><small>WORKER DESK · ${escapeHtml(userLabel)}</small></span>
            </div>
            <div class="topbar-actions">
              ${showBackToAdmin ? `<button type="button" class="btn btn-outline btn-sm" id="wk-back-admin"><i data-lucide="layout-dashboard"></i><span>Full Admin</span></button>` : ""}
              ${onSignOut ? `<button type="button" class="btn btn-ghost btn-sm" id="wk-signout"><i data-lucide="log-out"></i><span>Sign out</span></button>` : ""}
            </div>
          </header>

          <nav class="worker-nav" id="worker-main-tabs" aria-label="Worker desk navigation">
            <button type="button" class="worker-nav-btn ${activeTab === "work" ? "active" : ""}" data-wtab="work">
              <i data-lucide="clipboard-list"></i><span>Work</span>
            </button>
            <button type="button" class="worker-nav-btn ${activeTab === "add" ? "active" : ""}" data-wtab="add">
              <i data-lucide="plus-circle"></i><span>Add Work</span>
            </button>
            <button type="button" class="worker-nav-btn ${activeTab === "money" ? "active" : ""}" data-wtab="money">
              <i data-lucide="indian-rupee"></i><span>Money</span>
            </button>
            <button type="button" class="worker-nav-btn ${activeTab === "pending" ? "active" : ""}" data-wtab="pending">
              <i data-lucide="clock"></i><span>Pending${pendingWorks.length ? ` (${pendingWorks.length})` : ""}</span>
            </button>
          </nav>

          <main class="worker-main" id="worker-tab-host"></main>
        </div>
      `;

      refreshIcons(root);
      root.querySelector("#wk-back-admin")?.addEventListener("click", () => {
        if (onBackToAdmin) onBackToAdmin();
      });
      root.querySelector("#wk-signout")?.addEventListener("click", () => {
        if (onSignOut) onSignOut();
      });
      root.querySelector("#worker-main-tabs").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-wtab]");
        if (!btn) return;
        activeTab = btn.dataset.wtab;
        syncNavTabs();
        renderTabContent();
      });

      renderTabContent();
    } catch (err) {
      root.innerHTML = isSchemaMissingError(err)
        ? `<div class="worker-main">${renderMigrationNotice()}</div>`
        : `<div class="worker-main"><p class="form-status error">${escapeHtml(err.message)}</p></div>`;
    }
  };

  await loadAndRender();
}

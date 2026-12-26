import {
  LOCALE_STORAGE_KEY,
  WORK_CATEGORIES,
  escapeHtml,
  formatDateIN,
  formatDateTimeIN,
  getLocale,
  safeUrl,
  slugify,
  statusTone,
  todayIST
} from "./i18n.js";
import {
  getCurrentAdminProfile,
  getSupabaseClient,
  isOwner,
  isSchemaMissingError,
  logAudit,
  uploadPublicProductImage
} from "./supabase.js";
import {
  confirmAction,
  initPasswordToggles,
  openModal,
  refreshIcons,
  renderEmptyState,
  renderMigrationNotice,
  resetPasswordFields,
  toast
} from "./ui.js";
import { openWorkDrawer } from "./work.js";

// 1. Enquiries Inbox + Convert to Shop Work (no duplicate customer)
export async function renderEnquiriesView(ctx) {
  const { root, refreshCounts } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Enquiries…</div>`;
  const client = getSupabaseClient();

  try {
    const [{ data: enquiries = [], error }, { data: products = [] }] = await Promise.all([
      client.from("enquiries").select("*, products(name)").order("created_at", { ascending: false }),
      client.from("products").select("id,name").order("name")
    ]);
    if (error) throw error;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Enquiries Inbox</h1>
          <p class="page-subtitle">Review website, WhatsApp, phone, or walk-in enquiries and convert accepted ones into Shop Work entries without duplicating customers.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-accent" id="add-enq-btn"><i data-lucide="plus"></i><span>Log Enquiry</span></button>
        </div>
      </div>

      ${enquiries.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Ref</th><th>Date</th><th>Customer</th><th>Source &amp; Product</th><th>Enquiry</th><th>Status</th><th class="actions">Actions</th></tr></thead>
            <tbody>
              ${enquiries.map((e) => `
                <tr>
                  <td class="tabular"><strong>${escapeHtml(e.enquiry_ref)}</strong></td>
                  <td class="tabular">${formatDateIN(e.created_at)}</td>
                  <td><strong>${escapeHtml(e.customer_name)}</strong><div class="muted tabular" style="font-size:11px">${escapeHtml(e.customer_phone || e.customer_email || "—")}</div></td>
                  <td><div>${escapeHtml(e.source.toUpperCase())}</div>${e.products?.name ? `<div class="muted" style="font-size:11px">${escapeHtml(e.products.name)}</div>` : ""}</td>
                  <td><strong>${escapeHtml(e.subject)}</strong>${e.message ? `<div class="muted" style="font-size:11px">${escapeHtml(e.message)}</div>` : ""}</td>
                  <td><span class="status-label ${statusTone(e.status)}">${escapeHtml(e.status)}</span></td>
                  <td class="actions">
                    ${e.converted_work_id
                      ? `<button type="button" class="btn btn-ghost btn-sm" data-open-conv-work="${escapeHtml(e.converted_work_id)}">Open Work</button>`
                      : `
                        <button type="button" class="btn btn-teal btn-sm" data-convert-enq="${escapeHtml(e.id)}">Convert to Work</button>
                        ${e.status !== "closed" ? `<button type="button" class="btn btn-ghost btn-sm" data-close-enq="${escapeHtml(e.id)}">Close</button>` : ""}
                      `}
                    ${isOwner() ? `<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-enq="${escapeHtml(e.id)}">Delete</button>` : ""}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : renderEmptyState({
        icon: "inbox",
        title: "No enquiries logged yet",
        description: "Log customer enquiries received via WhatsApp, phone, or website to track and convert them into Shop Work entries.",
        actionHtml: `<button type="button" class="btn btn-accent btn-sm" id="empty-add-enq">Log First Enquiry</button>`
      })}
    `;

    refreshIcons(root);
    const openNewEnq = () => {
      openModal({
        eyebrow: "WEB MANAGEMENT",
        title: "Log Customer Enquiry",
        html: `
          <form id="enq-form" class="stack-form">
            <div class="form-grid">
              <div class="field"><label>Customer Name *</label><input name="customer_name" type="text" required></div>
              <div class="field"><label>Phone / WhatsApp</label><input name="customer_phone" type="tel"></div>
              <div class="field"><label>Source</label><select name="source"><option value="whatsapp">WhatsApp</option><option value="phone">Phone Call</option><option value="website">Website</option><option value="walk_in">Walk-In</option><option value="other">Other</option></select></div>
              <div class="field"><label>Related Catalogue Product</label><select name="product_id"><option value="">-- Optional --</option>${products.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join("")}</select></div>
              <div class="field span-2"><label>Subject / Item Needed *</label><input name="subject" type="text" required placeholder="e.g. Shop LED board 6x3 ft"></div>
              <div class="field span-2"><label>Details / Message</label><textarea name="message" rows="3"></textarea></div>
            </div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary">Save Enquiry</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector("#enq-form").addEventListener("submit", async (ev) => {
            ev.preventDefault();
            const fd = new FormData(ev.currentTarget);
            const { error: insErr } = await client.from("enquiries").insert({
              customer_name: String(fd.get("customer_name") || "").trim(),
              customer_phone: String(fd.get("customer_phone") || "").trim() || null,
              source: String(fd.get("source")),
              product_id: String(fd.get("product_id") || "") || null,
              subject: String(fd.get("subject") || "").trim(),
              message: String(fd.get("message") || "").trim()
            });
            if (insErr) { toast(insErr.message, "error"); return; }
            toast("Enquiry logged.", "success");
            close();
            renderEnquiriesView(ctx);
            refreshCounts();
          });
        }
      });
    };

    root.querySelector("#add-enq-btn")?.addEventListener("click", openNewEnq);
    root.querySelector("#empty-add-enq")?.addEventListener("click", openNewEnq);

    root.querySelectorAll("[data-open-conv-work]").forEach((btn) => {
      btn.addEventListener("click", () => openWorkDrawer(btn.dataset.openConvWork, () => renderEnquiriesView(ctx)));
    });

    root.querySelectorAll("[data-close-enq]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const { error: updErr } = await client.from("enquiries").update({ status: "closed" }).eq("id", btn.dataset.closeEnq);
        if (updErr) { toast(updErr.message, "error"); return; }
        renderEnquiriesView(ctx);
        refreshCounts();
      });
    });

    root.querySelectorAll("[data-del-enq]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!isOwner()) return;
        const enq = enquiries.find((item) => item.id === btn.dataset.delEnq);
        if (!enq) return;
        const res = await confirmAction({
          title: `Delete enquiry ${enq.enquiry_ref}?`,
          message: "Permanently deletes this enquiry record. Only the shop owner can do this.",
          confirmLabel: "Delete Enquiry",
          danger: true
        });
        if (!res.confirmed) return;
        const { error: dErr } = await client.from("enquiries").delete().eq("id", enq.id);
        if (dErr) { toast(dErr.message, "error"); return; }
        await logAudit("enquiry", enq.id, "delete_enquiry", { enquiry_ref: enq.enquiry_ref, customer_name: enq.customer_name });
        toast("Enquiry deleted.", "success");
        renderEnquiriesView(ctx);
        refreshCounts();
      });
    });

    root.querySelectorAll("[data-convert-enq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const enq = enquiries.find((item) => item.id === btn.dataset.convertEnq);
        if (!enq) return;
        openModal({
          eyebrow: `CONVERT ${enq.enquiry_ref}`,
          title: "Accept & Convert to Shop Work",
          html: `
            <form id="conv-form" class="stack-form">
              <p class="muted" style="font-size:12px">Reuses or links customer <strong>${escapeHtml(enq.customer_name)}</strong> automatically without creating duplicates.</p>
              <div class="form-grid">
                <div class="field"><label>Work Category *</label><select name="work_category">${WORK_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}</select></div>
                <div class="field"><label>Agreed Amount (₹)</label><input name="agreed_amount" type="number" step="0.01" min="0" value="0"></div>
                <div class="field span-2"><label>Work Title *</label><input name="title" type="text" required value="${escapeHtml(enq.subject)}"></div>
                <div class="field"><label>Expected Completion</label><input name="expected_completion_date" type="date"></div>
                <div class="field span-2"><label>Specifications</label><textarea name="specifications" rows="2">${escapeHtml(enq.message || "")}</textarea></div>
              </div>
              <div class="modal-actions"><button type="submit" class="btn btn-accent">Create Shop Work Entry</button></div>
            </form>
          `,
          onMount(body, close) {
            body.querySelector("#conv-form").addEventListener("submit", async (ev) => {
              ev.preventDefault();
              const fd = new FormData(ev.currentTarget);
              const { data: work, error: rpcErr } = await client.rpc("rpc_convert_enquiry_to_work", {
                p_enquiry_id: enq.id,
                p_work_category: String(fd.get("work_category")),
                p_title: String(fd.get("title") || "").trim(),
                p_agreed_amount: Number(fd.get("agreed_amount") || 0),
                p_expected_completion_date: String(fd.get("expected_completion_date") || "") || null,
                p_specifications: String(fd.get("specifications") || "").trim()
              });
              if (rpcErr) { toast(rpcErr.message, "error"); return; }
              toast(`Converted to ${work.work_ref}.`, "success");
              close();
              renderEnquiriesView(ctx);
              refreshCounts();
            });
          }
        });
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

// 2. Product Catalogue (Preserves public website integration + adds ordering & image removal)
export async function renderCatalogueView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Product Catalogue…</div>`;
  const client = getSupabaseClient();

  try {
    const [{ data: products = [], error: pErr }, { data: categories = [], error: cErr }] = await Promise.all([
      client.from("products").select("*, categories(id,name,slug)").order("display_order", { ascending: true }).order("created_at", { ascending: false }),
      client.from("categories").select("*").order("display_order").order("name")
    ]);
    if (pErr) throw pErr;
    if (cErr) throw cErr;

    const openProductModal = (product = null) => {
      const isEdit = !!product;
      openModal({
        eyebrow: "PUBLIC WEBSITE CATALOGUE",
        title: isEdit ? `Edit ${product.name}` : "Add Public Product",
        html: `
          <form id="prod-form" class="stack-form">
            <div class="form-grid">
              <div class="field span-2"><label>Product Name *</label><input name="name" type="text" required maxlength="90" value="${escapeHtml(product?.name || "")}"></div>
              <div class="field">
                <label>Category</label>
                <select name="category_id">
                  <option value="">Uncategorised</option>
                  ${categories.map((c) => `<option value="${escapeHtml(c.id)}" ${product?.category_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
                </select>
              </div>
              <div class="field"><label>Display Order</label><input name="display_order" type="number" value="${escapeHtml(product?.display_order ?? products.length + 1)}"></div>
              <div class="field span-2"><label>Description *</label><textarea name="description" rows="3" required maxlength="350">${escapeHtml(product?.description || "")}</textarea></div>
              <div class="field span-2">
                <label>Actual Product Photograph (JPG, PNG, WebP · max 5 MB)</label>
                <input name="image" type="file" accept="image/jpeg,image/png,image/webp">
                ${product?.image_url ? `<label class="check-row" style="margin-top:6px"><input type="checkbox" name="remove_image"><span>Remove existing photograph</span></label>` : ""}
              </div>
              <div class="field span-2"><label>Image Alt Text</label><input name="alt_text" type="text" maxlength="140" value="${escapeHtml(product?.alt_text || "")}"></div>
              <div class="field span-2"><label class="check-row"><input type="checkbox" name="is_active" ${product ? (product.is_active ? "checked" : "") : "checked"}><span>Visible on public website (no prices displayed)</span></label></div>
            </div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary" id="prod-save">${isEdit ? "Update Product" : "Save Product"}</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector("#prod-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const btn = body.querySelector("#prod-save");
            const fd = new FormData(e.currentTarget);
            btn.disabled = true;
            try {
              let imageUrl = product?.image_url || null;
              if (fd.get("remove_image") === "on") imageUrl = null;
              const file = fd.get("image");
              if (file && file.name) {
                imageUrl = await uploadPublicProductImage(file);
              }
              const name = String(fd.get("name") || "").trim();
              const payload = {
                name,
                description: String(fd.get("description") || "").trim(),
                category_id: String(fd.get("category_id") || "") || null,
                display_order: Number(fd.get("display_order") || 0),
                image_url: imageUrl,
                alt_text: String(fd.get("alt_text") || name).trim(),
                is_active: fd.get("is_active") === "on"
              };
              if (isEdit) {
                const { error: uErr } = await client.from("products").update(payload).eq("id", product.id);
                if (uErr) throw uErr;
                await logAudit("product", product.id, "update_product", { name });
              } else {
                payload.slug = `${slugify(name)}-${crypto.randomUUID().slice(0, 6)}`;
                const { data: created, error: iErr } = await client.from("products").insert(payload).select("id").single();
                if (iErr) throw iErr;
                await logAudit("product", created.id, "create_product", { name });
              }
              toast("Catalogue product saved.", "success");
              close();
              renderCatalogueView(ctx);
            } catch (err) {
              toast(err.message, "error");
            } finally {
              btn.disabled = false;
            }
          });
        }
      });
    };

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Product Catalogue</h1>
          <p class="page-subtitle">Manages the live product showcase on sunildigitals.vercel.app (enquiry-only, no prices).</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-accent" id="add-prod-btn"><i data-lucide="plus"></i><span>Add Product</span></button>
        </div>
      </div>

      ${products.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Photo</th><th>Product</th><th>Category</th><th class="num">Order</th><th>Visibility</th><th class="actions">Actions</th></tr></thead>
            <tbody>
              ${products.map((p) => `
                <tr>
                  <td>${p.image_url ? `<img class="photo-thumb" src="${safeUrl(p.image_url)}" alt="">` : `<div class="photo-placeholder">Photo needed</div>`}</td>
                  <td><strong>${escapeHtml(p.name)}</strong><div class="muted" style="font-size:11px">${escapeHtml(p.description)}</div></td>
                  <td>${escapeHtml(p.categories?.name || "Uncategorised")}</td>
                  <td class="num">${p.display_order}</td>
                  <td><span class="status-label ${p.is_active ? "success" : "warn"}">${p.is_active ? "Published" : "Hidden"}</span></td>
                  <td class="actions">
                    <button type="button" class="btn btn-ghost btn-sm" data-edit-prod="${escapeHtml(p.id)}">Edit</button>
                    <button type="button" class="btn btn-ghost btn-sm text-danger" data-del-prod="${escapeHtml(p.id)}">Delete</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : renderEmptyState({ icon: "package", title: "No database products yet", description: "Add products with real shop photographs to replace the starter catalogue on the public website." })}
    `;

    refreshIcons(root);
    root.querySelector("#add-prod-btn").addEventListener("click", () => openProductModal(null));
    root.querySelectorAll("[data-edit-prod]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = products.find((item) => item.id === btn.dataset.editProd);
        if (p) openProductModal(p);
      });
    });
    root.querySelectorAll("[data-del-prod]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const p = products.find((item) => item.id === btn.dataset.delProd);
        if (!p) return;
        const res = await confirmAction({
          title: `Delete "${p.name}"?`,
          message: "This permanently removes the product from the public website catalogue.",
          confirmLabel: "Delete Product",
          danger: true
        });
        if (!res.confirmed) return;
        const { error: dErr } = await client.from("products").delete().eq("id", p.id);
        if (dErr) { toast(dErr.message, "error"); return; }
        await logAudit("product", p.id, "delete_product", { name: p.name });
        toast("Product deleted.", "success");
        renderCatalogueView(ctx);
      });
    });
  } catch (err) {
    root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 3. Categories CRUD
export async function renderCategoriesView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Categories…</div>`;
  const client = getSupabaseClient();

  try {
    const { data: categories = [], error } = await client.from("categories").select("*").order("display_order").order("name");
    if (error) throw error;

    const openCatModal = (cat = null) => {
      const isEdit = !!cat;
      openModal({
        eyebrow: "PRODUCT CATEGORIES",
        title: isEdit ? `Edit ${cat.name}` : "Add Category",
        html: `
          <form id="cat-form" class="stack-form">
            <div class="field"><label>Category Name *</label><input name="name" type="text" required maxlength="50" value="${escapeHtml(cat?.name || "")}"></div>
            <div class="field"><label>Display Order</label><input name="display_order" type="number" value="${escapeHtml(cat?.display_order ?? categories.length + 1)}"></div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary">${isEdit ? "Update Category" : "Save Category"}</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector("#cat-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const name = String(fd.get("name") || "").trim();
            const payload = {
              name,
              slug: slugify(name),
              display_order: Number(fd.get("display_order") || 0)
            };
            const res = isEdit
              ? await client.from("categories").update(payload).eq("id", cat.id)
              : await client.from("categories").insert(payload);
            if (res.error) { toast(res.error.message, "error"); return; }
            toast("Category saved.", "success");
            close();
            renderCategoriesView(ctx);
          });
        }
      });
    };

    root.innerHTML = `
      <div class="page-header">
        <div><h1>Product Categories</h1><p class="page-subtitle">Filter categories displayed on the public product catalogue.</p></div>
        <div class="page-actions"><button type="button" class="btn btn-accent" id="add-cat-btn"><i data-lucide="plus"></i><span>Add Category</span></button></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Slug</th><th class="num">Order</th><th class="actions">Actions</th></tr></thead>
          <tbody>
            ${categories.map((c) => `
              <tr>
                <td><strong>${escapeHtml(c.name)}</strong></td>
                <td class="muted">${escapeHtml(c.slug)}</td>
                <td class="num">${c.display_order}</td>
                <td class="actions">
                  <button type="button" class="btn btn-ghost btn-sm" data-edit-cat="${escapeHtml(c.id)}">Edit</button>
                  <button type="button" class="btn btn-ghost btn-sm text-danger" data-del-cat="${escapeHtml(c.id)}">Delete</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    refreshIcons(root);
    root.querySelector("#add-cat-btn").addEventListener("click", () => openCatModal(null));
    root.querySelectorAll("[data-edit-cat]").forEach((b) => {
      b.addEventListener("click", () => {
        const c = categories.find((item) => item.id === b.dataset.editCat);
        if (c) openCatModal(c);
      });
    });
    root.querySelectorAll("[data-del-cat]").forEach((b) => {
      b.addEventListener("click", async () => {
        const c = categories.find((item) => item.id === b.dataset.delCat);
        if (!c) return;
        const res = await confirmAction({
          title: `Delete "${c.name}"?`,
          message: "Products in this category will become uncategorised.",
          confirmLabel: "Delete Category",
          danger: true
        });
        if (!res.confirmed) return;
        const { error: dErr } = await client.from("categories").delete().eq("id", c.id);
        if (dErr) { toast(dErr.message, "error"); return; }
        toast("Category deleted.", "success");
        renderCategoriesView(ctx);
      });
    });
  } catch (err) {
    root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 4. Gallery & Services CMS
export async function renderGalleryView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Gallery &amp; Services…</div>`;
  const client = getSupabaseClient();

  try {
    const [{ data: gallery = [], error }, { data: svcSetting }] = await Promise.all([
      client.from("website_gallery").select("*").order("display_order"),
      client.from("website_settings").select("value").eq("key", "services_list").maybeSingle()
    ]);
    if (error) throw error;
    const services = Array.isArray(svcSetting?.value) ? svcSetting.value : [];

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Gallery &amp; Services</h1>
          <p class="page-subtitle">Upload actual shop photographs only (never stock or generated images) and manage highlighted services.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-accent" id="add-gal-btn"><i data-lucide="plus"></i><span>Add Gallery Photo</span></button>
        </div>
      </div>

      <section class="panel">
        <div class="panel-header"><h3 class="panel-title">Shop Work Gallery (${gallery.length})</h3></div>
        ${gallery.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Photo</th><th>Title &amp; Caption</th><th class="num">Order</th><th>Status</th><th class="actions">Actions</th></tr></thead>
              <tbody>
                ${gallery.map((g) => `
                  <tr>
                    <td><img class="photo-thumb" src="${safeUrl(g.image_url)}" alt=""></td>
                    <td><strong>${escapeHtml(g.title)}</strong><div class="muted" style="font-size:11px">${escapeHtml(g.caption)}</div></td>
                    <td class="num">${g.display_order}</td>
                    <td><span class="status-label ${g.is_active ? "success" : "warn"}">${g.is_active ? "Visible" : "Hidden"}</span></td>
                    <td class="actions">
                      <button type="button" class="btn btn-ghost btn-sm" data-toggle-gal="${escapeHtml(g.id)}" data-active="${g.is_active ? "1" : "0"}">${g.is_active ? "Hide" : "Show"}</button>
                      <button type="button" class="btn btn-ghost btn-sm text-danger" data-del-gal="${escapeHtml(g.id)}">Remove</button>
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : renderEmptyState({ icon: "images", title: "No gallery photographs uploaded", description: "Upload real completed LED boards, laser cutting, acrylic, and number plate photos from your shop." })}
      </section>

      <section class="panel">
        <div class="panel-header"><h3 class="panel-title">Configured Services (${services.length})</h3></div>
        <ul class="list-clean">
          ${services.map((s) => `
            <li>
              <div><strong>${escapeHtml(s.name)}</strong><div class="muted" style="font-size:12px">${escapeHtml(s.summary)}</div></div>
              <span class="muted">${escapeHtml(s.slug)}</span>
            </li>
          `).join("")}
        </ul>
      </section>
    `;

    refreshIcons(root);
    root.querySelector("#add-gal-btn").addEventListener("click", () => {
      openModal({
        eyebrow: "GALLERY",
        title: "Upload Real Shop Photograph",
        html: `
          <form id="gal-form" class="stack-form">
            <div class="field"><label>Title *</label><input name="title" type="text" required></div>
            <div class="field"><label>Caption</label><input name="caption" type="text"></div>
            <div class="field"><label>Photograph (JPG, PNG, WebP · max 5 MB) *</label><input name="image" type="file" accept="image/jpeg,image/png,image/webp" required></div>
            <div class="field"><label>Alt Text</label><input name="alt_text" type="text" required></div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary" id="gal-save">Upload Photo</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector("#gal-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const btn = body.querySelector("#gal-save");
            const fd = new FormData(e.currentTarget);
            btn.disabled = true;
            try {
              const url = await uploadPublicProductImage(fd.get("image"));
              const { error: insErr } = await client.from("website_gallery").insert({
                title: String(fd.get("title") || "").trim(),
                caption: String(fd.get("caption") || "").trim(),
                image_url: url,
                alt_text: String(fd.get("alt_text") || "").trim(),
                display_order: gallery.length + 1
              });
              if (insErr) throw insErr;
              toast("Gallery photograph uploaded.", "success");
              close();
              renderGalleryView(ctx);
            } catch (err) {
              toast(err.message, "error");
            } finally {
              btn.disabled = false;
            }
          });
        }
      });
    });

    root.querySelectorAll("[data-toggle-gal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const isActive = btn.dataset.active === "1";
        const { error: uErr } = await client.from("website_gallery").update({ is_active: !isActive }).eq("id", btn.dataset.toggleGal);
        if (uErr) { toast(uErr.message, "error"); return; }
        toast(!isActive ? "Photo set visible." : "Photo hidden.", "success");
        renderGalleryView(ctx);
      });
    });

    root.querySelectorAll("[data-del-gal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await confirmAction({ title: "Remove gallery item?", message: "This removes the photo from the gallery table.", confirmLabel: "Remove", danger: true });
        if (!res.confirmed) return;
        const { error: dErr } = await client.from("website_gallery").delete().eq("id", btn.dataset.delGal);
        if (dErr) { toast(dErr.message, "error"); return; }
        renderGalleryView(ctx);
      });
    });
  } catch (err) {
    root.innerHTML = isSchemaMissingError(err) ? renderMigrationNotice() : `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 5. Google Reviews & SEO
export async function renderReviewsSeoView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Checking Google Reviews &amp; SEO…</div>`;
  const client = getSupabaseClient();

  try {
    const [{ data: seoSetting }, reviewsRes] = await Promise.all([
      client.from("website_settings").select("value").eq("key", "seo_settings").maybeSingle(),
      client.functions.invoke("google-reviews").catch((err) => ({ data: null, error: err }))
    ]);

    const seo = seoSetting?.value || {};
    const revData = reviewsRes?.data;
    const revConnected = Array.isArray(revData?.reviews) && revData.reviews.length > 0;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Google Reviews &amp; SEO</h1>
          <p class="page-subtitle">Verify genuine Google Places API connection and manage public SEO metadata.</p>
        </div>
      </div>

      <div class="split-2">
        <section class="panel">
          <div class="panel-header">
            <h3 class="panel-title">Google Reviews Edge Function</h3>
            <span class="status-label ${revConnected ? "success" : "warn"}">${revConnected ? "Connected" : "Connection Pending"}</span>
          </div>
          <p style="font-size:13px">${escapeHtml(revData?.message || (revConnected ? `Showing ${revData.reviews.length} live Google reviews (Rating: ${revData.rating ?? "—"}).` : "Set GOOGLE_MAPS_API_KEY and GOOGLE_PLACE_ID in Supabase Edge Function secrets to display live Google reviews."))}</p>
          <a href="https://share.google/499Ie1ZfndIezamiZ" target="_blank" rel="noopener" class="btn btn-outline btn-sm">Open Google Business Profile</a>
        </section>

        <section class="panel">
          <div class="panel-header"><h3 class="panel-title">SEO Configuration</h3></div>
          <form id="seo-form" class="stack-form">
            <div class="field"><label>Meta Title</label><input name="meta_title" type="text" value="${escapeHtml(seo.meta_title || "Sunil Stickering & Digitals | Narasaraopet")}"></div>
            <div class="field"><label>Meta Description</label><textarea name="meta_description" rows="2">${escapeHtml(seo.meta_description || "")}</textarea></div>
            <div class="field"><label>Canonical URL</label><input name="canonical_url" type="text" value="${escapeHtml(seo.canonical_url || "https://sunildigitals.vercel.app/")}"></div>
            <div><button type="submit" class="btn btn-primary btn-sm">Save SEO Settings</button></div>
          </form>
        </section>
      </div>
    `;

    refreshIcons(root);
    root.querySelector("#seo-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const { error } = await client.from("website_settings").upsert({
        key: "seo_settings",
        is_public: true,
        value: {
          ...seo,
          meta_title: String(fd.get("meta_title") || "").trim(),
          meta_description: String(fd.get("meta_description") || "").trim(),
          canonical_url: String(fd.get("canonical_url") || "").trim()
        }
      });
      if (error) { toast(error.message, "error"); return; }
      toast("SEO settings updated.", "success");
    });
  } catch (err) {
    root.innerHTML = isSchemaMissingError(err) ? renderMigrationNotice() : `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 6. Website Settings & Language Scaffold
export async function renderSettingsView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Settings…</div>`;
  const client = getSupabaseClient();

  try {
    const { data: row, error } = await client.from("website_settings").select("value").eq("key", "business_profile").maybeSingle();
    if (error) throw error;
    const profile = row?.value || {};

    root.innerHTML = `
      <div class="page-header">
        <div><h1>Website &amp; Shop Settings</h1><p class="page-subtitle">Business contact profile and language preferences (English active, Telugu architecture ready).</p></div>
      </div>

      <section class="panel">
        <form id="settings-form" class="stack-form">
          <div class="form-grid">
            <div class="field"><label>Business Name</label><input name="name" type="text" value="${escapeHtml(profile.name || "Sunil Stickering & Digitals")}"></div>
            <div class="field"><label>Email</label><input name="email" type="email" value="${escapeHtml(profile.email || "sunilstickering@gmail.com")}"></div>
            <div class="field"><label>WhatsApp Number (with country code)</label><input name="whatsapp" type="text" value="${escapeHtml(profile.whatsapp || "919949894891")}"></div>
            <div class="field"><label>Working Hours</label><input name="hours" type="text" value="${escapeHtml(profile.hours || "Monday - Saturday, 9:00 AM - 8:00 PM")}"></div>
            <div class="field span-2"><label>Shop Address</label><input name="address" type="text" value="${escapeHtml(profile.address || "")}"></div>
            <div class="field">
              <label>Admin Interface Language</label>
              <select name="admin_locale">
                <option value="en" ${getLocale() === "en" ? "selected" : ""}>English (Default)</option>
                <option value="te" ${getLocale() === "te" ? "selected" : ""}>Telugu (Scaffold Ready)</option>
              </select>
            </div>
          </div>
          <div><button type="submit" class="btn btn-primary">Save Settings</button></div>
        </form>
      </section>

      ${isOwner() ? `
      <section class="panel security-zone">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">Restricted High-Risk Area: Previous Shop Entry Cleanup</h3>
            <p class="muted" style="font-size:12px;margin:4px 0 0">Strictly locked to the active shop owner. Requires cutoff date, count preview, password re-entry, and typed confirmation.</p>
          </div>
          <span class="status-label danger">Locked · High Risk</span>
        </div>

        <div class="security-lock-note">
          <strong>Always protected (never deleted):</strong> Public website products, categories, gallery photos, website settings, customer enquiries, owner/staff accounts, audit logs, and <strong>all uploaded images/files</strong>.
          Only previous operational shop entries dated on or before your chosen cutoff date can be removed.
        </div>

        <div id="high-risk-controls">
          <button type="button" class="btn btn-outline btn-sm" id="unlock-cleanup-btn">
            <i data-lucide="lock"></i><span>Unlock High-Risk Cleanup</span>
          </button>
          <div id="unlocked-cleanup-area" class="unlocked-actions" hidden>
            <button type="button" class="btn btn-danger btn-sm" id="clear-test-data-btn">
              <i data-lucide="shield-alert"></i><span>Open Restricted Cleanup</span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" id="relock-cleanup-btn">Re-lock</button>
          </div>
        </div>
      </section>
      ` : ""}
    `;

    refreshIcons(root);

    root.querySelector("#settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      localStorage.setItem(LOCALE_STORAGE_KEY, String(fd.get("admin_locale") || "en"));
      const { error: upErr } = await client.from("website_settings").upsert({
        key: "business_profile",
        is_public: true,
        value: {
          ...profile,
          name: String(fd.get("name") || "").trim(),
          email: String(fd.get("email") || "").trim(),
          whatsapp: String(fd.get("whatsapp") || "").trim(),
          hours: String(fd.get("hours") || "").trim(),
          address: String(fd.get("address") || "").trim()
        }
      });
      if (upErr) { toast(upErr.message, "error"); return; }
      toast("Settings saved.", "success");
    });

    const unlockBtn = root.querySelector("#unlock-cleanup-btn");
    const unlockedArea = root.querySelector("#unlocked-cleanup-area");
    const relockBtn = root.querySelector("#relock-cleanup-btn");
    unlockBtn?.addEventListener("click", () => {
      if (!isOwner()) return;
      unlockBtn.hidden = true;
      unlockedArea.hidden = false;
    });
    relockBtn?.addEventListener("click", () => {
      unlockedArea.hidden = true;
      unlockBtn.hidden = false;
    });

    root.querySelector("#clear-test-data-btn")?.addEventListener("click", () => {
      if (!isOwner()) return;
      const me = getCurrentAdminProfile();
      const ownerEmail = String(me?.email || "").trim().toLowerCase();
      const today = todayIST();
      const REQUIRED_PHRASE = "CLEAR SHOP TEST DATA";
      let previewData = null;

      openModal({
        eyebrow: "RESTRICTED OWNER SECURITY ZONE",
        title: "Clean Up Previous Shop Entries Only",
        html: `
          <form id="hr-cleanup-form" class="stack-form">
            <div class="cleanup-scope-grid">
              <div class="scope-box safe">
                <h4>Always Protected (Never Deleted)</h4>
                <ul>
                  <li>Website products &amp; categories</li>
                  <li>Website gallery &amp; settings</li>
                  <li>All uploaded images &amp; files</li>
                  <li>Customer enquiries (website/WhatsApp)</li>
                  <li>Owner &amp; staff accounts + audit log</li>
                </ul>
              </div>
              <div class="scope-box danger">
                <h4>Eligible Previous Shop Entries</h4>
                <ul>
                  <li>Payments &amp; expenses (&le; cutoff date)</li>
                  <li>Work entries without newer payments</li>
                  <li>Reminders &amp; daily closings</li>
                  <li>Optional: purchases &amp; stock logs</li>
                  <li>Optional: unused customers &amp; suppliers</li>
                </ul>
              </div>
            </div>

            <div class="form-grid">
              <div class="field">
                <label for="hr-cutoff">Delete shop entries dated on or before *</label>
                <input id="hr-cutoff" name="cutoff_date" type="date" value="${today}" max="${today}" required>
                <small>Newer entries after this date are never deleted.</small>
              </div>
              <div class="field">
                <label>Optional Extra Shop Scope (Off by Default)</label>
                <label class="check-row" style="margin-top:4px"><input type="checkbox" id="hr-inc-inv" name="include_inventory"><span>Include previous purchases &amp; stock movements (rolls back stock)</span></label>
                <label class="check-row"><input type="checkbox" id="hr-inc-parties" name="include_unused_parties"><span>Include unused customers &amp; suppliers (no remaining links)</span></label>
              </div>
            </div>

            <div class="cleanup-preview-box">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <strong>Step 1: Preview Exact Counts</strong>
                <button type="button" class="btn btn-outline btn-sm" id="hr-preview-btn">
                  <i data-lucide="search"></i><span>Preview Counts</span>
                </button>
              </div>
              <div id="hr-preview-output" class="muted" style="margin-top:8px">Click Preview Counts before deletion can be unlocked.</div>
            </div>

            <div class="form-grid">
              <div class="field">
                <label for="hr-email">Step 2: Confirm Owner Email *</label>
                <input id="hr-email" name="owner_email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="${escapeHtml(ownerEmail || "owner@email.com")}" required>
              </div>
              <div class="field">
                <label for="hr-password">Step 3: Re-enter Owner Password *</label>
                <div class="password-field">
                  <input id="hr-password" name="owner_password" type="password" autocomplete="current-password" placeholder="Enter your owner password" required>
                  <button type="button" class="password-toggle" data-toggle-password="hr-password" aria-label="Show password" aria-pressed="false" title="Show password">
                    <i data-lucide="eye"></i>
                  </button>
                </div>
              </div>
              <div class="field span-2">
                <label for="hr-phrase">Step 4: Type <strong>${REQUIRED_PHRASE}</strong> exactly *</label>
                <input id="hr-phrase" name="confirm_phrase" type="text" autocomplete="off" spellcheck="false" placeholder="${REQUIRED_PHRASE}" required>
              </div>
            </div>

            <label class="check-row">
              <input type="checkbox" id="hr-ack" required>
              <span>I understand these previous shop entries will be permanently deleted, while all website data, enquiries, and images remain untouched.</span>
            </label>

            <p id="hr-error" class="form-status error" hidden></p>

            <div class="modal-actions">
              <button type="submit" class="btn btn-danger" id="hr-submit-btn" disabled>
                <i data-lucide="trash-2"></i><span>Permanently Delete Previous Shop Entries</span>
              </button>
            </div>
          </form>
        `,
        onMount(body, close) {
          refreshIcons(body);
          initPasswordToggles(body);

          const cutoffEl = body.querySelector("#hr-cutoff");
          const invEl = body.querySelector("#hr-inc-inv");
          const partiesEl = body.querySelector("#hr-inc-parties");
          const previewBtn = body.querySelector("#hr-preview-btn");
          const previewOut = body.querySelector("#hr-preview-output");
          const emailEl = body.querySelector("#hr-email");
          const passEl = body.querySelector("#hr-password");
          const phraseEl = body.querySelector("#hr-phrase");
          const ackEl = body.querySelector("#hr-ack");
          const errEl = body.querySelector("#hr-error");
          const submitBtn = body.querySelector("#hr-submit-btn");

          const showErr = (msg) => {
            errEl.textContent = msg;
            errEl.hidden = !msg;
          };

          const syncSubmitState = () => {
            const ready = Boolean(
              previewData &&
              emailEl.value.trim() &&
              passEl.value &&
              phraseEl.value.trim() === REQUIRED_PHRASE &&
              ackEl.checked &&
              cutoffEl.value &&
              cutoffEl.value <= today
            );
            submitBtn.disabled = !ready;
          };

          const invalidatePreview = () => {
            previewData = null;
            previewOut.innerHTML = `<span class="muted">Scope changed — click Preview Counts again to verify exact rows.</span>`;
            syncSubmitState();
          };

          [cutoffEl, invEl, partiesEl].forEach((el) => el.addEventListener("change", invalidatePreview));
          [emailEl, passEl, phraseEl, ackEl].forEach((el) => {
            el.addEventListener("input", syncSubmitState);
            el.addEventListener("change", syncSubmitState);
          });

          previewBtn.addEventListener("click", async () => {
            showErr("");
            const cutoff = cutoffEl.value;
            if (!cutoff || cutoff > today) {
              showErr("Select a valid cutoff date on or before today.");
              return;
            }
            previewBtn.disabled = true;
            previewOut.textContent = "Checking eligible shop entries…";
            try {
              const { data, error: pvErr } = await client.rpc("rpc_preview_shop_test_data_cleanup", {
                p_cutoff_date: cutoff,
                p_include_inventory: invEl.checked,
                p_include_unused_parties: partiesEl.checked
              });
              if (pvErr) throw pvErr;
              previewData = data;
              const items = [
                ["Work Entries", data.work_entries],
                ["Payments", data.payments],
                ["Expenses", data.expenses],
                ["Reminders", data.reminders],
                ["Daily Closings", data.daily_closings]
              ];
              if (invEl.checked) {
                items.push(["Purchases", data.purchases], ["Stock Movements", data.inventory_movements]);
              }
              if (partiesEl.checked) {
                items.push(["Unused Customers", data.unused_customers], ["Unused Suppliers", data.unused_suppliers]);
              }
              const skippedNotes = [];
              if (data.work_entries_skipped_newer_payments > 0) {
                skippedNotes.push(`${data.work_entries_skipped_newer_payments} work entry(ies) kept because they have newer payments`);
              }
              if (data.purchases_skipped_newer_expenses > 0) {
                skippedNotes.push(`${data.purchases_skipped_newer_expenses} purchase(s) kept because they have newer expenses`);
              }
              previewOut.innerHTML = `
                <div>Eligible shop entries dated on or before <strong>${formatDateIN(data.cutoff_date)}</strong> (website items &amp; all images stay untouched):</div>
                <div class="cleanup-preview-grid">
                  ${items.map(([label, count]) => `<div class="cleanup-preview-item"><strong>${Number(count || 0)}</strong><span>${escapeHtml(label)}</span></div>`).join("")}
                </div>
                ${skippedNotes.length ? `<div class="muted" style="margin-top:8px">Auto-protected: ${escapeHtml(skippedNotes.join(" · "))}</div>` : ""}
              `;
            } catch (err) {
              previewData = null;
              previewOut.innerHTML = `<span class="text-danger">${escapeHtml(err.message || "Could not preview cleanup counts.")}</span>`;
            } finally {
              previewBtn.disabled = false;
              syncSubmitState();
            }
          });

          body.querySelector("#hr-cleanup-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            showErr("");
            if (!isOwner()) {
              showErr("Access denied: only the active shop owner can perform this action.");
              return;
            }
            if (!previewData) {
              showErr("Run Preview Counts first.");
              return;
            }
            const typedEmail = emailEl.value.trim().toLowerCase();
            if (ownerEmail && typedEmail !== ownerEmail) {
              showErr("Owner email does not match your signed-in account.");
              return;
            }
            if (phraseEl.value.trim() !== REQUIRED_PHRASE) {
              showErr(`Type exactly: ${REQUIRED_PHRASE}`);
              return;
            }

            submitBtn.disabled = true;
            try {
              const { data: sessionRes } = await client.auth.getUser();
              const currentUid = sessionRes?.user?.id;
              if (!currentUid) throw new Error("Your session expired. Sign in again.");

              // Re-authenticate live with password so an unattended session cannot trigger deletion
              const { data: authData, error: authErr } = await client.auth.signInWithPassword({
                email: typedEmail,
                password: passEl.value
              });
              if (authErr || !authData?.user || authData.user.id !== currentUid) {
                throw new Error("Owner password verification failed. Nothing was deleted.");
              }

              const { data: res, error: clrErr } = await client.rpc("rpc_clear_test_shop_data", {
                p_confirm_phrase: REQUIRED_PHRASE,
                p_owner_email: typedEmail,
                p_cutoff_date: cutoffEl.value,
                p_include_inventory: invEl.checked,
                p_include_unused_parties: partiesEl.checked
              });
              if (clrErr) throw clrErr;

              const d = res?.deleted || {};
              const totalRemoved = Object.values(d).reduce((s, n) => s + Number(n || 0), 0);
              toast(`Cleared ${totalRemoved} previous shop entries. Website data & all images preserved.`, "success");
              close();
              unlockedArea.hidden = true;
              unlockBtn.hidden = false;
              ctx.refreshCounts?.();
            } catch (err) {
              showErr(err.message || "Cleanup failed. Nothing was deleted.");
              syncSubmitState();
            } finally {
              resetPasswordFields(body);
            }
          });
        }
      });
    });
  } catch (err) {
    root.innerHTML = isSchemaMissingError(err) ? renderMigrationNotice() : `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 7. Staff & Access Control (Strictly Separated Owner vs. Staff tables)
export async function renderStaffView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Staff &amp; Access…</div>`;
  const client = getSupabaseClient();
  const me = getCurrentAdminProfile();

  try {
    const [
      { data: owners = [], error: oErr },
      { data: staffList = [], error: sErr }
    ] = await Promise.all([
      client.from("admin_users").select("user_id, display_name, role, is_active, created_at").order("created_at"),
      client.from("staff_users").select("user_id, display_name, is_active, notes, created_at").order("created_at")
    ]);
    if (oErr) throw oErr;

    const migration006Missing = Boolean(sErr && isSchemaMissingError(sErr));
    if (sErr && !migration006Missing) throw sErr;

    const canManage = isOwner();

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Staff &amp; Access Control</h1>
          <p class="page-subtitle">Admin/Owner and Staff accounts are stored in completely separate tables. Staff can never sign in to /admin.</p>
        </div>
        <div class="page-actions">
          <a href="/staff" target="_blank" rel="noopener" class="btn btn-outline btn-sm"><i data-lucide="smartphone"></i><span>Open Staff Desk</span></a>
          ${canManage && !migration006Missing ? `<button type="button" class="btn btn-accent btn-sm" id="add-staff-btn"><i data-lucide="user-plus"></i><span>Add Staff Account</span></button>` : ""}
        </div>
      </div>

      ${migration006Missing ? `
        <div class="notice-bar" style="border-left:3px solid var(--danger)">
          <span><strong>Action required:</strong> Run <code>supabase/migrations/006_separate_admin_and_staff_tables.sql</code> in your Supabase SQL Editor to separate Owner and Staff into dedicated tables and remove the default owner loophole.</span>
        </div>
      ` : ""}

      <div class="notice-bar">
        <span>Signed in as <strong>${escapeHtml(me?.email || "")}</strong> (Owner). <strong>Zero overlap rule:</strong> Adding someone to Staff puts them in <code>public.staff_users</code> only—they have zero access to <code>/admin</code>, settings, website content, deletions, or reversals.</span>
      </div>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">Shop Staff Accounts (${(staffList || []).length})</h3>
            <p class="muted" style="font-size:12px;margin:4px 0 0">Stored in <code>public.staff_users</code>. Can only use <code>/staff</code> to add/edit walk-in work and daily money flow.</p>
          </div>
          <span class="status-label info">Staff Desk Only</span>
        </div>
        ${(staffList || []).length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>User UUID</th><th>Display Name</th><th>Notes</th><th>Status</th><th>Added</th>${canManage ? `<th class="actions">Actions</th>` : ""}</tr></thead>
              <tbody>
                ${staffList.map((s) => `
                  <tr>
                    <td class="tabular" style="font-size:12px">${escapeHtml(s.user_id)}</td>
                    <td><strong>${escapeHtml(s.display_name || "Staff")}</strong></td>
                    <td class="muted" style="font-size:12px">${escapeHtml(s.notes || "—")}</td>
                    <td><span class="status-label ${s.is_active !== false ? "success" : "danger"}">${s.is_active !== false ? "Active" : "Disabled"}</span></td>
                    <td class="tabular">${formatDateIN(s.created_at)}</td>
                    ${canManage ? `
                    <td class="actions">
                      <button type="button" class="btn btn-ghost btn-sm" data-edit-staff="${escapeHtml(s.user_id)}">Edit</button>
                      <button type="button" class="btn btn-ghost btn-sm ${s.is_active !== false ? "text-danger" : ""}" data-toggle-staff="${escapeHtml(s.user_id)}" data-active="${s.is_active !== false ? "1" : "0"}">${s.is_active !== false ? "Disable" : "Enable"}</button>
                      <button type="button" class="btn btn-ghost btn-sm text-danger" data-del-staff="${escapeHtml(s.user_id)}">Remove</button>
                    </td>` : ""}
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : `<p class="muted" style="margin:0">${migration006Missing ? "Run migration 006 to enable the dedicated staff list." : "No staff accounts added yet. Click Add Staff Account to grant a staff member access to /staff only."}</p>`}
      </section>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">Owner / Admin Accounts (${owners.length})</h3>
            <p class="muted" style="font-size:12px;margin:4px 0 0">Stored in <code>public.admin_users</code> (strictly locked to <code>role = 'owner'</code>). Managed separately in Supabase SQL Editor—never share with staff.</p>
          </div>
          <span class="status-label success">Admin Portal</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>User UUID</th><th>Display Name</th><th>Role</th><th>Status</th><th>Added</th></tr></thead>
            <tbody>
              ${owners.map((a) => `
                <tr>
                  <td class="tabular" style="font-size:12px">${escapeHtml(a.user_id)}</td>
                  <td><strong>${escapeHtml(a.display_name || "Owner")}</strong></td>
                  <td>${escapeHtml(a.role || "owner")}</td>
                  <td><span class="status-label ${a.is_active !== false ? "success" : "danger"}">${a.is_active !== false ? "Active" : "Disabled"}</span></td>
                  <td class="tabular">${formatDateIN(a.created_at)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </section>
    `;

    refreshIcons(root);
    const openStaffModal = (member = null) => {
      const isEdit = !!member;
      openModal({
        eyebrow: "DEDICATED STAFF LIST (NO ADMIN ACCESS)",
        title: isEdit ? `Edit Staff · ${member.display_name || "Member"}` : "Add Staff Account",
        html: `
          <form id="staff-form" class="stack-form">
            <p class="muted" style="font-size:12px;margin:0">Saves into <code>public.staff_users</code> only. This user will only be able to sign in at <strong>/staff</strong> and will be strictly blocked from <strong>/admin</strong>.</p>
            <div class="field"><label>Supabase Auth User UUID *</label><input name="user_id" type="text" required ${isEdit ? "readonly" : ""} value="${escapeHtml(member?.user_id || "")}" placeholder="e.g. 123e4567-e89b-12d3-a456-426614174000"></div>
            <div class="field"><label>Display Name *</label><input name="display_name" type="text" required value="${escapeHtml(member?.display_name || "")}" placeholder="e.g. Ramesh (Laser Operator)"></div>
            <div class="field"><label>Notes (optional)</label><input name="notes" type="text" value="${escapeHtml(member?.notes || "")}" placeholder="e.g. Front desk / workshop shift"></div>
            <div class="modal-actions"><button type="submit" class="btn btn-primary">${isEdit ? "Update Staff" : "Add to Staff List"}</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector("#staff-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            if (!isOwner()) return;
            const fd = new FormData(e.currentTarget);
            const payload = {
              user_id: String(fd.get("user_id") || "").trim(),
              display_name: String(fd.get("display_name") || "").trim(),
              notes: String(fd.get("notes") || "").trim(),
              is_active: member ? member.is_active !== false : true
            };
            const res = isEdit
              ? await client.from("staff_users").update({ display_name: payload.display_name, notes: payload.notes }).eq("user_id", member.user_id)
              : await client.from("staff_users").insert(payload);
            if (res.error) { toast(res.error.message, "error"); return; }
            await logAudit("staff", payload.user_id, isEdit ? "update_staff" : "add_staff", { display_name: payload.display_name });
            toast(isEdit ? "Staff account updated." : "Staff account added (Staff Desk only).", "success");
            close();
            renderStaffView(ctx);
          });
        }
      });
    };

    root.querySelector("#add-staff-btn")?.addEventListener("click", () => openStaffModal(null));
    root.querySelectorAll("[data-edit-staff]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = staffList.find((s) => s.user_id === btn.dataset.editStaff);
        if (m) openStaffModal(m);
      });
    });
    root.querySelectorAll("[data-toggle-staff]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!isOwner()) return;
        const active = btn.dataset.active === "1";
        const { error: uErr } = await client.from("staff_users").update({ is_active: !active }).eq("user_id", btn.dataset.toggleStaff);
        if (uErr) { toast(uErr.message, "error"); return; }
        await logAudit("staff", btn.dataset.toggleStaff, !active ? "enable_staff" : "disable_staff", {});
        toast(!active ? "Staff account enabled." : "Staff account disabled.", "success");
        renderStaffView(ctx);
      });
    });
    root.querySelectorAll("[data-del-staff]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!isOwner()) return;
        const m = staffList.find((s) => s.user_id === btn.dataset.delStaff);
        if (!m) return;
        const res = await confirmAction({
          title: `Remove staff "${m.display_name || "member"}"?`,
          message: "Immediately revokes this account's access to /staff. Their work history stays intact.",
          confirmLabel: "Remove Access",
          danger: true
        });
        if (!res.confirmed) return;
        const { error: dErr } = await client.from("staff_users").delete().eq("user_id", m.user_id);
        if (dErr) { toast(dErr.message, "error"); return; }
        await logAudit("staff", m.user_id, "remove_staff", { display_name: m.display_name });
        toast("Staff access removed.", "success");
        renderStaffView(ctx);
      });
    });
  } catch (err) {
    root.innerHTML = `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

// 8. Audit Log
export async function renderAuditView(ctx) {
  const { root } = ctx;
  root.innerHTML = `<div class="loading-panel">Loading Audit Log…</div>`;
  const client = getSupabaseClient();

  try {
    const { data: logs = [], error } = await client.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(120);
    if (error) throw error;

    root.innerHTML = `
      <div class="page-header">
        <div><h1>Audit Log</h1><p class="page-subtitle">Immutable history of work updates, payments, reversals, inventory movements, and catalogue changes.</p></div>
      </div>
      ${logs.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Timestamp (IST)</th><th>Entity</th><th>Action</th><th>Details</th></tr></thead>
            <tbody>
              ${logs.map((l) => {
                const detailPairs = Object.entries(l.details || {})
                  .filter(([, v]) => v !== null && v !== undefined && String(v) !== "")
                  .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
                  .join(" · ");
                return `
                <tr>
                  <td class="tabular">${formatDateTimeIN(l.created_at)}</td>
                  <td>${escapeHtml(l.entity_type)}</td>
                  <td><strong>${escapeHtml(l.action.replace(/_/g, " "))}</strong></td>
                  <td class="muted" style="font-size:12px">${escapeHtml(detailPairs || "—")}</td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>
      ` : renderEmptyState({ icon: "history", title: "No audit events recorded yet", description: "Actions performed in the business management system are logged here automatically." })}
    `;
  } catch (err) {
    root.innerHTML = isSchemaMissingError(err) ? renderMigrationNotice() : `<p class="form-status error">${escapeHtml(err.message)}</p>`;
  }
}

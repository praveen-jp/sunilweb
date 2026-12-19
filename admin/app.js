import { escapeHtml, t, todayIST } from "./i18n.js";
import { getSupabaseClient, isOwner, signOutAdmin, verifyOwnerAccess } from "./supabase.js";
import { initOverlayControls, refreshIcons, toast } from "./ui.js";
import { renderDashboardView, renderRemindersView } from "./dashboard.js";
import { openWorkDrawer, openWorkModal, openPaymentModal, renderDailyWorkflowView, renderWorkRegisterView } from "./work.js";
import { renderCustomersView } from "./customers.js";
import { openExpenseModal, renderDailyClosingView, renderFinanceView } from "./finance.js";
import { renderMaterialsView, renderSuppliersView } from "./inventory.js";
import { renderStaffDesk } from "./staff.js";
import {
  renderAuditView,
  renderCatalogueView,
  renderCategoriesView,
  renderEnquiriesView,
  renderGalleryView,
  renderReviewsSeoView,
  renderSettingsView,
  renderStaffView
} from "./web.js";

const ROUTE_META = {
  dashboard: { workspace: "overview", render: renderDashboardView },
  reminders: { workspace: "overview", render: renderRemindersView },
  work: { workspace: "shop", render: renderWorkRegisterView },
  workflow: { workspace: "shop", render: renderDailyWorkflowView },
  customers: { workspace: "shop", render: renderCustomersView },
  finance: { workspace: "shop", render: renderFinanceView },
  materials: { workspace: "shop", render: renderMaterialsView },
  suppliers: { workspace: "shop", render: renderSuppliersView },
  closing: { workspace: "shop", render: renderDailyClosingView },
  enquiries: { workspace: "web", render: renderEnquiriesView },
  catalogue: { workspace: "web", render: renderCatalogueView },
  categories: { workspace: "web", render: renderCategoriesView },
  gallery: { workspace: "web", render: renderGalleryView },
  "reviews-seo": { workspace: "web", render: renderReviewsSeoView },
  settings: { workspace: "web", render: renderSettingsView },
  staff: { workspace: "system", render: renderStaffView },
  audit: { workspace: "system", render: renderAuditView }
};

let activeRoute = "dashboard";

function setSidebarOpen(open) {
  const sidebar = document.getElementById("app-sidebar");
  const overlay = document.getElementById("sidebar-overlay");
  if (!sidebar || !overlay) return;
  sidebar.classList.toggle("open", open);
  overlay.hidden = !open;
}

async function refreshCounts() {
  const client = getSupabaseClient();
  if (!client) return;
  try {
    const today = todayIST();
    const [
      { count: activeWorkCount },
      { data: mats = [] },
      { count: openEnqCount },
      { count: remCount }
    ] = await Promise.all([
      client.from("work_entries").select("id", { count: "exact", head: true }).not("status", "in", "(delivered,cancelled)"),
      client.from("inventory_items").select("current_qty,min_stock_qty").eq("is_active", true),
      client.from("enquiries").select("id", { count: "exact", head: true }).in("status", ["new", "reviewed"]),
      client.from("reminders").select("id", { count: "exact", head: true }).eq("is_completed", false).lte("due_date", today)
    ]);

    const lowCount = (mats || []).filter((m) => Number(m.current_qty) <= Number(m.min_stock_qty)).length;

    const setCounter = (id, val) => {
      const el = document.getElementById(id);
      if (!el) return;
      const n = Number(val || 0);
      el.textContent = String(n);
      el.hidden = n <= 0;
    };

    setCounter("nav-count-work", activeWorkCount);
    setCounter("nav-count-lowstock", lowCount);
    setCounter("nav-count-enquiries", openEnqCount);
    setCounter("nav-count-reminders", remCount);
  } catch {
    // Migration 002 may not be run yet; fail quietly
  }
}

async function navigate(route, extraCtx = {}) {
  if (!isOwner()) {
    await signOutAdmin();
    showWorkspace({ ok: false, reason: "not_owner" });
    return;
  }
  const meta = ROUTE_META[route] || ROUTE_META.dashboard;
  activeRoute = ROUTE_META[route] ? route : "dashboard";
  window.location.hash = activeRoute;

  document.querySelectorAll("#sidebar-nav .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.route === activeRoute);
  });

  const breadcrumbs = document.getElementById("topbar-breadcrumbs");
  if (breadcrumbs) {
    breadcrumbs.innerHTML = `
      <span class="crumb-workspace">${escapeHtml(t(`workspaces.${meta.workspace}`, meta.workspace))}</span>
      <span class="crumb-sep">/</span>
      <strong class="crumb-page">${escapeHtml(t(`routes.${activeRoute}`, activeRoute))}</strong>
    `;
  }

  setSidebarOpen(false);

  const root = document.getElementById("view-root");
  await meta.render({
    root,
    navigate,
    refreshCounts,
    openWorkDetail: (id) => openWorkDrawer(id, () => navigate(activeRoute)),
    ...extraCtx
  });
}

function openStaffView(adminProfile) {
  const appShell = document.getElementById("app-shell");
  const staffRoot = document.getElementById("staff-root");
  appShell.hidden = true;
  staffRoot.hidden = false;
  renderStaffDesk({
    root: staffRoot,
    showBackToAdmin: isOwner(),
    onBackToAdmin: () => {
      staffRoot.hidden = true;
      staffRoot.innerHTML = "";
      appShell.hidden = false;
      refreshCounts();
      navigate(activeRoute);
    },
    onSignOut: async () => {
      await signOutAdmin();
      staffRoot.hidden = true;
      staffRoot.innerHTML = "";
      showWorkspace({ ok: false, reason: "no_session" });
    },
    userLabel: adminProfile?.display_name || "Staff"
  });
}

function showWorkspace(accessResult) {
  const loginScreen = document.getElementById("login-screen");
  const appShell = document.getElementById("app-shell");
  const staffRoot = document.getElementById("staff-root");
  const statusEl = document.getElementById("login-status");

  if (!accessResult.ok) {
    loginScreen.hidden = false;
    appShell.hidden = true;
    staffRoot.hidden = true;
    staffRoot.innerHTML = "";
    statusEl.classList.remove("error");
    if (accessResult.reason === "missing_config") {
      statusEl.textContent = "Add your Supabase Project URL and anon key in supabase-config.js first.";
      statusEl.classList.add("error");
      document.getElementById("login-submit").disabled = true;
    } else if (accessResult.reason === "staff_blocked") {
      statusEl.textContent = "Access denied. Staff accounts cannot sign in to the Admin portal. Use the Staff Desk at /staff.";
      statusEl.classList.add("error");
    } else if (accessResult.reason === "role_conflict") {
      statusEl.textContent = "Access blocked due to a conflicting account setup (UUID exists in both Owner and Staff tables).";
      statusEl.classList.add("error");
    } else if (accessResult.reason === "not_owner" || accessResult.reason === "not_allowlisted") {
      statusEl.textContent = "Access denied. Only active Owner/Admin accounts can sign in here.";
      statusEl.classList.add("error");
    } else if (accessResult.reason === "auth_error") {
      statusEl.textContent = accessResult.message || "Could not verify admin access.";
      statusEl.classList.add("error");
    } else {
      statusEl.textContent = "";
    }
    return;
  }

  // Defense-in-depth: never render Admin UI if role is anything other than active owner
  if (!isOwner()) {
    loginScreen.hidden = false;
    appShell.hidden = true;
    staffRoot.hidden = true;
    staffRoot.innerHTML = "";
    signOutAdmin().catch(() => {});
    statusEl.textContent = "Access denied. Only active Owner/Admin accounts can access /admin.";
    statusEl.classList.add("error");
    return;
  }

  loginScreen.hidden = true;

  staffRoot.hidden = true;
  staffRoot.innerHTML = "";
  appShell.hidden = false;

  document.getElementById("admin-user-name").textContent = accessResult.admin.display_name || "Admin";
  document.getElementById("admin-user-role").textContent = `${(accessResult.admin.role || "owner").toUpperCase()} · IST`;

  const hashRoute = window.location.hash.replace(/^#/, "");
  const initialRoute = ROUTE_META[hashRoute] ? hashRoute : "dashboard";
  refreshCounts();
  navigate(initialRoute);
}

async function init() {
  initOverlayControls();
  refreshIcons();

  const client = getSupabaseClient();
  if (!client) {
    showWorkspace({ ok: false, reason: "missing_config" });
    return;
  }

  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("login-submit");
    const statusEl = document.getElementById("login-status");
    const fd = new FormData(e.currentTarget);
    btn.disabled = true;
    statusEl.textContent = "Signing in…";
    statusEl.classList.remove("error");

    const { error } = await client.auth.signInWithPassword({
      email: String(fd.get("email") || "").trim(),
      password: String(fd.get("password") || "")
    });
    if (error) {
      statusEl.textContent = error.message;
      statusEl.classList.add("error");
      btn.disabled = false;
      return;
    }
    const access = await verifyOwnerAccess();
    if (!access.ok || !isOwner()) {
      await signOutAdmin();
      showWorkspace(access.ok ? { ok: false, reason: "not_owner" } : access);
      btn.disabled = false;
      return;
    }
    btn.disabled = false;
    showWorkspace(access);
  });

  document.getElementById("sign-out-btn").addEventListener("click", async () => {
    await signOutAdmin();
    showWorkspace({ ok: false, reason: "no_session" });
  });

  document.getElementById("sidebar-nav").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-route]");
    if (btn) navigate(btn.dataset.route);
  });

  document.getElementById("sidebar-open")?.addEventListener("click", () => setSidebarOpen(true));
  document.getElementById("sidebar-close")?.addEventListener("click", () => setSidebarOpen(false));
  document.getElementById("sidebar-overlay")?.addEventListener("click", () => setSidebarOpen(false));

  document.getElementById("quick-work-btn")?.addEventListener("click", () => {
    openWorkModal({
      quickWalkIn: true,
      onSaved: () => {
        refreshCounts();
        navigate(activeRoute);
      }
    });
  });

  document.getElementById("quick-payment-btn")?.addEventListener("click", () => {
    openPaymentModal({
      defaultType: "walk_in_sale",
      onSaved: () => {
        refreshCounts();
        navigate(activeRoute);
      }
    });
  });

  document.getElementById("quick-expense-btn")?.addEventListener("click", () => {
    openExpenseModal({
      onSaved: () => {
        refreshCounts();
        navigate(activeRoute);
      }
    });
  });

  document.getElementById("switch-staff-btn")?.addEventListener("click", async () => {
    const access = await verifyOwnerAccess();
    if (access.ok && isOwner()) openStaffView(access.admin);
  });

  window.addEventListener("hashchange", () => {
    const route = window.location.hash.replace(/^#/, "");
    if (route && ROUTE_META[route] && route !== activeRoute) {
      navigate(route);
    }
  });

  const access = await verifyOwnerAccess();
  if (!access.ok && access.session) {
    await signOutAdmin();
  }
  showWorkspace(access);
}

document.addEventListener("DOMContentLoaded", () => {
  init().catch((err) => {
    toast(err?.message || "Failed to initialize admin workspace.", "error");
  });
});

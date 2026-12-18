import { getSupabaseClient, isOwner, verifyAdminAccess } from "./supabase.js";
import { renderWorkerDesk } from "./worker.js";
import { initOverlayControls, refreshIcons, toast } from "./ui.js";

function showWorkerAuth(access) {
  const loginScreen = document.getElementById("login-screen");
  const workerRoot = document.getElementById("worker-root");
  const statusEl = document.getElementById("login-status");

  if (!access.ok) {
    loginScreen.hidden = false;
    workerRoot.hidden = true;
    workerRoot.innerHTML = "";
    if (access.reason === "missing_config") {
      statusEl.textContent = "Add your Supabase Project URL and anon key in supabase-config.js first.";
      statusEl.classList.add("error");
      document.getElementById("login-submit").disabled = true;
    } else if (access.reason === "not_allowlisted") {
      statusEl.textContent = "This account is not yet added to public.admin_users. Ask the shop owner to activate it.";
      statusEl.classList.add("error");
    }
    return;
  }

  loginScreen.hidden = true;
  workerRoot.hidden = false;
  renderWorkerDesk({
    root: workerRoot,
    showBackToAdmin: isOwner(),
    onBackToAdmin: () => {
      window.location.href = "/admin.html";
    },
    onSignOut: async () => {
      await getSupabaseClient().auth.signOut();
      showWorkerAuth({ ok: false, reason: "no_session" });
    },
    userLabel: access.admin.display_name || "Staff"
  });
}

async function init() {
  initOverlayControls();
  refreshIcons();

  const client = getSupabaseClient();
  if (!client) {
    showWorkerAuth({ ok: false, reason: "missing_config" });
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
    const access = await verifyAdminAccess();
    if (!access.ok) {
      await client.auth.signOut();
    }
    btn.disabled = false;
    showWorkerAuth(access);
  });

  const access = await verifyAdminAccess();
  showWorkerAuth(access);
}

document.addEventListener("DOMContentLoaded", () => {
  init().catch((err) => toast(err?.message || "Failed to load Worker Desk.", "error"));
});

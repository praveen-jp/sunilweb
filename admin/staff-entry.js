import {
  getSupabaseClient,
  isOwner,
  signOutAdmin,
  verifyStaffAccess
} from "./supabase.js";
import { renderStaffDesk } from "./staff.js";
import { clearSensitiveDom, initOverlayControls, refreshIcons, resetPasswordFields, toast } from "./ui.js";

function showStaffAuth(access) {
  const loginScreen = document.getElementById("login-screen");
  const staffRoot = document.getElementById("staff-root");
  const statusEl = document.getElementById("login-status");

  if (!access.ok) {
    clearSensitiveDom();
    loginScreen.hidden = false;
    staffRoot.hidden = true;
    statusEl.classList.remove("error");
    if (access.reason === "missing_config") {
      statusEl.textContent = "Sign-in is currently unavailable. Please contact the shop owner.";
      statusEl.classList.add("error");
      document.getElementById("login-submit").disabled = true;
    } else if (
      access.reason === "disabled" ||
      access.reason === "not_staff_allowlisted" ||
      access.reason === "not_allowlisted"
    ) {
      statusEl.textContent = "Unable to sign in. Check your credentials or contact the shop owner.";
      statusEl.classList.add("error");
    } else if (access.reason === "auth_error") {
      statusEl.textContent = "Unable to verify access right now. Please try again.";
      statusEl.classList.add("error");
    } else {
      statusEl.textContent = "";
    }
    return;
  }

  loginScreen.hidden = true;
  staffRoot.hidden = false;
  renderStaffDesk({
    root: staffRoot,
    showBackToAdmin: isOwner(),
    onBackToAdmin: () => {
      window.location.href = "/admin";
    },
    onSignOut: async () => {
      await signOutAdmin();
      showStaffAuth({ ok: false, reason: "no_session" });
    },
    userLabel: access.admin.display_name || "Staff"
  });
}

async function init() {
  initOverlayControls();
  refreshIcons();

  const client = getSupabaseClient();
  if (!client) {
    showStaffAuth({ ok: false, reason: "missing_config" });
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

    const emailVal = String(fd.get("email") || "").trim();
    const passVal = String(fd.get("password") || "");
    resetPasswordFields(e.currentTarget);

    const { error } = await client.auth.signInWithPassword({
      email: emailVal,
      password: passVal
    });
    if (error) {
      statusEl.textContent = "Unable to sign in. Check your email and password.";
      statusEl.classList.add("error");
      btn.disabled = false;
      return;
    }
    const access = await verifyStaffAccess();
    if (!access.ok) {
      await signOutAdmin();
      btn.disabled = false;
      showStaffAuth(access);
      return;
    }
    btn.disabled = false;
    showStaffAuth(access);
  });

  window.addEventListener("pageshow", async (ev) => {
    if (ev.persisted) {
      clearSensitiveDom();
      const refreshed = await verifyStaffAccess();
      if (!refreshed.ok && refreshed.session) {
        await signOutAdmin();
      }
      showStaffAuth(refreshed);
    }
  });

  client.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") {
      clearSensitiveDom();
      const staffRoot = document.getElementById("staff-root");
      const loginScreen = document.getElementById("login-screen");
      if (staffRoot) staffRoot.hidden = true;
      if (loginScreen) loginScreen.hidden = false;
    }
  });

  const access = await verifyStaffAccess();
  if (!access.ok && access.session) {
    await signOutAdmin();
  }
  showStaffAuth(access);
}

document.addEventListener("DOMContentLoaded", () => {
  init().catch((err) => toast(err?.message || "Failed to load Staff Desk.", "error"));
});

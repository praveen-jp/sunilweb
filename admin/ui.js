import { escapeHtml, todayIST } from "./i18n.js";

export function refreshIcons(root = document) {
  if (window.lucide?.createIcons) {
    window.lucide.createIcons({ root });
  }
}

export function toast(message, type = "info") {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

export function openModal({ eyebrow = "", title = "", html = "", onMount = null }) {
  const backdrop = document.getElementById("modal-backdrop");
  document.getElementById("modal-eyebrow").textContent = eyebrow;
  document.getElementById("modal-title").textContent = title;
  const body = document.getElementById("modal-body");
  body.innerHTML = html;
  backdrop.hidden = false;
  refreshIcons(backdrop);
  if (onMount) onMount(body, closeModal);
}

export function closeModal() {
  const backdrop = document.getElementById("modal-backdrop");
  backdrop.hidden = true;
  document.getElementById("modal-body").innerHTML = "";
}

export function openDrawer({ eyebrow = "", title = "", html = "", onMount = null }) {
  const backdrop = document.getElementById("drawer-backdrop");
  document.getElementById("drawer-eyebrow").textContent = eyebrow;
  document.getElementById("drawer-title").textContent = title;
  const body = document.getElementById("drawer-body");
  body.innerHTML = html;
  backdrop.hidden = false;
  refreshIcons(backdrop);
  if (onMount) onMount(body, closeDrawer);
}

export function closeDrawer() {
  const backdrop = document.getElementById("drawer-backdrop");
  backdrop.hidden = true;
  document.getElementById("drawer-body").innerHTML = "";
}

export function confirmAction({
  title = "Confirm Action",
  message = "Are you sure?",
  confirmLabel = "Confirm",
  danger = false,
  requireReason = false,
  reasonLabel = "Reason / Note",
  requireText = ""
}) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById("confirm-backdrop");
    const titleEl = document.getElementById("confirm-title");
    const msgEl = document.getElementById("confirm-message");
    const extraEl = document.getElementById("confirm-extra");
    const okBtn = document.getElementById("confirm-ok");
    const cancelBtn = document.getElementById("confirm-cancel");

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = confirmLabel;
    okBtn.className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
    const parts = [];
    if (requireReason) {
      parts.push(`<div class="field"><label for="confirm-reason-input">${escapeHtml(reasonLabel)}</label><input id="confirm-reason-input" type="text" placeholder="Enter reason for audit record" required></div>`);
    }
    if (requireText) {
      parts.push(`<div class="field" style="margin-top:8px"><label for="confirm-text-input">Type <strong>${escapeHtml(requireText)}</strong> to confirm</label><input id="confirm-text-input" type="text" autocomplete="off" placeholder="${escapeHtml(requireText)}" required></div>`);
    }
    extraEl.innerHTML = parts.join("");

    backdrop.hidden = false;

    const cleanup = (result) => {
      backdrop.hidden = true;
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      extraEl.innerHTML = "";
      resolve(result);
    };

    const onOk = () => {
      let reason = "";
      if (requireReason) {
        const input = document.getElementById("confirm-reason-input");
        reason = input?.value.trim() || "";
        if (!reason) {
          input?.focus();
          return;
        }
      }
      if (requireText) {
        const txtInput = document.getElementById("confirm-text-input");
        if ((txtInput?.value.trim() || "") !== requireText) {
          txtInput?.focus();
          toast(`Type ${requireText} exactly to confirm.`, "error");
          return;
        }
      }
      cleanup({ confirmed: true, reason });
    };

    const onCancel = () => cleanup({ confirmed: false, reason: "" });

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
  });
}

export function initPasswordToggles(root = document) {
  root.querySelectorAll("[data-toggle-password]").forEach((btn) => {
    if (btn.dataset.pwBound === "1") return;
    btn.dataset.pwBound = "1";
    btn.addEventListener("click", () => {
      const target = document.getElementById(btn.dataset.togglePassword);
      if (!target) return;
      const showing = target.type === "text";
      target.type = showing ? "password" : "text";
      btn.setAttribute("aria-pressed", String(!showing));
      const label = showing ? "Show password" : "Hide password";
      btn.setAttribute("aria-label", label);
      btn.setAttribute("title", label);
      btn.innerHTML = `<i data-lucide="${showing ? "eye" : "eye-off"}"></i>`;
      refreshIcons(btn);
      target.focus({ preventScroll: true });
    });
  });
}

export function initOverlayControls() {
  document.getElementById("modal-close")?.addEventListener("click", closeModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });
  document.getElementById("drawer-close")?.addEventListener("click", closeDrawer);
  document.getElementById("drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "drawer-backdrop") closeDrawer();
  });
  initPasswordToggles(document);
}

export function resetPasswordFields(root = document) {
  root.querySelectorAll('input[type="password"], [data-toggle-password]').forEach((el) => {
    if (el.tagName === "INPUT") {
      el.value = "";
      el.type = "password";
    } else if (el.dataset.togglePassword) {
      const target = document.getElementById(el.dataset.togglePassword);
      if (target) {
        target.value = "";
        target.type = "password";
      }
      el.setAttribute("aria-pressed", "false");
      el.setAttribute("aria-label", "Show password");
      el.setAttribute("title", "Show password");
      el.innerHTML = `<i data-lucide="eye"></i>`;
      refreshIcons(el);
    }
  });
}

export function clearSensitiveDom() {
  try {
    closeModal();
  } catch {
    // Modal may not exist on all entry pages
  }
  try {
    closeDrawer();
  } catch {
    // Drawer may not exist on staff entry page
  }
  const confirmBackdrop = document.getElementById("confirm-backdrop");
  if (confirmBackdrop) confirmBackdrop.hidden = true;
  const confirmExtra = document.getElementById("confirm-extra");
  if (confirmExtra) confirmExtra.innerHTML = "";

  [
    "view-root",
    "staff-root",
    "toast-root"
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = "";
  });

  ["nav-count-work", "nav-count-lowstock", "nav-count-enquiries", "nav-count-reminders"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = "";
      el.hidden = true;
    }
  });

  const nameEl = document.getElementById("admin-user-name");
  if (nameEl) nameEl.textContent = "";
  const roleEl = document.getElementById("admin-user-role");
  if (roleEl) roleEl.textContent = "";

  resetPasswordFields(document);
}

export function exportCsv(filename, headers, rows) {
  const escapeCell = (val) => {
    const str = String(val ?? "");
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const csv = [
    headers.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(","))
  ].join("\r\n");
  // UTF-8 BOM ensures Excel renders ₹ INR symbol cleanly
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filename}-${todayIST()}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function printCurrentReport() {
  const stamp = document.getElementById("print-timestamp");
  if (stamp) {
    stamp.textContent = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(new Date()) + " IST";
  }
  window.print();
}

export function openExternalSafe(url) {
  if (!url) return;
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function renderEmptyState({ icon = "inbox", title, description, actionHtml = "" }) {
  return `
    <div class="empty-state">
      <i data-lucide="${escapeHtml(icon)}"></i>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(description)}</p>
      ${actionHtml}
    </div>
  `;
}

export function renderMigrationNotice() {
  return `
    <div class="notice-bar">
      <div>
        <strong>Database Migration Pending:</strong> Run <code>supabase/migrations/002_business_management_system.sql</code> in your Supabase SQL Editor to activate all shop management, finance, inventory, and CMS tables.
      </div>
    </div>
  `;
}

// Supabase client initialization, admin allow-list verification, and safe storage helpers

const AUTH_STORAGE_KEY = "ssd-portal-session";

let cachedClient = null;
let currentAdminProfile = null;

function isSupabaseAuthKey(key) {
  const k = String(key || "");
  return (
    k === AUTH_STORAGE_KEY ||
    k === "ssd-last-activity" ||
    k === "ssd-login-at" ||
    k.startsWith("sb-") ||
    k.startsWith("supabase.auth.")
  );
}

function purgeStorage(storage, matchFn = isSupabaseAuthKey) {
  if (!storage) return;
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && matchFn(k)) keys.push(k);
    }
    keys.forEach((k) => storage.removeItem(k));
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }
}

export function purgeLegacyLocalAuthStorage() {
  purgeStorage(window.localStorage, isSupabaseAuthKey);
}

export function clearAllAuthStorage() {
  purgeStorage(window.localStorage, isSupabaseAuthKey);
  purgeStorage(window.sessionStorage, isSupabaseAuthKey);
}

export function getSupabaseClient() {
  if (cachedClient) return cachedClient;
  // Always remove any previously persisted localStorage auth tokens so browser close logs out
  purgeLegacyLocalAuthStorage();

  const config = window.SUNIL_SUPABASE_CONFIG;
  if (
    !config ||
    !config.url ||
    !config.anonKey ||
    config.url.includes("YOUR_PROJECT") ||
    config.anonKey.includes("YOUR_")
  ) {
    return null;
  }
  if (!window.supabase?.createClient) return null;
  cachedClient = window.supabase.createClient(config.url, config.anonKey, {
    auth: {
      storage: window.sessionStorage,
      storageKey: AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  });
  return cachedClient;
}

export function getCurrentAdminProfile() {
  return currentAdminProfile;
}

export function clearAdminSession() {
  currentAdminProfile = null;
}

export async function signOutAdmin() {
  clearAdminSession();
  const client = getSupabaseClient();
  try {
    if (client) {
      await client.auth.signOut();
    }
  } catch {
    // Continue purging local session storage even if network sign-out fails
  } finally {
    clearAllAuthStorage();
  }
}

export function isOwner() {
  return currentAdminProfile?.is_active === true && currentAdminProfile?.role === "owner";
}

export function isStaff() {
  return currentAdminProfile?.is_active === true && currentAdminProfile?.role === "staff";
}

async function getActiveSession(client) {
  const { data: sessionData, error: sessionErr } = await client.auth.getSession();
  if (sessionErr) {
    return { session: null, error: sessionErr.message };
  }
  return { session: sessionData?.session || null, error: null };
}

/**
 * STRICT OWNER / ADMIN CHECK — used exclusively by /admin.
 * Fail-closed: NEVER falls back to granting 'owner'.
 * Rejects staff accounts even if they hold a valid Supabase Auth login.
 */
export async function verifyOwnerAccess() {
  const client = getSupabaseClient();
  if (!client) {
    clearAdminSession();
    return { ok: false, reason: "missing_config" };
  }
  const { session, error: sessionErr } = await getActiveSession(client);
  if (sessionErr) {
    clearAdminSession();
    return { ok: false, reason: "auth_error", message: sessionErr };
  }
  if (!session) {
    clearAdminSession();
    return { ok: false, reason: "no_session" };
  }

  // Must exist in public.admin_users with explicit role='owner' and is_active=true
  const { data: adminRow, error: adminErr } = await client
    .from("admin_users")
    .select("user_id, display_name, role, is_active")
    .eq("user_id", session.user.id)
    .maybeSingle();

  if (adminErr) {
    clearAdminSession();
    return { ok: false, reason: "auth_error" };
  }

  if (!adminRow || adminRow.is_active !== true || adminRow.role !== "owner") {
    // Check if this is a staff account so we can give a clear message (still strictly DENIED)
    const { data: staffRow } = await client
      .from("staff_users")
      .select("user_id, is_active")
      .eq("user_id", session.user.id)
      .maybeSingle();
    const isStaffAccount = Boolean(staffRow) || (adminRow && adminRow.role === "staff");
    clearAdminSession();
    return {
      ok: false,
      reason: isStaffAccount ? "staff_blocked" : "not_owner",
      session
    };
  }

  // Defense-in-depth: block if the same UUID somehow appears in staff_users
  const { data: overlapRow, error: overlapErr } = await client
    .from("staff_users")
    .select("user_id")
    .eq("user_id", session.user.id)
    .maybeSingle();

  if (!overlapErr && overlapRow) {
    clearAdminSession();
    return { ok: false, reason: "role_conflict", session };
  }

  currentAdminProfile = {
    user_id: adminRow.user_id,
    email: session.user.email,
    display_name: adminRow.display_name || session.user.email?.split("@")[0] || "Admin",
    role: "owner",
    is_active: true,
    source: "admin_users"
  };
  return { ok: true, session, admin: currentAdminProfile };
}

/**
 * STAFF DESK CHECK — used exclusively by /staff.
 * Checks public.staff_users first. Also permits active owners to preview /staff.
 * Fail-closed: never escalates a staff user to owner.
 */
export async function verifyStaffAccess() {
  const client = getSupabaseClient();
  if (!client) {
    clearAdminSession();
    return { ok: false, reason: "missing_config" };
  }
  const { session, error: sessionErr } = await getActiveSession(client);
  if (sessionErr) {
    clearAdminSession();
    return { ok: false, reason: "auth_error", message: sessionErr };
  }
  if (!session) {
    clearAdminSession();
    return { ok: false, reason: "no_session" };
  }

  // 1. Check dedicated staff_users table
  const { data: staffRow, error: staffErr } = await client
    .from("staff_users")
    .select("user_id, display_name, is_active")
    .eq("user_id", session.user.id)
    .maybeSingle();

  if (!staffErr && staffRow) {
    if (staffRow.is_active !== true) {
      clearAdminSession();
      return { ok: false, reason: "disabled", session };
    }
    currentAdminProfile = {
      user_id: staffRow.user_id,
      email: session.user.email,
      display_name: staffRow.display_name || session.user.email?.split("@")[0] || "Staff",
      role: "staff",
      is_active: true,
      source: "staff_users"
    };
    return { ok: true, session, admin: currentAdminProfile };
  }

  // 2. Allow active owner preview (or legacy pre-006 staff row strictly capped at role='staff' if not explicitly owner)
  const { data: adminRow, error: adminErr } = await client
    .from("admin_users")
    .select("user_id, display_name, role, is_active")
    .eq("user_id", session.user.id)
    .maybeSingle();

  if (adminErr || !adminRow) {
    clearAdminSession();
    return { ok: false, reason: "not_staff_allowlisted", session };
  }
  if (adminRow.is_active !== true) {
    clearAdminSession();
    return { ok: false, reason: "disabled", session };
  }

  // If migration 006 is not run yet and a legacy role='staff' row sits in admin_users, keep them strictly 'staff'
  const verifiedRole = adminRow.role === "owner" ? "owner" : "staff";
  currentAdminProfile = {
    user_id: adminRow.user_id,
    email: session.user.email,
    display_name: adminRow.display_name || session.user.email?.split("@")[0] || (verifiedRole === "owner" ? "Owner" : "Staff"),
    role: verifiedRole,
    is_active: true,
    source: "admin_users"
  };
  return { ok: true, session, admin: currentAdminProfile };
}

// Keep alias strictly owner-only so no caller can accidentally accept staff as admin
export async function verifyAdminAccess() {
  return verifyOwnerAccess();
}

export async function logAudit(entityType, entityId, action, details = {}) {
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await client.from("audit_logs").insert({
      entity_type: entityType,
      entity_id: String(entityId),
      action,
      details
    });
  } catch {
    // Non-blocking when migration 002 is not yet applied
  }
}

export async function uploadPublicProductImage(file) {
  const client = getSupabaseClient();
  if (!client || !file || !file.name) return null;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Use a JPG, PNG, or WebP photograph.");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("Image must be 5 MB or smaller.");
  }
  const ext = file.name.split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  const path = `${crypto.randomUUID()}.${ext}`;
  const { error } = await client.storage.from("product-images").upload(path, file, {
    cacheControl: "3600",
    upsert: false,
    contentType: file.type
  });
  if (error) throw error;
  return client.storage.from("product-images").getPublicUrl(path).data.publicUrl;
}

export async function uploadShopFile(file, folder = "work") {
  const client = getSupabaseClient();
  if (!client || !file || !file.name) return null;
  const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
  if (!allowed.includes(file.type)) {
    throw new Error("Use JPG, PNG, WebP, or PDF files only.");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("File must be 10 MB or smaller.");
  }
  const ext = file.name.split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const path = `${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await client.storage.from("shop-files").upload(path, file, {
    cacheControl: "3600",
    upsert: false,
    contentType: file.type
  });
  if (error) throw error;
  return { path, fileName: file.name, fileType: file.type };
}

export async function getShopFileSignedUrl(storagePath) {
  const client = getSupabaseClient();
  const clean = String(storagePath || "").trim();
  if (!client || !clean || clean.startsWith("/") || clean.includes("..")) return null;
  const { data, error } = await client.storage.from("shop-files").createSignedUrl(clean, 120);
  if (error) throw error;
  return data?.signedUrl || null;
}

export async function deleteShopFiles(storagePaths = []) {
  const client = getSupabaseClient();
  const clean = (storagePaths || []).filter(Boolean);
  if (!client || !clean.length) return;
  try {
    await client.storage.from("shop-files").remove(clean);
  } catch {
    // Non-blocking storage cleanup
  }
}

export function isSchemaMissingError(error) {
  const msg = String(error?.message || "");
  return (
    error?.code === "42P01" ||
    error?.code === "PGRST205" ||
    msg.includes("Could not find the table") ||
    msg.includes("does not exist")
  );
}

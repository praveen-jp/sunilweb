// Supabase client initialization, admin allow-list verification, and safe storage helpers

let cachedClient = null;
let currentAdminProfile = null;

export function getSupabaseClient() {
  if (cachedClient) return cachedClient;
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
  cachedClient = window.supabase.createClient(config.url, config.anonKey);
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
  if (client) {
    await client.auth.signOut();
  }
}

export function isOwner() {
  return currentAdminProfile?.is_active === true && currentAdminProfile?.role === "owner";
}

export async function verifyAdminAccess() {
  const client = getSupabaseClient();
  if (!client) {
    clearAdminSession();
    return { ok: false, reason: "missing_config" };
  }
  const { data: sessionData, error: sessionErr } = await client.auth.getSession();
  if (sessionErr) {
    clearAdminSession();
    return { ok: false, reason: "auth_error", message: sessionErr.message };
  }
  const session = sessionData?.session;
  if (!session) {
    clearAdminSession();
    return { ok: false, reason: "no_session" };
  }

  const { data: adminRow, error: adminErr } = await client
    .from("admin_users")
    .select("user_id, display_name, role, is_active")
    .eq("user_id", session.user.id)
    .maybeSingle();

  if (adminErr) {
    // Fallback if migration 002 columns are not yet applied in Supabase
    const { data: legacyRow, error: legacyErr } = await client
      .from("admin_users")
      .select("user_id")
      .eq("user_id", session.user.id)
      .maybeSingle();
    if (legacyErr || !legacyRow) {
      clearAdminSession();
      return { ok: false, reason: "not_allowlisted", session };
    }
    currentAdminProfile = {
      user_id: legacyRow.user_id,
      email: session.user.email,
      display_name: session.user.email?.split("@")[0] || "Admin",
      role: "owner",
      is_active: true,
      migrationPending: true
    };
    return { ok: true, session, admin: currentAdminProfile };
  }

  if (!adminRow || !adminRow.is_active) {
    clearAdminSession();
    return { ok: false, reason: "not_allowlisted", session };
  }

  currentAdminProfile = {
    user_id: adminRow.user_id,
    email: session.user.email,
    display_name: adminRow.display_name || session.user.email?.split("@")[0] || "Admin",
    role: adminRow.role || "staff",
    is_active: adminRow.is_active,
    migrationPending: false
  };
  return { ok: true, session, admin: currentAdminProfile };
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

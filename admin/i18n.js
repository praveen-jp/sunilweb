// Internationalisation dictionary (English initial, structured for Telugu support later)
// + Indian locale formatting helpers (INR ₹, Asia/Kolkata, DD-MM-YYYY)

export const LOCALE_STORAGE_KEY = "sunil_admin_locale";

export const MESSAGES = {
  en: {
    brandName: "Sunil Stickering & Digitals",
    currencySymbol: "₹",
    workspaces: {
      overview: "Overview",
      shop: "Shop Management",
      web: "Web Management",
      system: "System"
    },
    routes: {
      dashboard: "Dashboard",
      reminders: "Reminders",
      work: "Shop Work Register",
      workflow: "Daily Workflow",
      customers: "Customers",
      finance: "Finance & Cashbook",
      materials: "Materials & Inventory",
      suppliers: "Suppliers & Purchases",
      closing: "Daily Closing",
      enquiries: "Enquiries",
      catalogue: "Product Catalogue",
      categories: "Categories",
      gallery: "Gallery & Services",
      "reviews-seo": "Google Reviews & SEO",
      settings: "Website Settings",
      staff: "Staff & Access",
      audit: "Audit Log"
    },
    workStatuses: {
      received: "Received",
      pending: "Pending",
      started: "Started",
      in_progress: "In Progress",
      waiting_materials: "Waiting for Materials",
      waiting_customer: "Waiting for Customer",
      completed: "Completed",
      ready_for_delivery: "Ready for Delivery",
      delivered: "Delivered",
      on_hold: "On Hold",
      cancelled: "Cancelled"
    },
    paymentMethods: {
      cash: "Cash",
      upi: "UPI",
      bank_transfer: "Bank Transfer",
      other: "Other"
    },
    paymentTypes: {
      advance: "Advance",
      final_payment: "Final Payment",
      walk_in_sale: "Walk-in Sale",
      other_income: "Other Income",
      refund: "Refund",
      reversal: "Reversal"
    },
    expenseCategories: {
      material: "Material Purchase",
      electricity: "Electricity",
      rent: "Shop Rent",
      labour: "Labour / Staff",
      transport: "Transport",
      maintenance: "Machine Maintenance",
      supplier_payment: "Supplier Payment",
      miscellaneous: "Miscellaneous",
      reversal: "Reversal"
    }
  },
  te: {
    // Prepared scaffold for Telugu localisation without refactoring components
    brandName: "సునీల్ స్టిక్కరింగ్ & డిజిటల్స్",
    currencySymbol: "₹",
    workspaces: {
      overview: "అవలోకనం",
      shop: "షాప్ నిర్వహణ",
      web: "వెబ్‌సైట్ నిర్వహణ",
      system: "సిస్టమ్"
    }
  }
};

export const WORK_CATEGORIES = [
  "ID cards",
  "Number plates",
  "Stickering",
  "Vinyl printing",
  "Acrylic cutting",
  "CO2 laser cutting",
  "LED boards",
  "Sign boards",
  "Steel letters",
  "Gift articles",
  "Other printing and fabrication"
];

export const MATERIAL_CATEGORIES = [
  "Vinyl rolls",
  "Sticker sheets",
  "Acrylic sheets",
  "LED modules",
  "Electrical components",
  "Steel",
  "PVC ID card material",
  "Paper",
  "Ink",
  "Packaging materials",
  "Other"
];

export const WORK_STATUS_ORDER = [
  "received",
  "pending",
  "started",
  "in_progress",
  "waiting_materials",
  "waiting_customer",
  "completed",
  "ready_for_delivery",
  "delivered",
  "on_hold",
  "cancelled"
];

export function getLocale() {
  return localStorage.getItem(LOCALE_STORAGE_KEY) || "en";
}

export function t(path, fallback = "") {
  const lang = MESSAGES[getLocale()] || MESSAGES.en;
  const parts = path.split(".");
  let node = lang;
  for (const part of parts) {
    if (node && typeof node === "object" && part in node) {
      node = node[part];
    } else {
      node = undefined;
      break;
    }
  }
  if (typeof node === "string") return node;
  let enNode = MESSAGES.en;
  for (const part of parts) {
    if (enNode && typeof enNode === "object" && part in enNode) {
      enNode = enNode[part];
    } else {
      enNode = undefined;
      break;
    }
  }
  return typeof enNode === "string" ? enNode : fallback || path;
}

const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2
});

export function formatINR(value) {
  const num = Number(value || 0);
  return inrFormatter.format(Number.isFinite(num) ? num : 0);
}

export function todayIST() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function monthStartIST(dateStr = todayIST()) {
  return `${dateStr.slice(0, 7)}-01`;
}

export function formatDateIN(value) {
  if (!value) return "—";
  const str = String(value);
  const isoDate = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoDate) {
    return `${isoDate[3]}-${isoDate[2]}-${isoDate[1]}`;
  }
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return str;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).formatToParts(dt);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.day}-${map.month}-${map.year}`;
}

export function formatDateTimeIN(value) {
  if (!value) return "—";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return String(value);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(dt);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.day}-${map.month}-${map.year} ${map.hour}:${map.minute}`;
}

export function escapeHtml(value = "") {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

export function slugify(value = "") {
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function statusTone(status) {
  switch (status) {
    case "delivered":
    case "completed":
    case "received":
    case "converted":
      return "success";
    case "started":
    case "in_progress":
    case "ready_for_delivery":
    case "reviewed":
    case "accepted":
      return "info";
    case "waiting_materials":
    case "waiting_customer":
    case "on_hold":
    case "pending":
    case "ordered":
      return "warn";
    case "cancelled":
    case "closed":
      return "danger";
    default:
      return "neutral";
  }
}

export function safeUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(String(url), window.location.origin);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

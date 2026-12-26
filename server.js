"use strict";

const path = require("path");
const express = require("express");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const rootDir = __dirname;

app.disable("x-powered-by");

// Baseline security & privacy headers (framing stays open in dev for embedded preview)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");

  const reqPath = req.path.toLowerCase();
  if (
    reqPath === "/admin" ||
    reqPath === "/admin.html" ||
    reqPath.startsWith("/admin/") ||
    reqPath === "/staff" ||
    reqPath === "/staff.html"
  ) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  next();
});

// Block private, backend, config, and migration files
app.use((req, res, next) => {
  const reqPath = req.path.toLowerCase();
  if (
    reqPath === "/server.js" ||
    reqPath === "/package.json" ||
    reqPath === "/package-lock.json" ||
    reqPath === "/bun.lock" ||
    reqPath === "/vercel.json" ||
    reqPath === "/metadata.json" ||
    reqPath === "/setup.md" ||
    reqPath === "/readme.md" ||
    reqPath.startsWith("/scripts/") ||
    reqPath.startsWith("/public/") ||
    reqPath.startsWith("/supabase/") ||
    reqPath.startsWith("/.")
  ) {
    return res.status(404).send("Not found");
  }
  next();
});

// Hide .html extensions on public & app routes (keep Google verification HTML intact)
const CLEAN_REDIRECTS = new Map([
  ["/index.html", "/"],
  ["/admin.html", "/admin"],
  ["/staff.html", "/staff"],
  ["/privacy.html", "/privacy"],
  ["/terms.html", "/terms"]
]);

app.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD") {
    const target = CLEAN_REDIRECTS.get(req.path.toLowerCase());
    if (target) {
      const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      return res.redirect(301, target + qs);
    }
  }
  next();
});

const CLEAN_PAGES = {
  "/admin": "admin.html",
  "/staff": "staff.html",
  "/privacy": "privacy.html",
  "/terms": "terms.html"
};

for (const [routePath, fileName] of Object.entries(CLEAN_PAGES)) {
  app.get(routePath, (_req, res) => {
    res.sendFile(path.join(rootDir, fileName));
  });
}

app.use(express.static(rootDir, { extensions: [], index: "index.html" }));

app.get("/", (_req, res) => {
  res.sendFile(path.join(rootDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});

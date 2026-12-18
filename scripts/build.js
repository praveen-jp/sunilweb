"use strict";

const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "public");

const PUBLIC_FILES = new Set([
  "index.html",
  "admin.html",
  "worker.html",
  "admin.css",
  "styles.css",
  "script.js",
  "supabase-config.js",
  "privacy.html",
  "terms.html",
  "googlea8ea8d8cb7821a2e.html",
  "robots.txt",
  "sitemap.xml",
  "favicon.png",
  "favicon.svg"
]);

const PUBLIC_MEDIA_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".svg", ".ico"]);
const PUBLIC_DIRS = ["admin"];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

let copiedCount = 0;

for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const name = entry.name;
  const ext = path.extname(name).toLowerCase();
  if (PUBLIC_FILES.has(name) || PUBLIC_MEDIA_EXTS.has(ext)) {
    fs.copyFileSync(path.join(rootDir, name), path.join(outDir, name));
    copiedCount += 1;
  }
}

for (const dirName of PUBLIC_DIRS) {
  const srcDir = path.join(rootDir, dirName);
  if (!fs.existsSync(srcDir)) continue;
  const destDir = path.join(outDir, dirName);
  fs.cpSync(srcDir, destDir, { recursive: true });
  copiedCount += fs.readdirSync(destDir, { recursive: true }).length;
}

console.log(`Built public/ output directory (${copiedCount} files ready for deployment).`);

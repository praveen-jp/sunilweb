"use strict";

const path = require("path");
const express = require("express");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const rootDir = __dirname;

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
    reqPath.startsWith("/scripts/") ||
    reqPath.startsWith("/public/") ||
    reqPath.startsWith("/supabase/") ||
    reqPath.startsWith("/.")
  ) {
    return res.status(404).send("Not found");
  }
  next();
});

app.use(express.static(rootDir, { extensions: ["html"] }));

app.get("/", (_req, res) => {
  res.sendFile(path.join(rootDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});

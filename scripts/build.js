#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const src = path.join(root, "src", "claudex.js");
const distDir = path.join(root, "dist");
const dest = path.join(distDir, "claudex");

fs.mkdirSync(distDir, { recursive: true });
fs.copyFileSync(src, dest);
fs.chmodSync(dest, 0o755);

console.log(`built ${path.relative(root, dest)}`);

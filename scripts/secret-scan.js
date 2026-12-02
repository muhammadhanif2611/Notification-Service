#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  'wa-sessions',
  'artifacts',
  'coverage',
  '.tools',
]);

const IGNORED_FILE_PATTERNS = [
  /^\.env(?:\..*)?$/i,
  /\.example$/i,
  /\.png$|\.jpg$|\.jpeg$|\.ico$|\.svg$|\.woff2?$/i,
  /^tests[\\/]/i,
  /^scripts[\\/]secret-scan\.js$/i,
];

const SECRET_PATTERNS = [
  { name: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'Production API Key', regex: /\bngw_prod_(?!x{4,})[A-Za-z0-9_]{24,}\b/g },
  { name: 'Hardcoded JWT', regex: /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Live Webhook Secret', regex: /\bwhsec_(?!x{4,})[A-Za-z0-9+/=]{24,}\b/g },
];

async function walkFiles(dir, relBase = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const relPath = relBase ? path.join(relBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      results.push(...await walkFiles(path.join(dir, entry.name), relPath));
    } else if (entry.isFile()) {
      if (IGNORED_FILE_PATTERNS.some((p) => p.test(relPath) || p.test(entry.name))) continue;
      results.push({ fullPath: path.join(dir, entry.name), relPath });
    }
  }
  return results;
}

async function main() {
  const files = await walkFiles(ROOT_DIR);
  const findings = [];

  for (const { fullPath, relPath } of files) {
    let content;
    try {
      content = await fs.readFile(fullPath, 'utf8');
    } catch {
      continue;
    }

    for (const rule of SECRET_PATTERNS) {
      rule.regex.lastIndex = 0;
      const match = rule.regex.exec(content);
      if (match) {
        findings.push({ file: relPath, rule: rule.name, sample: `${match[0].slice(0, 18)}...` });
      }
    }
  }

  if (findings.length > 0) {
    console.error(`[secret-scan] Found ${findings.length} potential secret leak(s):`);
    for (const f of findings) {
      console.error(`  - ${f.file}: [${f.rule}] (${f.sample})`);
    }
    process.exit(1);
  }

  console.log(`[secret-scan] Scanned ${files.length} files — 0 leaked secrets detected.`);
}

main().catch((err) => {
  console.error('[secret-scan] Failed:', err.message);
  process.exit(1);
});

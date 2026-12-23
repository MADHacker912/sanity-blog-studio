#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_CODES, emitJson, handleCliError, parseCliArgs } from './lib/cli-utils.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `Usage: node scripts/validate-skill.mjs [OPTIONS]

Validates SKILL.md against Agent Skills (agentskills.io) rules, checks relative file links,
runs Node syntax checks on all .mjs files, and scans tracked files for secret leaks.

Options:
  --strict    Treat warnings as errors
  -h, --help  Show this help message
`;

/**
 * Parses YAML frontmatter block from SKILL.md without external YAML dependencies.
 */
export function parseSkillFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { error: 'SKILL.md must begin with YAML frontmatter delimiter "---".' };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return { error: 'SKILL.md frontmatter is missing closing "---" delimiter.' };
  }
  const rawYaml = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5);
  const fields = {};
  const lines = rawYaml.split('\n');

  let currentMapKey = null;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (currentMapKey && /^\s{2,}[a-zA-Z0-9_-]+\s*:/.test(line)) {
      const m = line.trim().match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (m) {
        fields[currentMapKey][m[1]] = stripYamlQuotes(m[2]);
      }
      continue;
    }
    currentMapKey = null;
    const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2].trim();
    if (!val) {
      fields[key] = {};
      currentMapKey = key;
    } else {
      fields[key] = stripYamlQuotes(val);
    }
  }
  return { rawYaml, fields, body, totalLines: normalized.split('\n').length };
}

function stripYamlQuotes(v) {
  const trimmed = v.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function validateSkillRepository(rootDir = ROOT_DIR) {
  const errors = [];
  const warnings = [];

  const skillPath = path.join(rootDir, 'SKILL.md');
  if (!fs.existsSync(skillPath)) {
    errors.push('Missing required SKILL.md at repository root.');
    return { valid: false, errors, warnings };
  }

  const skillContent = fs.readFileSync(skillPath, 'utf8');
  const parsed = parseSkillFrontmatter(skillContent);
  if (parsed.error) {
    errors.push(parsed.error);
  } else {
    const { fields, rawYaml, body, totalLines } = parsed;
    if (/[<>]/.test(rawYaml)) {
      errors.push('SKILL.md frontmatter must not contain XML angle brackets (< or >).');
    }
    if (!fields.name || typeof fields.name !== 'string') {
      errors.push('SKILL.md frontmatter requires "name".');
    } else {
      if (fields.name.length > 64) errors.push('SKILL.md "name" exceeds 64 characters.');
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fields.name)) {
        errors.push(`SKILL.md "name" "${fields.name}" must be lowercase alphanumeric hyphen-separated without leading/trailing/double hyphens.`);
      }
      const dirName = path.basename(rootDir);
      if (dirName !== fields.name && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(dirName)) {
        warnings.push(`Parent directory name "${dirName}" differs from skill name "${fields.name}".`);
      }
    }

    if (!fields.description || typeof fields.description !== 'string' || !fields.description.trim()) {
      errors.push('SKILL.md frontmatter requires non-empty "description".');
    } else if (fields.description.length > 1024) {
      errors.push(`SKILL.md "description" (${fields.description.length} chars) exceeds 1024 characters.`);
    }

    if (fields.compatibility && fields.compatibility.length > 500) {
      errors.push(`SKILL.md "compatibility" (${fields.compatibility.length} chars) exceeds 500 characters.`);
    }

    if (totalLines > 500) {
      warnings.push(`SKILL.md has ${totalLines} lines; recommended maximum is <= 500 lines.`);
    }

    // Verify all markdown relative links inside SKILL.md resolve cleanly
    const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
    let m;
    while ((m = linkRegex.exec(body)) !== null) {
      const target = m[1].split('#')[0].trim();
      if (!target || target.startsWith('http://') || target.startsWith('https://')) continue;
      const resolved = path.resolve(rootDir, target);
      if (!fs.existsSync(resolved)) {
        errors.push(`Broken relative link in SKILL.md: "${target}"`);
      }
    }
  }

  // Syntax check all .mjs files with `node --check`
  const mjsFiles = collectFiles(rootDir, (f) => f.endsWith('.mjs'));
  for (const file of mjsFiles) {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (err) {
      errors.push(`Syntax check failed for ${path.relative(rootDir, file)}: ${err.stderr?.toString() || err.message}`);
    }
  }

  // Secret scan across source/docs/templates (excluding .env.example placeholder names and tests)
  const textFiles = collectFiles(rootDir, (f) => /\.(mjs|ts|js|md|json|yml|yaml|example)$/.test(f));
  const secretPatterns = [
    { name: 'Sanity token literal', regex: /\bsk(?=[A-Za-z0-9]{32,}\b)(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{32,}\b/ },
    { name: 'OpenAI key literal', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
    { name: 'GitHub PAT literal', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
    { name: 'Google API key literal', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  ];
  for (const file of textFiles) {
    const rel = path.relative(rootDir, file);
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of secretPatterns) {
      if (pat.regex.test(content)) {
        errors.push(`Potential ${pat.name} found in ${rel}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    checkedFiles: {
      mjsSyntaxChecked: mjsFiles.length,
      secretScanned: textFiles.length,
    },
  };
}

function collectFiles(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', '.freebuff', 'node_modules', 'tmp', 'generated-assets'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), { booleanFlags: ['help', 'strict'] });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  const res = validateSkillRepository(ROOT_DIR);
  const ok = res.valid && (!flags.strict || res.warnings.length === 0);
  emitJson({ ok, ...res });
  if (!ok) {
    process.exitCode = EXIT_CODES.INVALID_INPUT;
  }
}

const isEntry = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isEntry) {
  try {
    main();
  } catch (err) {
    process.exitCode = handleCliError(err);
  }
}

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { redactSecrets } from '../scripts/lib/cli-utils.mjs';
import { loadSanityConfig, normalizeApiVersion, parseDotEnv } from '../scripts/lib/config.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseDotEnv parses quoted, unquoted, export, and commented lines cleanly', () => {
  const parsed = parseDotEnv(`
    # comment
    SANITY_PROJECT_ID=ab12cd34
    export SANITY_DATASET="staging"
    SANITY_API_VERSION='2025-02-19'
    BLOG_BASE_URL=https://example.com/blog # inline comment
  `);
  assert.equal(parsed.SANITY_PROJECT_ID, 'ab12cd34');
  assert.equal(parsed.SANITY_DATASET, 'staging');
  assert.equal(parsed.SANITY_API_VERSION, '2025-02-19');
  assert.equal(parsed.BLOG_BASE_URL, 'https://example.com/blog');
});

test('normalizeApiVersion handles date and v-prefixed formats and feature flags', () => {
  const v1 = normalizeApiVersion('2025-02-19');
  assert.equal(v1.valid, true);
  assert.equal(v1.normalized, 'v2025-02-19');
  assert.equal(v1.supportsActions, true);
  assert.equal(v1.supportsReleases, true);

  const vOld = normalizeApiVersion('v2021-10-21');
  assert.equal(vOld.valid, true);
  assert.equal(vOld.supportsActions, false);
  assert.equal(vOld.supportsReleases, false);

  const vBad = normalizeApiVersion('latest');
  assert.equal(vBad.valid, false);
});

test('loadSanityConfig rejects missing credentials and invalid project IDs', () => {
  const missing = loadSanityConfig({ env: {}, cwd: os.tmpdir() });
  assert.equal(missing.valid, false);
  assert.ok(missing.errors.some((e) => e.field === 'SANITY_PROJECT_ID'));
  assert.ok(missing.errors.some((e) => e.field === 'SANITY_TOKEN'));

  const invalidProj = loadSanityConfig({
    env: {
      SANITY_PROJECT_ID: 'BAD_ID!',
      SANITY_DATASET: '-invalid',
      SANITY_API_VERSION: 'bad',
      SANITY_TOKEN: `${'sk'}TestTokenValue1234567890`,
    },
    cwd: os.tmpdir(),
  });
  assert.equal(invalidProj.valid, false);
  assert.ok(invalidProj.errors.some((e) => e.field === 'SANITY_PROJECT_ID'));
  assert.ok(invalidProj.errors.some((e) => e.field === 'SANITY_DATASET'));
  assert.ok(invalidProj.errors.some((e) => e.field === 'SANITY_API_VERSION'));
});

test('loadSanityConfig accepts valid config and redacts token in safeSummary', () => {
  const secretToken = `${'sk'}FakeTestSecretTokenValue1234567890abcdef`;
  const res = loadSanityConfig({
    env: {
      SANITY_PROJECT_ID: 'abcd1234',
      SANITY_DATASET: 'production',
      SANITY_API_VERSION: '2026-03-01',
      SANITY_TOKEN: secretToken,
    },
    cwd: os.tmpdir(),
  });
  assert.equal(res.valid, true);
  assert.equal(res.config.apiVersion, 'v2026-03-01');
  assert.equal(res.safeSummary.tokenConfigured, true);
  assert.equal(JSON.stringify(res.safeSummary).includes(secretToken), false);
});

test('redactSecrets masks Sanity tokens and Bearer headers', () => {
  const fake = `${'sk'}MySecretSanityToken999999999999`;
  const output = redactSecrets(`Error with Bearer ${fake} and token ${fake}`, [fake]);
  assert.equal(output.includes(fake), false);
  assert.ok(output.includes('[REDACTED]'));
});

test('validate-config.mjs CLI exits 3 on missing creds and 0 on valid env without leaking token', () => {
  const bad = spawnSync(process.execPath, [path.join(ROOT_DIR, 'scripts/validate-config.mjs')], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
    cwd: os.tmpdir(),
  });
  assert.equal(bad.status, 3);
  const badJson = JSON.parse(bad.stdout);
  assert.equal(badJson.ok, false);

  const secret = `${'sk'}ValidMockTokenForCliTest123456789`;
  const good = execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts/validate-config.mjs')], {
    env: {
      PATH: process.env.PATH,
      SANITY_PROJECT_ID: 'demo1234',
      SANITY_DATASET: 'staging',
      SANITY_API_VERSION: 'v2025-02-19',
      SANITY_TOKEN: secret,
    },
    encoding: 'utf8',
    cwd: os.tmpdir(),
  });
  const goodJson = JSON.parse(good);
  assert.equal(goodJson.ok, true);
  assert.equal(good.includes(secret), false);
});

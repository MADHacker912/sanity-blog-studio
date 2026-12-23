#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { emitJson, handleCliError, logDiagnostic, parseCliArgs } from './lib/cli-utils.mjs';
import { loadSanityConfig, requireValidSanityConfig } from './lib/config.mjs';
import { SanityClient } from './lib/sanity-client.mjs';
import {
  inferSchemaFromSamples,
  inspectLocalStudioDir,
  parseExtractedSchemaManifest,
} from './lib/schema-mapper.mjs';

const HELP = `Usage: node scripts/inspect-project.mjs [OPTIONS]

Inspects a Sanity project's schema and existing blog taxonomies from:
  1. Extracted schema JSON (--schema-file or schema.json / .sanity/schema.json)
  2. Local Sanity Studio directory (--studio-dir or SANITY_STUDIO_DIR)
  3. Deployed Content Lake schemas (_.schemas.*)
  4. Live dataset document sampling via GROQ

Options:
  --schema-file PATH   Path to extracted schema.json
  --studio-dir PATH    Path to local Sanity Studio folder
  --env-file PATH      Optional .env path
  --out PATH           Write SchemaProfile JSON to file in addition to stdout
  --no-remote          Skip remote Content Lake inspection (local schema only)
  -h, --help           Show this help message
`;

export async function runProjectInspection(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const skipRemote = Boolean(options.noRemote);

  let configRes = null;
  let client = null;
  if (!skipRemote) {
    configRes = requireValidSanityConfig({ envFile: options.envFile, cwd, requireToken: false });
    client = new SanityClient(configRes.config);
  } else {
    configRes = loadSanityConfig({ envFile: options.envFile, cwd, requireToken: false });
  }

  let profile = null;

  // 1. Extracted schema JSON file
  const schemaCandidates = [
    options.schemaFile,
    path.join(cwd, 'schema.json'),
    path.join(cwd, '.sanity', 'schema.json'),
    path.join(cwd, 'sanity.schema.json'),
  ].filter(Boolean);

  for (const candidate of schemaCandidates) {
    const resolved = path.resolve(cwd, candidate);
    if (fs.existsSync(resolved)) {
      const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      const parsed = parseExtractedSchemaManifest(raw);
      if (parsed.schemaPresent) {
        profile = parsed;
        profile.schemaFilePath = resolved;
        break;
      }
    }
  }

  // 2. Local Sanity Studio directory
  const studioDir = options.studioDir || configRes?.config?.studioDir || detectLocalStudioDir(cwd);
  if (!profile && studioDir) {
    const localProfile = inspectLocalStudioDir(path.resolve(cwd, studioDir));
    if (localProfile?.schemaPresent) {
      profile = localProfile;
      profile.studioDir = path.resolve(cwd, studioDir);
    }
  }

  // 3. Deployed _.schemas.* in Content Lake
  if (!profile && client) {
    try {
      const deployedRes = await client.query(
        '*[_id in path("_.schemas.**")]{ _id, _type, schema }',
        {},
        { perspective: 'raw' }
      );
      const deployedDocs = Array.isArray(deployedRes.result) ? deployedRes.result : [];
      for (const schemaDoc of deployedDocs) {
        const parsed = parseExtractedSchemaManifest(schemaDoc);
        if (parsed.schemaPresent) {
          profile = parsed;
          profile.detectedSource = 'deployed-schema';
          profile.deployedSchemaId = schemaDoc._id;
          break;
        }
      }
    } catch (err) {
      logDiagnostic('WARN', `Could not read _.schemas.* (${err.message}); falling back to dataset sampling.`, client.secrets);
    }
  }

  // 4. Live dataset GROQ sampling
  let datasetStats = null;
  if (client) {
    const typesRes = await client.query(
      'array::unique(*[!(_id in path("_.**"))]._type)',
      {},
      { perspective: 'raw' }
    );
    const distinctTypes = Array.isArray(typesRes.result) ? typesRes.result.filter(Boolean) : [];
    datasetStats = { distinctTypes };

    if (!profile && distinctTypes.length > 0) {
      const samples = {};
      for (const docType of distinctTypes.slice(0, 15)) {
        const sampleRes = await client.query(
          '*[_type == $docType] | order(_updatedAt desc)[0...5]',
          { docType },
          { perspective: 'raw' }
        );
        if (Array.isArray(sampleRes.result) && sampleRes.result.length > 0) {
          samples[docType] = sampleRes.result;
        }
      }
      profile = inferSchemaFromSamples(samples);
    }

    if (!profile) {
      profile = inferSchemaFromSamples({});
    }

    // Fetch existing taxonomies & recent post count for internal linking / deduplication
    const taxonomies = await fetchExistingTaxonomies(client, profile);
    profile.existingTaxonomies = taxonomies;
  } else if (!profile) {
    profile = inferSchemaFromSamples({});
  }

  return {
    ok: true,
    projectId: configRes?.config?.projectId || null,
    dataset: configRes?.config?.dataset || null,
    datasetStats,
    profile,
  };
}

function detectLocalStudioDir(cwd) {
  const candidates = ['.', 'studio', 'sanity', 'apps/studio', 'cms'];
  for (const dir of candidates) {
    const base = path.resolve(cwd, dir);
    for (const cfg of ['sanity.config.ts', 'sanity.config.js', 'sanity.config.mjs']) {
      if (fs.existsSync(path.join(base, cfg))) return base;
    }
  }
  return null;
}

async function fetchExistingTaxonomies(client, profile) {
  const authorType = profile.authorType || 'author';
  const categoryType = profile.categoryType || 'category';
  const tagType = profile.tagType || 'tag';
  const postType = profile.postType || 'post';

  const res = await client.query(
    `{
      "authors": *[_type == $authorType && !(_id in path("drafts.**"))][0...50]{ _id, name, title, "slug": slug.current },
      "categories": *[_type == $categoryType && !(_id in path("drafts.**"))][0...50]{ _id, title, name, "slug": slug.current },
      "tags": *[_type == $tagType && !(_id in path("drafts.**"))][0...50]{ _id, title, name, "slug": slug.current },
      "postCount": count(*[_type == $postType])
    }`,
    { authorType, categoryType, tagType, postType },
    { perspective: 'raw' }
  );

  return res.result || { authors: [], categories: [], tags: [], postCount: 0 };
}

async function main() {
  const { flags } = parseCliArgs(process.argv.slice(2), {
    booleanFlags: ['help', 'no-remote'],
  });
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  const inspection = await runProjectInspection({
    schemaFile: flags['schema-file'],
    studioDir: flags['studio-dir'],
    envFile: flags['env-file'],
    noRemote: flags['no-remote'],
  });

  if (flags.out) {
    const outPath = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(inspection.profile, null, 2)}\n`, 'utf8');
    logDiagnostic('INFO', `Saved SchemaProfile to ${outPath}`);
  }

  emitJson(inspection);
}

const isEntry = process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`;
if (isEntry) {
  main().catch((err) => {
    process.exitCode = handleCliError(err);
  });
}

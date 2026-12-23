import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SanityClient } from '../scripts/lib/sanity-client.mjs';
import {
  buildCanonicalSchemaProfile,
  inferSchemaFromSamples,
  inspectLocalStudioDir,
  mapCanonicalPostToSchema,
  parseExtractedSchemaManifest,
} from '../scripts/lib/schema-mapper.mjs';
import { insertImagesIntoBody } from '../scripts/update-post.mjs';
import { detectImageType } from '../scripts/upload-image.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMockResponse(status, jsonBody, headers = {}) {
  const bodyStr = jsonBody !== undefined ? JSON.stringify(jsonBody) : '';
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => {
        const lower = name.toLowerCase();
        if (lower === 'content-type') return 'application/json';
        return headers[lower] ?? null;
      },
    },
    text: async () => bodyStr,
  };
}

test('inspectLocalStudioDir parses bundled schemas/*.ts and custom schema layouts', () => {
  const profile = inspectLocalStudioDir(path.join(ROOT_DIR, 'schemas'));
  assert.equal(profile.schemaPresent, true);
  assert.equal(profile.postType, 'post');
  assert.equal(profile.authorType, 'author');
  assert.equal(profile.categoryType, 'category');
  assert.equal(profile.tagType, 'tag');
  assert.equal(profile.fieldMap.body.name, 'body');
  assert.equal(profile.portableTextCapabilities.supportsCode, true);
  assert.equal(profile.portableTextCapabilities.supportsCallout, true);
  assert.equal(profile.portableTextCapabilities.supportsImageGallery, true);
});

test('parseExtractedSchemaManifest & mapCanonicalPostToSchema adapt to custom schemas without inventing fields', () => {
  const customManifest = [
    {
      name: 'article',
      type: 'document',
      fields: [
        { name: 'headline', type: 'string' },
        { name: 'slug', type: 'slug' },
        { name: 'summary', type: 'text' },
        { name: 'heroImage', type: 'image' },
        { name: 'content', type: 'array', of: [{ type: 'block' }, { type: 'image' }] },
        { name: 'seoTitle', type: 'string' },
        { name: 'seoDescription', type: 'text' },
      ],
    },
    { name: 'writer', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  ];

  const profile = parseExtractedSchemaManifest(customManifest);
  assert.equal(profile.schemaPresent, true);
  assert.equal(profile.postType, 'article');
  assert.equal(profile.authorType, 'writer');
  assert.equal(profile.fieldMap.title.name, 'headline');
  assert.equal(profile.fieldMap.body.name, 'content');
  assert.equal(profile.fieldMap.mainImage.name, 'heroImage');
  assert.equal(profile.fieldMap.seo.mode, 'flat');
  assert.equal(profile.portableTextCapabilities.supportsCallout, false);

  const mapped = mapCanonicalPostToSchema(
    {
      title: 'Custom Schema Article',
      slug: 'custom-schema-article',
      excerpt: 'Short summary.',
      body: [
        {
          _type: 'callout',
          _key: 'cal1',
          tone: 'info',
          title: 'Note',
          body: [{ _type: 'block', _key: 'cb1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 'cs1', text: 'Body text', marks: [] }] }],
        },
      ],
      faqs: [{ question: 'Does it adapt?', answer: 'Yes, FAQs fold cleanly into body.' }],
      references: [{ title: 'Sanity Docs', url: 'https://www.sanity.io/docs', publisher: 'Sanity' }],
      seo: { metaTitle: 'Custom SEO Title', metaDescription: 'Custom SEO Description' },
    },
    profile
  );

  assert.equal(mapped.document._type, 'article');
  assert.equal(mapped.document.headline, 'Custom Schema Article');
  assert.equal(mapped.document.summary, 'Short summary.');
  assert.equal(mapped.document.seoTitle, 'Custom SEO Title');
  assert.equal(mapped.document.faqs, undefined); // not invented!
  assert.ok(mapped.document.content.some((b) => b.style === 'blockquote')); // adapted callout
  assert.ok(mapped.document.content.some((b) => b.style === 'h2')); // folded FAQs/Refs
  assert.ok(mapped.adaptations.some((a) => a.includes('callout')));
  assert.ok(mapped.adaptations.some((a) => a.includes('faqs')));
});

test('inferSchemaFromSamples infers schema from dataset documents', () => {
  const profile = inferSchemaFromSamples({
    blogPost: [
      {
        _id: 'p1',
        _type: 'blogPost',
        title: 'Sample',
        slug: { _type: 'slug', current: 'sample' },
        content: [{ _type: 'block', style: 'normal', children: [{ _type: 'span', text: 'Hi', marks: [] }], markDefs: [] }],
        coverImage: { _type: 'image', asset: { _ref: 'image-123-100x100-png' } },
      },
    ],
  });
  assert.equal(profile.schemaPresent, true);
  assert.equal(profile.postType, 'blogPost');
  assert.equal(profile.fieldMap.body.name, 'content');
  assert.equal(profile.fieldMap.mainImage.name, 'coverImage');
});

test('SanityClient query, createDraft, editDraft, publish, and schedule hit official HTTP endpoints & shapes', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url.includes('/data/query/')) {
      return makeMockResponse(200, { result: { _id: 'drafts.post-test' }, ms: 12 });
    }
    return makeMockResponse(200, { transactionId: `tx_${calls.length}` });
  };

  const client = new SanityClient({
    projectId: 'proj1234',
    dataset: 'staging',
    apiVersion: 'v2025-02-19',
    token: 'skTestToken1234567890',
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
  });

  // 1. Query passes perspective as URL query param, NOT in POST body
  await client.query('*[_type == "post"]', { lim: 5 }, { perspective: 'raw' });
  assert.ok(calls[0].url.includes('perspective=raw'));
  const queryBody = JSON.parse(calls[0].body);
  assert.equal(queryBody.perspective, undefined);
  assert.deepEqual(queryBody.params, { lim: 5 });

  // 2. Create draft via Actions API uses `document`, `publishedId`, `ifExists`, `visibility: "sync"`
  await client.createDraftDocument({
    publishedId: 'post-test',
    document: { _type: 'post', title: 'Test' },
  });
  const createBody = JSON.parse(calls[1].body);
  assert.equal(createBody.visibility, 'sync');
  assert.equal(createBody.actions[0].actionType, 'sanity.action.document.create');
  assert.equal(createBody.actions[0].publishedId, 'post-test');
  assert.equal(createBody.actions[0].document._id, 'drafts.post-test');

  // 3. Edit draft uses `versionId` and `patch`
  await client.editDraftDocument({
    publishedId: 'post-test',
    patch: { set: { title: 'Updated' } },
  });
  const editBody = JSON.parse(calls[2].body);
  assert.equal(editBody.actions[0].actionType, 'sanity.action.document.edit');
  assert.equal(editBody.actions[0].versionId, 'drafts.post-test');
  assert.deepEqual(editBody.actions[0].patch, { set: { title: 'Updated' } });

  // 4. Publish draft uses `versionId`
  await client.publishDocument({ publishedId: 'post-test', ifVersionRevisionId: 'rev1' });
  const pubBody = JSON.parse(calls[3].body);
  assert.equal(pubBody.actions[0].actionType, 'sanity.action.document.publish');
  assert.equal(pubBody.actions[0].versionId, 'drafts.post-test');
  assert.equal(pubBody.actions[0].ifVersionRevisionId, 'rev1');

  // 5. Schedule release executes 3 separate transactions (never mixing release & version actions)
  const sched = await client.scheduleDraftViaRelease({
    releaseId: 'rel-1',
    publishedId: 'post-test',
    publishAt: '2026-12-30T10:00:00.000Z',
  });
  assert.equal(calls.length, 7);
  assert.equal(JSON.parse(calls[4].body).actions[0].actionType, 'sanity.action.release.create');
  assert.equal(JSON.parse(calls[5].body).actions[0].actionType, 'sanity.action.document.version.create');
  assert.equal(JSON.parse(calls[6].body).actions[0].actionType, 'sanity.action.release.schedule');
  assert.ok(sched.transactions.createRelease);

  // 6. Client refuses mixing document and release actions
  await assert.rejects(
    () => client.actions([
      { actionType: 'sanity.action.document.publish', publishedId: 'a', versionId: 'drafts.a' },
      { actionType: 'sanity.action.release.create', releaseId: 'r1' },
    ]),
    /forbids mixing action categories/
  );
});

test('SanityClient retries transient 503/429 and fails fast on 409 conflict without retry', async () => {
  let attemptCount = 0;
  const retryClient = new SanityClient({
    projectId: 'proj1234',
    dataset: 'staging',
    apiVersion: 'v2025-02-19',
    token: 'skTestToken1234567890',
    sleepImpl: async () => {},
    fetchImpl: async () => {
      attemptCount += 1;
      if (attemptCount < 3) return makeMockResponse(503, { message: 'Temporary outage' });
      return makeMockResponse(200, { result: 42 });
    },
  });
  const res = await retryClient.query('count(*)');
  assert.equal(res.result, 42);
  assert.equal(attemptCount, 3);

  let conflictCalls = 0;
  const conflictClient = new SanityClient({
    projectId: 'proj1234',
    dataset: 'staging',
    apiVersion: 'v2025-02-19',
    token: 'skTestToken1234567890',
    sleepImpl: async () => {},
    fetchImpl: async () => {
      conflictCalls += 1;
      return makeMockResponse(409, { message: 'Document revision mismatch', traceId: 'trc_99' });
    },
  });
  await assert.rejects(() => conflictClient.publishDocument({ publishedId: 'x' }), (err) => {
    assert.equal(err.statusCode, 409);
    assert.equal(err.traceId, 'trc_99');
    assert.equal(err.exitCode, 5);
    return true;
  });
  assert.equal(conflictCalls, 1);
});

test('detectImageType validates PNG/JPEG/WebP/SVG magic bytes and rejects script-injected SVG', () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  assert.equal(detectImageType(pngHeader, 'hero.png').mimeType, 'image/png');

  const badSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.throws(() => detectImageType(badSvg, 'bad.svg'), /rejected for security/);
});

test('insertImagesIntoBody places new illustrations cleanly after target headings', () => {
  const existing = [
    { _type: 'block', _key: 'h1', style: 'h2', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'First Section', marks: [] }] },
    { _type: 'block', _key: 'p1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's2', text: 'Content', marks: [] }] },
  ];
  const updated = insertImagesIntoBody(existing, [
    {
      afterHeading: 'First Section',
      image: { asset: { _type: 'reference', _ref: 'image-abc-800x600-png' }, alt: 'Illustration' },
    },
  ]);
  assert.equal(updated.length, 3);
  assert.equal(updated[1]._type, 'image');
  assert.equal(updated[1].alt, 'Illustration');
});

test('publish-post.mjs refuses to publish without --confirm and create-post.mjs --dry-run succeeds', () => {
  const pub = spawnSync(
    process.execPath,
    [path.join(ROOT_DIR, 'scripts/publish-post.mjs'), '--id', 'post-demo'],
    {
      env: {
        PATH: process.env.PATH,
        SANITY_PROJECT_ID: 'demo1234',
        SANITY_DATASET: 'staging',
        SANITY_TOKEN: `${'sk'}MockTokenForDryRunTest123456789`,
      },
      encoding: 'utf8',
    }
  );
  assert.equal(pub.status, 2);
  const pubOut = JSON.parse(pub.stdout);
  assert.ok(pubOut.error.message.includes('--confirm'));

  const tmpBundle = path.join(os.tmpdir(), `sanity-blog-dryrun-${Date.now()}.json`);
  fs.writeFileSync(
    tmpBundle,
    JSON.stringify({
      title: 'Production Guide to Sanity Portable Text Authoring',
      slug: 'production-guide-sanity-portable-text',
      excerpt: 'Detailed engineering guide covering blocks, spans, custom annotations, and schema compatibility in Sanity.',
      mainImage: {
        _type: 'image',
        asset: { _type: 'reference', _ref: 'image-abcdef123456-1392x752-png' },
        alt: 'Structured Portable Text blocks flowing into web and mobile renderers',
      },
      markdown: `
## Understanding Portable Text Blocks

Portable Text models rich content as typed JSON nodes rather than brittle HTML strings. Every block carries a stable key, style, marks, and children array for safe serialization.

## Schema Compatibility and Verification

Always inspect your target Sanity project before creating drafts so custom objects map cleanly without breaking Sanity Studio editors.
`,
      seo: {
        metaTitle: 'Production Guide to Sanity Portable Text',
        metaDescription: 'Build validated, schema-compatible Sanity Portable Text documents with structured blocks, assets, and SEO metadata.',
        primaryKeyword: 'Sanity Portable Text',
      },
    }),
    'utf8'
  );

  try {
    const dry = spawnSync(
      process.execPath,
      [
        path.join(ROOT_DIR, 'scripts/create-post.mjs'),
        '--input',
        tmpBundle,
        '--use-canonical-schema',
        '--dry-run',
      ],
      {
        env: {
          PATH: process.env.PATH,
          SANITY_PROJECT_ID: 'demo1234',
          SANITY_DATASET: 'staging',
        },
        encoding: 'utf8',
      }
    );
    assert.equal(dry.status, 0, `Dry run stderr: ${dry.stderr} stdout: ${dry.stdout}`);
    const dryOut = JSON.parse(dry.stdout);
    assert.equal(dryOut.ok, true);
    assert.equal(dryOut.dryRun, true);
    assert.equal(dryOut.publishedId, 'post-production-guide-sanity-portable-text');
    assert.equal(dryOut.draftId, 'drafts.post-production-guide-sanity-portable-text');
    assert.equal(dryOut.documentPreview._type, 'post');
  } finally {
    fs.rmSync(tmpBundle, { force: true });
  }
});

test('buildCanonicalSchemaProfile contains expected taxonomy and SEO mappings', () => {
  const canonical = buildCanonicalSchemaProfile();
  assert.equal(canonical.postType, 'post');
  assert.equal(canonical.fieldMap.seo.mode, 'object');
  assert.equal(canonical.fieldMap.seo.titleKey, 'metaTitle');
});

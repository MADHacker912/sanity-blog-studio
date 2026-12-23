import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSanityConfig } from '../scripts/lib/config.mjs';
import { SanityClient } from '../scripts/lib/sanity-client.mjs';

const ENABLED = process.env.SANITY_INTEGRATION_TEST === '1';
const TEST_DATASET = process.env.SANITY_TEST_DATASET || process.env.SANITY_DATASET || '';
const ALLOW_PROD = process.env.SANITY_ALLOW_PROD_TEST === '1';

const shouldSkip = !ENABLED || !process.env.SANITY_PROJECT_ID || !process.env.SANITY_TOKEN || (TEST_DATASET === 'production' && !ALLOW_PROD);

test(
  'Live Sanity Content Lake integration lifecycle (create draft, read back, patch, cleanup)',
  { skip: shouldSkip ? 'Set SANITY_INTEGRATION_TEST=1, SANITY_PROJECT_ID, SANITY_TOKEN, and non-production SANITY_TEST_DATASET to run live integration tests.' : false },
  async () => {
    const { valid, errors, config } = loadSanityConfig({
      env: { ...process.env, SANITY_DATASET: TEST_DATASET },
    });
    assert.equal(valid, true, `Invalid config: ${errors.map((e) => e.message).join('; ')}`);

    const client = new SanityClient(config);
    const uniqueSuffix = Date.now();
    const publishedId = `post-integration-test-${uniqueSuffix}`;
    const draftId = `drafts.${publishedId}`;

    // 1x1 transparent PNG
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    );

    let assetId = null;
    try {
      const upload = await client.uploadImageBuffer(tinyPng, {
        contentType: 'image/png',
        filename: `integration-${uniqueSuffix}.png`,
        title: 'Integration test pixel',
      });
      assetId = upload.document?._id;
      assert.ok(assetId?.startsWith('image-'));

      await client.createDraftDocument({
        publishedId,
        document: {
          _type: 'post',
          title: `Integration Test Post ${uniqueSuffix}`,
          slug: { _type: 'slug', current: `integration-test-${uniqueSuffix}` },
          mainImage: { _type: 'image', asset: { _type: 'reference', _ref: assetId }, alt: 'Test pixel' },
          body: [
            {
              _type: 'block',
              _key: 'b1',
              style: 'normal',
              markDefs: [],
              children: [{ _type: 'span', _key: 's1', text: 'Integration verified.', marks: [] }],
            },
          ],
        },
      });

      const readBack = await client.getDocumentVersionsById(publishedId);
      assert.ok(readBack.draft);
      assert.equal(readBack.published, null);
      assert.equal(readBack.draft.title, `Integration Test Post ${uniqueSuffix}`);

      await client.editDraftDocument({
        publishedId,
        patch: { set: { excerpt: 'Updated via integration test' } },
      });

      const afterEdit = await client.getDocumentVersionsById(publishedId);
      assert.equal(afterEdit.draft.excerpt, 'Updated via integration test');
    } finally {
      // Cleanup draft & test asset
      await client.mutate([
        { delete: { id: draftId } },
        ...(assetId ? [{ delete: { id: assetId } }] : []),
      ]).catch(() => {});
    }
  }
);

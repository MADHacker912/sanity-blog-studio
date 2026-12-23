import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateBlogContent } from '../scripts/lib/content-validator.mjs';
import { buildCanonicalSchemaProfile } from '../scripts/lib/schema-mapper.mjs';
import { validateSkillRepository } from '../scripts/validate-skill.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function buildValidPostBundle() {
  return {
    title: 'Zero-Trust Cloud Security Architecture for Modern Fintech',
    slug: 'zero-trust-cloud-security-fintech',
    excerpt: 'A practical engineering guide to implementing identity-aware microsegmentation, short-lived certificates, and continuous verification in cloud workloads.',
    mainImage: {
      _type: 'image',
      asset: { _type: 'reference', _ref: 'image-abc123456789-1392x752-png' },
      alt: 'Segmented cloud security perimeter connecting services via short-lived mTLS identities',
      caption: 'Identity-aware mesh routing removes implicit network trust.',
    },
    markdown: `
## Why Network Perimeters Fail at Cloud Scale

Modern distributed financial workloads span ephemeral containers, managed Kubernetes clusters, and serverless APIs across regions. Static IP allowlists cannot verify workload identity or runtime posture when containers scale dynamically every minute.

- Eliminate implicit trust inside private VPC subnets.
- Bind cryptographic workload identity to every service-to-service call.
- Continuously evaluate device posture and token scope before authorizing sensitive transactions.

## Implementing Workload Identity and Microsegmentation

Start with short-lived SPIFFE/SPIRE SVID certificates rotated automatically every hour rather than static long-lived API secrets. Pair mTLS verification with policy-as-code checks at ingress gateways.

### Automating Policy Verification

1. Issue cryptographic workload identities per service account.
2. Enforce default-deny network policies between namespaces.
3. Ship structured audit telemetry to an immutable SIEM pipeline.

## Operational Tradeoffs and Rollout Checklist

Migrating legacy services requires running permissive audit mode first so teams observe real traffic edges before enabling strict enforcement. Never turn on blocking rules across production clusters without staging replay validation.
`,
    seo: {
      metaTitle: 'Zero-Trust Cloud Security Architecture Guide',
      metaDescription: 'Learn how engineering teams deploy zero-trust cloud security with workload identity, mTLS microsegmentation, and continuous verification.',
      primaryKeyword: 'zero-trust cloud security',
      secondaryKeywords: ['workload identity', 'microsegmentation', 'mTLS'],
      canonicalUrl: 'https://example.com/blog/zero-trust-cloud-security-fintech',
    },
  };
}

test('validateBlogContent passes a well-structured blog post against canonical schema', () => {
  const bundle = buildValidPostBundle();
  const profile = buildCanonicalSchemaProfile();
  const res = validateBlogContent(bundle, { schemaProfile: profile, minWords: 120 });
  assert.equal(res.valid, true, `Expected valid post, got errors: ${res.errors.join('; ')}`);
  assert.ok(res.metrics.wordCount >= 120);
  assert.equal(res.metrics.headings.length, 4);
});

test('validateBlogContent catches duplicate slugs, generic titles, bad SEO lengths, and keyword stuffing', () => {
  const bundle = buildValidPostBundle();
  bundle.title = 'Untitled';
  bundle.slug = 'Bad Slug!';
  bundle.seo.metaTitle = 'A'.repeat(90);
  bundle.seo.canonicalUrl = 'http://insecure.example.com/post';
  bundle.seo.primaryKeyword = 'security';
  bundle.markdown = `## Stuffing\n\n${'security '.repeat(40)}\n\n## More\n\n${'security '.repeat(40)}`;

  const res = validateBlogContent(bundle, {
    existingSlugs: ['bad-slug'],
  });
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('generic placeholder')));
  assert.ok(res.errors.some((e) => e.includes('lowercase alphanumeric')));
  assert.ok(res.errors.some((e) => e.includes('exceeds 75 character limit')));
  assert.ok(res.errors.some((e) => e.includes('https://')));
  assert.ok(res.errors.some((e) => e.includes('keyword stuffing')));

  const dup = validateBlogContent(buildValidPostBundle(), {
    existingSlugs: ['zero-trust-cloud-security-fintech'],
  });
  assert.equal(dup.valid, false);
  assert.ok(dup.errors.some((e) => e.includes('Duplicate slug')));
});

test('validateBlogContent fails when target schema profile has schemaPresent=false', () => {
  const res = validateBlogContent(buildValidPostBundle(), {
    schemaProfile: { schemaPresent: false, fieldMap: {} },
  });
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('no detected blog schema')));
});

test('validateSkillRepository validates SKILL.md, links, syntax, and zero secret leaks', () => {
  const res = validateSkillRepository(ROOT_DIR);
  assert.equal(res.valid, true, `Skill validation errors: ${res.errors.join('; ')}`);
  assert.ok(res.checkedFiles.mjsSyntaxChecked >= 12);
});

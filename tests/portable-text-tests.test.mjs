import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractPlainText,
  extractTableOfContents,
  markdownToPortableText,
  normalizeAndAdaptPortableText,
  validatePortableText,
} from '../scripts/lib/portable-text.mjs';

test('markdownToPortableText converts headings, formatting, links, lists, code, callouts, images, and galleries', () => {
  const md = `
# Accidental H1

Intro paragraph with **bold**, *italic*, \`inline_code\`, and [CERT-In](https://www.cert-in.org.in/) plus [IAM Guide](internal:post-iam-guide).

## Architecture Overview

- Top item one
  - Nested item A
1. Ordered step one
2. Ordered step two

> Zero trust assumes breach at every boundary.

\`\`\`typescript filename="policy.ts" highlight="1,2"
export const enforceMfa = true;
export const maxSessionMinutes = 30;
\`\`\`

:::callout{tone="warning" title="Important"}
Always keep drafts before publishing.
:::

![Architecture diagram](asset:hero "Layered security zones")

:::gallery{layout="grid" caption="Telemetry views"}
![View one](asset:image-1111aaaa-800x600-png "First view")
![View two](asset:image-2222bbbb-800x600-png "Second view")
:::
`;

  const { blocks, warnings } = markdownToPortableText(md, {
    assetMap: {
      hero: 'image-abcdef123456-1392x752-png',
    },
  });

  assert.ok(warnings.some((w) => w.includes('Downgraded body H1')));
  assert.equal(blocks[0].style, 'h2');

  const intro = blocks[1];
  assert.equal(intro._type, 'block');
  assert.ok(intro.children.some((s) => s.marks.includes('strong') && s.text === 'bold'));
  assert.ok(intro.children.some((s) => s.marks.includes('em') && s.text === 'italic'));
  assert.ok(intro.children.some((s) => s.marks.includes('code') && s.text === 'inline_code'));
  assert.ok(intro.markDefs.some((m) => m._type === 'link' && m.href === 'https://www.cert-in.org.in/'));
  assert.ok(intro.markDefs.some((m) => m._type === 'internalLink' && m.reference._ref === 'post-iam-guide'));

  const nestedBullet = blocks.find((b) => extractPlainText([b]) === 'Nested item A');
  assert.equal(nestedBullet.listItem, 'bullet');
  assert.equal(nestedBullet.level, 2);

  const ordered = blocks.find((b) => extractPlainText([b]) === 'Ordered step one');
  assert.equal(ordered.listItem, 'number');
  assert.equal(ordered.level, 1);

  const codeBlk = blocks.find((b) => b._type === 'code');
  assert.equal(codeBlk.language, 'typescript');
  assert.equal(codeBlk.filename, 'policy.ts');
  assert.deepEqual(codeBlk.highlightedLines, [1, 2]);

  const calloutBlk = blocks.find((b) => b._type === 'callout');
  assert.equal(calloutBlk.tone, 'warning');
  assert.equal(calloutBlk.title, 'Important');

  const imgBlk = blocks.find((b) => b._type === 'image');
  assert.equal(imgBlk.asset._ref, 'image-abcdef123456-1392x752-png');
  assert.equal(imgBlk.alt, 'Architecture diagram');
  assert.equal(imgBlk.caption, 'Layered security zones');

  const galleryBlk = blocks.find((b) => b._type === 'imageGallery');
  assert.equal(galleryBlk.images.length, 2);

  const validation = validatePortableText(blocks);
  assert.equal(validation.valid, true, `Unexpected validation errors: ${validation.errors.join('; ')}`);

  const toc = extractTableOfContents(blocks);
  assert.ok(toc.some((item) => item.title === 'Architecture Overview' && item.anchor === 'architecture-overview'));
});

test('markdownToPortableText rejects javascript: links and validates structural invariants', () => {
  const md = `## Section\n\nClick [danger](javascript:alert(1)) safely.`;
  const { blocks, warnings } = markdownToPortableText(md);
  assert.ok(warnings.some((w) => w.includes('Rejected unsafe')));
  const p = blocks[1];
  assert.equal(p.markDefs.length, 0);
  assert.equal(extractPlainText([p]), 'Click danger safely.');
});

test('validatePortableText catches broken markDefs, h1 in body, missing alt, and local file refs', () => {
  const badBlocks = [
    {
      _type: 'block',
      _key: 'b1',
      style: 'h1',
      markDefs: [],
      children: [{ _type: 'span', _key: 's1', text: 'Title', marks: ['missingKey'] }],
    },
    {
      _type: 'image',
      _key: 'b1', // duplicate key
      asset: { _type: 'reference', _ref: '/tmp/local-image.png' },
    },
  ];
  const res = validatePortableText(badBlocks);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('style "h1"')));
  assert.ok(res.errors.some((e) => e.includes('unknown markDef')));
  assert.ok(res.errors.some((e) => e.includes('Duplicate block _key')));
  assert.ok(res.errors.some((e) => e.includes('file path or URL')));
  assert.ok(res.errors.some((e) => e.includes('missing accessibility alt text')));
});

test('normalizeAndAdaptPortableText downgrades callouts, code blocks, and galleries when unsupported', () => {
  const { blocks } = markdownToPortableText(`
## Setup

:::callout{tone="info" title="Heads Up"}
Keep tokens server-side.
:::

\`\`\`bash
echo ok
\`\`\`
`);
  const adapted = normalizeAndAdaptPortableText(blocks, {
    supportsImage: true,
    supportsCode: false,
    supportsCallout: false,
    supportsImageGallery: false,
  });
  assert.equal(adapted.blocks.some((b) => b._type === 'callout'), false);
  assert.equal(adapted.blocks.some((b) => b._type === 'code'), false);
  assert.ok(adapted.blocks.some((b) => b.style === 'blockquote'));
  assert.ok(adapted.adaptations.length >= 2);
});

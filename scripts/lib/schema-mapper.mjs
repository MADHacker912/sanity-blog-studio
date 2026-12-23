import fs from 'node:fs';
import path from 'node:path';
import { generateKey, normalizeAndAdaptPortableText, slugify } from './portable-text.mjs';

const POST_TYPE_CANDIDATES = ['post', 'blogPost', 'article', 'blog', 'entry'];
const AUTHOR_TYPE_CANDIDATES = ['author', 'writer', 'person'];
const CATEGORY_TYPE_CANDIDATES = ['category', 'topic', 'section'];
const TAG_TYPE_CANDIDATES = ['tag', 'label', 'keyword'];

const FIELD_CANDIDATES = {
  title: ['title', 'headline', 'name'],
  slug: ['slug'],
  excerpt: ['excerpt', 'summary', 'description', 'subtitle', 'tldr'],
  body: ['body', 'content', 'articleBody', 'richText', 'portableText'],
  mainImage: ['mainImage', 'heroImage', 'coverImage', 'featuredImage', 'image'],
  author: ['author', 'authors', 'writer', 'createdBy'],
  categories: ['categories', 'category', 'topics'],
  tags: ['tags', 'keywords', 'labels'],
  publishedAt: ['publishedAt', 'publishDate', 'date', 'publishedOn'],
  readingTime: ['readingTime', 'readTime', 'estimatedReadingTime'],
  tableOfContents: ['tableOfContents', 'toc'],
  faqs: ['faqs', 'faq', 'faqItems'],
  references: ['references', 'sources', 'citations'],
  seo: ['seo', 'meta', 'seoMetadata'],
};

/**
 * Builds the canonical SchemaProfile matching `schemas/*.ts`.
 */
export function buildCanonicalSchemaProfile() {
  return {
    schemaPresent: true,
    detectedSource: 'canonical-bundle',
    postType: 'post',
    authorType: 'author',
    categoryType: 'category',
    tagType: 'tag',
    fieldMap: {
      title: { name: 'title', type: 'string' },
      slug: { name: 'slug', type: 'slug' },
      excerpt: { name: 'excerpt', type: 'text' },
      body: { name: 'body', type: 'array' },
      mainImage: { name: 'mainImage', type: 'image', hasAlt: true, hasCaption: true },
      author: { name: 'author', type: 'reference', isArray: false, targetTypes: ['author'] },
      categories: { name: 'categories', type: 'array', itemType: 'reference', targetTypes: ['category'] },
      tags: { name: 'tags', type: 'array', itemType: 'reference', targetTypes: ['tag'] },
      publishedAt: { name: 'publishedAt', type: 'datetime' },
      readingTime: { name: 'readingTime', type: 'number' },
      tableOfContents: { name: 'tableOfContents', type: 'array' },
      faqs: { name: 'faqs', type: 'array' },
      references: { name: 'references', type: 'array' },
      seo: {
        mode: 'object',
        field: 'seo',
        titleKey: 'metaTitle',
        descriptionKey: 'metaDescription',
        imageKey: 'ogImage',
        keywordsKey: 'keywords',
        primaryKeywordKey: 'primaryKeyword',
        ogTitleKey: 'ogTitle',
        ogDescriptionKey: 'ogDescription',
        canonicalUrlKey: 'canonicalUrl',
      },
    },
    portableTextCapabilities: {
      supportsImage: true,
      supportsCode: true,
      supportsCallout: true,
      supportsImageGallery: true,
      supportsInternalLink: true,
    },
    missingSchemas: [],
    existingTaxonomies: { authors: [], categories: [], tags: [] },
  };
}

/**
 * Inspects a Sanity schema file (`schema.json` from `sanity schema extract`) or deployed `_.schemas.*` document.
 */
export function parseExtractedSchemaManifest(rawManifest) {
  const entries = Array.isArray(rawManifest)
    ? rawManifest
    : Array.isArray(rawManifest?.schema)
      ? rawManifest.schema
      : [];

  const documents = new Map();
  const objects = new Map();

  for (const item of entries) {
    if (!item || typeof item !== 'object' || !item.name) continue;
    const normalizedFields = normalizeManifestFields(item.fields || item.attributes);
    const record = {
      name: item.name,
      type: item.type,
      fields: normalizedFields,
    };
    if (item.type === 'document') {
      documents.set(item.name, record);
    } else if (item.type === 'object' || item.type === 'type') {
      objects.set(item.name, record);
    }
  }

  return buildProfileFromParsedTypes(documents, objects, 'extracted-schema');
}

function normalizeManifestFields(fieldsOrAttrs) {
  if (Array.isArray(fieldsOrAttrs)) {
    return fieldsOrAttrs.map((f) => ({
      name: f.name,
      type: f.type || f.value?.type || 'unknown',
      of: normalizeArrayMembers(f.of || f.value?.of),
      to: normalizeReferenceTargets(f.to || f.value?.to),
      fields: normalizeManifestFields(f.fields || f.value?.fields || f.value?.attributes),
    }));
  }
  if (fieldsOrAttrs && typeof fieldsOrAttrs === 'object') {
    return Object.entries(fieldsOrAttrs).map(([name, val]) => ({
      name,
      type: val?.value?.type || val?.type || 'unknown',
      of: normalizeArrayMembers(val?.value?.of || val?.of),
      to: normalizeReferenceTargets(val?.value?.to || val?.to),
      fields: normalizeManifestFields(val?.value?.attributes || val?.value?.fields || val?.fields),
    }));
  }
  return [];
}

function normalizeArrayMembers(ofVal) {
  if (!Array.isArray(ofVal)) return [];
  return ofVal.map((m) => ({
    type: m?.type || m?.name || 'unknown',
    to: normalizeReferenceTargets(m?.to),
    marks: m?.marks,
  }));
}

function normalizeReferenceTargets(toVal) {
  if (!Array.isArray(toVal)) return [];
  return toVal.map((t) => t?.type || t?.name).filter(Boolean);
}

/**
 * Statically parses Sanity Studio `.ts`/`.js`/`.mjs` files inside a Studio directory.
 */
export function inspectLocalStudioDir(studioDir) {
  const resolved = path.resolve(studioDir);
  if (!fs.existsSync(resolved)) return null;

  const files = collectSourceFiles(resolved);
  const documents = new Map();
  const objects = new Map();

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const extracted = extractTypeDefinitionsFromSource(content);
    for (const def of extracted) {
      if (def.type === 'document') documents.set(def.name, def);
      else if (def.type === 'object') objects.set(def.name, def);
    }
  }

  if (documents.size === 0) return null;
  return buildProfileFromParsedTypes(documents, objects, 'local-studio');
}

function collectSourceFiles(dir, depth = 0, out = []) {
  if (depth > 5) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, depth + 1, out);
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Extracts Sanity `defineType({ name, type, fields: [...] })` / `export default { ... }` definitions
 * using balanced-brace matching so multiline schemas parse reliably.
 */
export function extractTypeDefinitionsFromSource(source) {
  const results = [];
  const typeDeclRegex = /(?:defineType\s*\(|export\s+default\s+|const\s+\w+\s*=\s*)\s*\{/g;
  let match;
  while ((match = typeDeclRegex.exec(source)) !== null) {
    const openBrace = match.index + match[0].length - 1;
    const block = extractBalanced(source, openBrace, '{', '}');
    if (!block) continue;

    const nameMatch = block.match(/\bname\s*:\s*['"]([a-zA-Z0-9_-]+)['"]/);
    const typeMatch = block.match(/\btype\s*:\s*['"](document|object)['"]/);
    if (!nameMatch || !typeMatch) continue;

    const fields = extractFieldsArray(block);
    if (fields.length > 0) {
      results.push({
        name: nameMatch[1],
        type: typeMatch[1],
        fields,
      });
    }
  }
  return results;
}

function extractFieldsArray(objectBody) {
  const fieldsIdx = objectBody.search(/\bfields\s*:\s*\[/);
  if (fieldsIdx === -1) return [];
  const openBracket = objectBody.indexOf('[', fieldsIdx);
  const arrBody = extractBalanced(objectBody, openBracket, '[', ']');
  if (!arrBody) return [];

  const inner = arrBody.slice(1, -1);
  const fields = [];
  let i = 0;
  while (i < inner.length) {
    const idx = inner.indexOf('{', i);
    if (idx === -1) break;
    const fieldBlock = extractBalanced(inner, idx, '{', '}');
    if (!fieldBlock) break;
    i = idx + fieldBlock.length;

    const topFieldOnly = stripNestedStructures(fieldBlock);
    const fName = topFieldOnly.match(/\bname\s*:\s*['"]([a-zA-Z0-9_-]+)['"]/)?.[1];
    const fType = topFieldOnly.match(/\btype\s*:\s*['"]([a-zA-Z0-9_.-]+)['"]/)?.[1];
    if (!fName || !fType) continue;

    const ofMatches = [];
    const ofIdx = fieldBlock.search(/\bof\s*:\s*\[/);
    if (ofIdx !== -1) {
      const ofBracket = fieldBlock.indexOf('[', ofIdx);
      const ofBody = extractBalanced(fieldBlock, ofBracket, '[', ']');
      if (ofBody) {
        const ofInner = ofBody.slice(1, -1);
        let oi = 0;
        while (oi < ofInner.length) {
          const mIdx = ofInner.indexOf('{', oi);
          if (mIdx === -1) break;
          const mBlock = extractBalanced(ofInner, mIdx, '{', '}');
          if (!mBlock) break;
          oi = mIdx + mBlock.length;

          const topMember = stripNestedStructures(mBlock);
          const mName = topMember.match(/\bname\s*:\s*['"]([a-zA-Z0-9_-]+)['"]/)?.[1];
          const mType = topMember.match(/\btype\s*:\s*['"]([a-zA-Z0-9_.-]+)['"]/)?.[1];
          if (!mType) continue;

          const mTargets = [];
          const mToIdx = mBlock.search(/\bto\s*:\s*\[/);
          if (mToIdx !== -1) {
            const mToBracket = mBlock.indexOf('[', mToIdx);
            const mToBody = extractBalanced(mBlock, mToBracket, '[', ']');
            if (mToBody) {
              const targetRegex = /\btype\s*:\s*['"]([a-zA-Z0-9_.-]+)['"]/g;
              let tgm;
              while ((tgm = targetRegex.exec(mToBody)) !== null) mTargets.push(tgm[1]);
            }
          }

          ofMatches.push({
            type: mType === 'object' && mName ? mName : mType,
            to: mTargets,
          });
        }
      }
    }

    const toTargets = [];
    const toIdx = fieldBlock.search(/\bto\s*:\s*\[/);
    if (toIdx !== -1) {
      const toBracket = fieldBlock.indexOf('[', toIdx);
      const toBody = extractBalanced(fieldBlock, toBracket, '[', ']');
      if (toBody) {
        const targetRegex = /\btype\s*:\s*['"]([a-zA-Z0-9_.-]+)['"]/g;
        let tgm;
        while ((tgm = targetRegex.exec(toBody)) !== null) {
          toTargets.push(tgm[1]);
        }
      }
    }

    const nestedFields = fType === 'object' ? extractFieldsArray(fieldBlock) : [];
    const hasInternalLink = /\bname\s*:\s*['"]internalLink['"]/.test(fieldBlock) || /\btype\s*:\s*['"]internalLink['"]/.test(fieldBlock);

    fields.push({
      name: fName,
      type: fType,
      of: ofMatches,
      to: toTargets,
      fields: nestedFields,
      hasInternalLink,
    });
  }
  return fields;
}

function stripNestedStructures(objectBlock) {
  const inner = objectBlock.slice(1, -1);
  let out = '';
  let depth = 0;
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < inner.length) {
        out += inner[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      if (depth === 0) out += ch;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

function extractBalanced(text, startIdx, openCh, closeCh) {
  let depth = 0;
  let quote = null;
  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}

/**
 * Infers a SchemaProfile from live Sanity dataset samples when no formal schema manifest exists.
 */
export function inferSchemaFromSamples(typeToDocsMap) {
  const documents = new Map();
  for (const [docType, docs] of Object.entries(typeToDocsMap)) {
    if (!Array.isArray(docs) || docs.length === 0) continue;
    const fieldMap = new Map();
    for (const doc of docs) {
      if (!doc || typeof doc !== 'object') continue;
      for (const [key, val] of Object.entries(doc)) {
        if (key.startsWith('_')) continue;
        if (!fieldMap.has(key)) {
          fieldMap.set(key, inferFieldShape(key, val));
        } else {
          mergeInferredField(fieldMap.get(key), val);
        }
      }
    }
    documents.set(docType, { name: docType, type: 'document', fields: [...fieldMap.values()] });
  }
  return buildProfileFromParsedTypes(documents, new Map(), 'dataset-sampling');
}

function inferFieldShape(name, val) {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    if (val._type === 'slug' || typeof val.current === 'string') return { name, type: 'slug', of: [], to: [], fields: [] };
    if (val._type === 'reference' || val._ref) return { name, type: 'reference', of: [], to: [], fields: [] };
    if (val._type === 'image' || val.asset?._ref) return { name, type: 'image', of: [], to: [], fields: [] };
    const subFields = Object.entries(val)
      .filter(([k]) => !k.startsWith('_'))
      .map(([k, v]) => inferFieldShape(k, v));
    return { name, type: 'object', of: [], to: [], fields: subFields };
  }
  if (Array.isArray(val)) {
    const memberTypes = new Set();
    let hasInternalLink = false;
    for (const item of val) {
      if (item && typeof item === 'object') {
        if (item._type) memberTypes.add(item._type);
        else if (item._ref) memberTypes.add('reference');
        if (Array.isArray(item.markDefs) && item.markDefs.some((m) => m?._type === 'internalLink')) {
          hasInternalLink = true;
        }
      } else if (typeof item === 'string') {
        memberTypes.add('string');
      }
    }
    return {
      name,
      type: 'array',
      of: [...memberTypes].map((t) => ({ type: t, to: [] })),
      to: [],
      fields: [],
      hasInternalLink,
    };
  }
  if (typeof val === 'number') return { name, type: 'number', of: [], to: [], fields: [] };
  if (typeof val === 'boolean') return { name, type: 'boolean', of: [], to: [], fields: [] };
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val)) return { name, type: 'datetime', of: [], to: [], fields: [] };
  return { name, type: 'string', of: [], to: [], fields: [] };
}

function mergeInferredField(existing, val) {
  if (existing.type === 'array' && Array.isArray(val)) {
    const seen = new Set(existing.of.map((o) => o.type));
    const next = inferFieldShape(existing.name, val);
    for (const m of next.of) {
      if (!seen.has(m.type)) {
        existing.of.push(m);
        seen.add(m.type);
      }
    }
    if (next.hasInternalLink) existing.hasInternalLink = true;
  }
}

function buildProfileFromParsedTypes(documents, objects, detectedSource) {
  const postType = POST_TYPE_CANDIDATES.find((t) => documents.has(t)) || null;
  const authorType = AUTHOR_TYPE_CANDIDATES.find((t) => documents.has(t)) || null;
  const categoryType = CATEGORY_TYPE_CANDIDATES.find((t) => documents.has(t)) || null;
  const tagType = TAG_TYPE_CANDIDATES.find((t) => documents.has(t)) || null;

  const missingSchemas = [];
  if (!postType) missingSchemas.push('post (see schemas/blog-post.ts)');
  if (!authorType) missingSchemas.push('author (see schemas/author.ts)');
  if (!categoryType) missingSchemas.push('category (see schemas/category.ts)');

  if (!postType) {
    return {
      schemaPresent: false,
      detectedSource: documents.size === 0 ? 'none' : detectedSource,
      availableDocumentTypes: [...documents.keys()],
      postType: null,
      authorType,
      categoryType,
      tagType,
      fieldMap: {},
      portableTextCapabilities: {
        supportsImage: false,
        supportsCode: false,
        supportsCallout: false,
        supportsImageGallery: false,
        supportsInternalLink: false,
      },
      missingSchemas,
      existingTaxonomies: { authors: [], categories: [], tags: [] },
    };
  }

  const postDef = documents.get(postType);
  const fieldsByName = new Map(postDef.fields.map((f) => [f.name, f]));
  const pickField = (candidates) => candidates.map((c) => fieldsByName.get(c)).find(Boolean) || null;

  const titleField = pickField(FIELD_CANDIDATES.title);
  const slugField = pickField(FIELD_CANDIDATES.slug);
  const excerptField = pickField(FIELD_CANDIDATES.excerpt);
  const bodyField = pickField(FIELD_CANDIDATES.body);
  const mainImageField = pickField(FIELD_CANDIDATES.mainImage);
  const authorField = pickField(FIELD_CANDIDATES.author);
  const categoriesField = pickField(FIELD_CANDIDATES.categories);
  const tagsField = pickField(FIELD_CANDIDATES.tags);
  const publishedAtField = pickField(FIELD_CANDIDATES.publishedAt);
  const readingTimeField = pickField(FIELD_CANDIDATES.readingTime);
  const tocField = pickField(FIELD_CANDIDATES.tableOfContents);
  const faqsField = pickField(FIELD_CANDIDATES.faqs);
  const refsField = pickField(FIELD_CANDIDATES.references);

  const seoFieldDef = pickField(FIELD_CANDIDATES.seo);
  let seoMapping = null;
  if (seoFieldDef) {
    const resolvedSeoType = seoFieldDef.type !== 'object' && objects.has(seoFieldDef.type)
      ? objects.get(seoFieldDef.type)
      : seoFieldDef;
    const subNames = new Set((resolvedSeoType.fields || []).map((f) => f.name));
    seoMapping = {
      mode: 'object',
      field: seoFieldDef.name,
      titleKey: subNames.has('metaTitle') ? 'metaTitle' : subNames.has('title') ? 'title' : 'metaTitle',
      descriptionKey: subNames.has('metaDescription') ? 'metaDescription' : subNames.has('description') ? 'description' : 'metaDescription',
      imageKey: subNames.has('ogImage') ? 'ogImage' : subNames.has('openGraphImage') ? 'openGraphImage' : subNames.has('shareImage') ? 'shareImage' : 'ogImage',
      keywordsKey: subNames.has('keywords') ? 'keywords' : subNames.has('secondaryKeywords') ? 'secondaryKeywords' : 'keywords',
      primaryKeywordKey: subNames.has('primaryKeyword') ? 'primaryKeyword' : null,
      ogTitleKey: subNames.has('ogTitle') ? 'ogTitle' : null,
      ogDescriptionKey: subNames.has('ogDescription') ? 'ogDescription' : null,
      canonicalUrlKey: subNames.has('canonicalUrl') ? 'canonicalUrl' : null,
    };
  } else if (fieldsByName.has('seoTitle') || fieldsByName.has('metaTitle') || fieldsByName.has('seoDescription') || fieldsByName.has('metaDescription')) {
    seoMapping = {
      mode: 'flat',
      titleKey: fieldsByName.has('seoTitle') ? 'seoTitle' : fieldsByName.has('metaTitle') ? 'metaTitle' : null,
      descriptionKey: fieldsByName.has('seoDescription') ? 'seoDescription' : fieldsByName.has('metaDescription') ? 'metaDescription' : null,
      imageKey: fieldsByName.has('ogImage') ? 'ogImage' : null,
    };
  }

  const bodyMembers = new Set((bodyField?.of || []).map((m) => m.type));
  const portableTextCapabilities = {
    supportsImage: bodyMembers.has('image'),
    supportsCode: bodyMembers.has('code'),
    supportsCallout: bodyMembers.has('callout') || objects.has('callout'),
    supportsImageGallery: bodyMembers.has('imageGallery') || objects.has('imageGallery'),
    supportsInternalLink: Boolean(bodyField?.hasInternalLink) || objects.has('internalLink'),
  };

  const mapRefField = (field) => {
    if (!field) return null;
    if (field.type === 'array') {
      const refMember = field.of?.find((m) => m.type === 'reference');
      const stringMember = field.of?.find((m) => m.type === 'string');
      return {
        name: field.name,
        type: 'array',
        itemType: refMember ? 'reference' : stringMember ? 'string' : (field.of?.[0]?.type || 'reference'),
        targetTypes: refMember?.to || [],
      };
    }
    return {
      name: field.name,
      type: field.type,
      isArray: false,
      targetTypes: field.to || [],
    };
  };

  return {
    schemaPresent: true,
    detectedSource,
    availableDocumentTypes: [...documents.keys()],
    postType,
    authorType,
    categoryType,
    tagType,
    fieldMap: {
      ...(titleField ? { title: { name: titleField.name, type: titleField.type } } : {}),
      ...(slugField ? { slug: { name: slugField.name, type: slugField.type } } : {}),
      ...(excerptField ? { excerpt: { name: excerptField.name, type: excerptField.type } } : {}),
      ...(bodyField ? { body: { name: bodyField.name, type: bodyField.type } } : {}),
      ...(mainImageField ? { mainImage: { name: mainImageField.name, type: mainImageField.type } } : {}),
      ...(authorField ? { author: mapRefField(authorField) } : {}),
      ...(categoriesField ? { categories: mapRefField(categoriesField) } : {}),
      ...(tagsField ? { tags: mapRefField(tagsField) } : {}),
      ...(publishedAtField ? { publishedAt: { name: publishedAtField.name, type: publishedAtField.type } } : {}),
      ...(readingTimeField ? { readingTime: { name: readingTimeField.name, type: readingTimeField.type } } : {}),
      ...(tocField ? { tableOfContents: { name: tocField.name, type: tocField.type } } : {}),
      ...(faqsField ? { faqs: { name: faqsField.name, type: faqsField.type } } : {}),
      ...(refsField ? { references: { name: refsField.name, type: refsField.type } } : {}),
      ...(seoMapping ? { seo: seoMapping } : {}),
    },
    portableTextCapabilities,
    missingSchemas,
    existingTaxonomies: { authors: [], categories: [], tags: [] },
  };
}

/**
 * Maps a canonical blog post bundle onto a discovered SchemaProfile without inventing undocumented top-level fields.
 */
export function mapCanonicalPostToSchema(bundle, profile, options = {}) {
  if (!profile?.schemaPresent || !profile?.postType) {
    throw new Error('No blog schema detected in SchemaProfile. Inspect project schemas or opt into --use-canonical-schema.');
  }

  const fieldMap = profile.fieldMap || {};
  const adaptations = [];
  const doc = {
    _type: profile.postType,
  };

  if (fieldMap.title && bundle.title) {
    doc[fieldMap.title.name] = bundle.title;
  }

  const cleanSlug = slugify(bundle.slug || bundle.title || '');
  if (fieldMap.slug && cleanSlug) {
    doc[fieldMap.slug.name] = { _type: 'slug', current: cleanSlug };
  }

  if (fieldMap.excerpt && bundle.excerpt) {
    doc[fieldMap.excerpt.name] = bundle.excerpt;
  } else if (bundle.excerpt && !fieldMap.excerpt) {
    adaptations.push('Target schema has no excerpt field; omitted top-level excerpt.');
  }

  // Build Portable Text body + fold FAQs/references into body if target schema lacks top-level fields
  let bodyBlocks = Array.isArray(bundle.body) ? [...bundle.body] : [];

  if (Array.isArray(bundle.faqs) && bundle.faqs.length > 0) {
    if (fieldMap.faqs) {
      doc[fieldMap.faqs.name] = bundle.faqs.map((faq, idx) => ({
        _type: 'faqItem',
        _key: faq._key || generateKey('faq', `${idx}:${faq.question}`),
        question: faq.question,
        answer: faq.answer,
      }));
    } else {
      bodyBlocks.push({
        _type: 'block',
        _key: generateKey('hd', 'faq-section'),
        style: 'h2',
        markDefs: [],
        children: [{ _type: 'span', _key: generateKey('sp', 'faq-h2'), text: 'Frequently Asked Questions', marks: [] }],
      });
      bundle.faqs.forEach((faq, idx) => {
        bodyBlocks.push({
          _type: 'block',
          _key: generateKey('hd', `faq-q-${idx}`),
          style: 'h3',
          markDefs: [],
          children: [{ _type: 'span', _key: generateKey('sp', `faq-q-${idx}`), text: faq.question, marks: [] }],
        });
        bodyBlocks.push({
          _type: 'block',
          _key: generateKey('blk', `faq-a-${idx}`),
          style: 'normal',
          markDefs: [],
          children: [{ _type: 'span', _key: generateKey('sp', `faq-a-${idx}`), text: typeof faq.answer === 'string' ? faq.answer : '', marks: [] }],
        });
      });
      adaptations.push('Target schema has no top-level faqs field; appended FAQs as structured H2/H3 Portable Text section.');
    }
  }

  if (Array.isArray(bundle.references) && bundle.references.length > 0) {
    if (fieldMap.references) {
      doc[fieldMap.references.name] = bundle.references.map((refItem, idx) => ({
        _type: 'referenceItem',
        _key: refItem._key || generateKey('ref', `${idx}:${refItem.url || refItem.title}`),
        title: refItem.title,
        url: refItem.url,
        ...(refItem.publisher ? { publisher: refItem.publisher } : {}),
      }));
    } else {
      bodyBlocks.push({
        _type: 'block',
        _key: generateKey('hd', 'refs-section'),
        style: 'h2',
        markDefs: [],
        children: [{ _type: 'span', _key: generateKey('sp', 'refs-h2'), text: 'References', marks: [] }],
      });
      bundle.references.forEach((refItem, idx) => {
        const mkKey = generateKey('mk', `ref-${idx}`);
        const hasUrl = typeof refItem.url === 'string' && /^https?:\/\//.test(refItem.url);
        bodyBlocks.push({
          _type: 'block',
          _key: generateKey('li', `ref-${idx}`),
          style: 'normal',
          listItem: 'bullet',
          level: 1,
          markDefs: hasUrl ? [{ _key: mkKey, _type: 'link', href: refItem.url, blank: true }] : [],
          children: [
            {
              _type: 'span',
              _key: generateKey('sp', `ref-lbl-${idx}`),
              text: refItem.title || refItem.url,
              marks: hasUrl ? [mkKey] : [],
            },
            ...(refItem.publisher
              ? [{ _type: 'span', _key: generateKey('sp', `ref-pub-${idx}`), text: ` — ${refItem.publisher}`, marks: [] }]
              : []),
          ],
        });
      });
      adaptations.push('Target schema has no top-level references field; appended references as Portable Text bullet list.');
    }
  }

  if (fieldMap.body && bodyBlocks.length > 0) {
    const adaptedPt = normalizeAndAdaptPortableText(bodyBlocks, profile.portableTextCapabilities);
    doc[fieldMap.body.name] = adaptedPt.blocks;
    adaptations.push(...adaptedPt.adaptations);
  }

  if (fieldMap.mainImage && bundle.mainImage) {
    doc[fieldMap.mainImage.name] = bundle.mainImage;
  }

  if (fieldMap.publishedAt && (bundle.publishedAt || options.defaultPublishedAt)) {
    doc[fieldMap.publishedAt.name] = bundle.publishedAt || options.defaultPublishedAt;
  }

  if (fieldMap.readingTime && Number.isFinite(bundle.readingTime)) {
    doc[fieldMap.readingTime.name] = bundle.readingTime;
  }

  if (fieldMap.tableOfContents && Array.isArray(bundle.tableOfContents) && bundle.tableOfContents.length > 0) {
    doc[fieldMap.tableOfContents.name] = bundle.tableOfContents.map((item, idx) => ({
      _type: 'tocItem',
      _key: item._key || generateKey('toc', `${idx}:${item.anchor || item.title}`),
      title: item.title,
      anchor: item.anchor,
      level: item.level || 2,
    }));
  }

  // Map author / categories / tags references
  if (fieldMap.author && bundle.authorRef) {
    if (fieldMap.author.type === 'array') {
      doc[fieldMap.author.name] = [{ _type: 'reference', _key: generateKey('au', bundle.authorRef), _ref: bundle.authorRef }];
    } else {
      doc[fieldMap.author.name] = { _type: 'reference', _ref: bundle.authorRef };
    }
  }

  if (fieldMap.categories && Array.isArray(bundle.categoryRefs) && bundle.categoryRefs.length > 0) {
    if (fieldMap.categories.type === 'array') {
      doc[fieldMap.categories.name] = bundle.categoryRefs.map((refId, idx) => ({
        _type: 'reference',
        _key: generateKey('cat', `${idx}:${refId}`),
        _ref: refId,
      }));
    } else {
      doc[fieldMap.categories.name] = { _type: 'reference', _ref: bundle.categoryRefs[0] };
    }
  }

  if (fieldMap.tags && Array.isArray(bundle.tags) && bundle.tags.length > 0) {
    if (fieldMap.tags.itemType === 'string') {
      doc[fieldMap.tags.name] = bundle.tags.map((t) => (typeof t === 'string' ? t : t.title || t.slug)).filter(Boolean);
    } else if (Array.isArray(bundle.tagRefs) && bundle.tagRefs.length > 0) {
      doc[fieldMap.tags.name] = bundle.tagRefs.map((refId, idx) => ({
        _type: 'reference',
        _key: generateKey('tag', `${idx}:${refId}`),
        _ref: refId,
      }));
    }
  }

  // Map SEO
  if (fieldMap.seo && bundle.seo) {
    const seo = bundle.seo;
    if (fieldMap.seo.mode === 'object') {
      const seoObj = {};
      if (seo.metaTitle) seoObj[fieldMap.seo.titleKey] = seo.metaTitle;
      if (seo.metaDescription) seoObj[fieldMap.seo.descriptionKey] = seo.metaDescription;
      if (seo.ogImage) seoObj[fieldMap.seo.imageKey] = seo.ogImage;
      if (Array.isArray(seo.secondaryKeywords) || seo.primaryKeyword) {
        const kw = [...new Set([seo.primaryKeyword, ...(seo.secondaryKeywords || [])].filter(Boolean))];
        if (kw.length > 0 && fieldMap.seo.keywordsKey) seoObj[fieldMap.seo.keywordsKey] = kw;
      }
      if (fieldMap.seo.primaryKeywordKey && seo.primaryKeyword) seoObj[fieldMap.seo.primaryKeywordKey] = seo.primaryKeyword;
      if (fieldMap.seo.ogTitleKey && seo.ogTitle) seoObj[fieldMap.seo.ogTitleKey] = seo.ogTitle;
      if (fieldMap.seo.ogDescriptionKey && seo.ogDescription) seoObj[fieldMap.seo.ogDescriptionKey] = seo.ogDescription;
      if (fieldMap.seo.canonicalUrlKey && seo.canonicalUrl) seoObj[fieldMap.seo.canonicalUrlKey] = seo.canonicalUrl;
      if (Object.keys(seoObj).length > 0) {
        doc[fieldMap.seo.field] = seoObj;
      }
    } else if (fieldMap.seo.mode === 'flat') {
      if (fieldMap.seo.titleKey && seo.metaTitle) doc[fieldMap.seo.titleKey] = seo.metaTitle;
      if (fieldMap.seo.descriptionKey && seo.metaDescription) doc[fieldMap.seo.descriptionKey] = seo.metaDescription;
      if (fieldMap.seo.imageKey && seo.ogImage) doc[fieldMap.seo.imageKey] = seo.ogImage;
    }
  } else if (bundle.seo && !fieldMap.seo) {
    adaptations.push('Target schema has no SEO fields; SEO metadata returned in execution report only.');
  }

  return { document: doc, slug: cleanSlug, adaptations };
}

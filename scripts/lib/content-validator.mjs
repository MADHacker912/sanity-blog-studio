import {
  extractPlainText,
  markdownToPortableText,
  slugify,
  validateImageObject,
  validatePortableText,
} from './portable-text.mjs';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Resolves a bundle that may supply `body` (Portable Text array) OR `markdown` (string)
 * into a unified normalized post object before validation or writing.
 */
export function prepareBundle(rawBundle) {
  const bundle = { ...rawBundle };
  const prepWarnings = [];

  if (!bundle.slug && bundle.title) {
    bundle.slug = slugify(bundle.title);
  }
  if (!Array.isArray(bundle.body) && typeof bundle.markdown === 'string' && bundle.markdown.trim()) {
    const converted = markdownToPortableText(bundle.markdown, {
      assetMap: bundle.assetMap || {},
      internalRefMap: bundle.internalRefMap || {},
    });
    bundle.body = converted.blocks;
    prepWarnings.push(...converted.warnings);
  }

  return { bundle, prepWarnings };
}

/**
 * Performs comprehensive quality control on a blog post bundle before saving to Sanity.
 * @param {object} rawBundle
 * @param {{ schemaProfile?: object, existingSlugs?: string[], minWords?: number, requireMainImage?: boolean }} [options]
 */
export function validateBlogContent(rawBundle, options = {}) {
  const { bundle, prepWarnings } = prepareBundle(rawBundle);
  const errors = [];
  const warnings = [...prepWarnings];
  const minWords = options.minWords ?? 150;

  // 1. Title checks
  const title = typeof bundle.title === 'string' ? bundle.title.trim() : '';
  if (!title) {
    errors.push('Post title is required.');
  } else {
    if (title.length < 15) warnings.push(`Title "${title}" is short (${title.length} chars); aim for 45-70 characters.`);
    if (title.length > 110) errors.push(`Title exceeds 110 characters (${title.length}).`);
    if (/^(untitled|test post|blog post|article)$/i.test(title)) {
      errors.push(`Title "${title}" is generic placeholder text.`);
    }
  }

  // 2. Slug checks + duplicate slug protection
  const slug = typeof bundle.slug === 'string' ? bundle.slug.trim() : '';
  if (!slug) {
    errors.push('Post slug is required.');
  } else if (!SLUG_REGEX.test(slug) || slug.length > 96) {
    errors.push(`Slug "${slug}" must be lowercase alphanumeric hyphen-separated (1-96 chars).`);
  }
  if (Array.isArray(options.existingSlugs) && slug && options.existingSlugs.includes(slug)) {
    errors.push(`Duplicate slug "${slug}" already exists in Sanity dataset.`);
  }

  // 3. Excerpt checks
  const excerpt = typeof bundle.excerpt === 'string' ? bundle.excerpt.trim() : '';
  if (!excerpt) {
    warnings.push('Excerpt/summary is missing; add a concise 120-200 character summary.');
  } else if (excerpt.length < 40) {
    warnings.push(`Excerpt is brief (${excerpt.length} chars); aim for 120-220 characters.`);
  } else if (excerpt.length > 350) {
    warnings.push(`Excerpt is long (${excerpt.length} chars); consider trimming under 300 characters.`);
  }

  // 4. Portable Text validation
  const ptValidation = validatePortableText(bundle.body, { allowH1: false });
  errors.push(...ptValidation.errors);
  warnings.push(...ptValidation.warnings);

  if (ptValidation.stats.wordCount < minWords) {
    warnings.push(`Article body word count (${ptValidation.stats.wordCount}) is below target minimum (${minWords} words).`);
  }
  if (ptValidation.stats.headings.length < 2) {
    warnings.push('Article body has fewer than 2 section headings (H2/H3); structured long-form posts benefit from multiple clear sections.');
  }

  // 5. Image asset checks
  if (bundle.mainImage) {
    validateImageObject(bundle.mainImage, 'mainImage', errors, warnings);
  } else if (options.requireMainImage) {
    errors.push('mainImage is required.');
  } else {
    warnings.push('No mainImage attached; attach a Sanity image asset or document the image-generation limitation.');
  }

  // 6. References checks
  for (const [label, refId] of [['authorRef', bundle.authorRef]]) {
    if (refId !== undefined && (!refId || typeof refId !== 'string' || /^(todo|placeholder|example)$/i.test(refId))) {
      errors.push(`${label} "${refId}" is not a valid Sanity document reference ID.`);
    }
  }
  if (Array.isArray(bundle.categoryRefs)) {
    bundle.categoryRefs.forEach((cRef, idx) => {
      if (!cRef || typeof cRef !== 'string') errors.push(`categoryRefs[${idx}] must be a non-empty Sanity document ID.`);
    });
  }

  // 7. SEO validation
  const seo = bundle.seo;
  if (!seo || typeof seo !== 'object') {
    warnings.push('SEO metadata object is missing.');
  } else {
    if (seo.metaTitle) {
      if (seo.metaTitle.length > 75) errors.push(`seo.metaTitle (${seo.metaTitle.length} chars) exceeds 75 character limit.`);
      else if (seo.metaTitle.length > 65) warnings.push(`seo.metaTitle (${seo.metaTitle.length} chars) exceeds 65 chars and may truncate in SERPs.`);
    } else {
      warnings.push('seo.metaTitle is missing.');
    }

    if (seo.metaDescription) {
      if (seo.metaDescription.length > 180) errors.push(`seo.metaDescription (${seo.metaDescription.length} chars) exceeds 180 character limit.`);
      else if (seo.metaDescription.length < 70 || seo.metaDescription.length > 165) {
        warnings.push(`seo.metaDescription (${seo.metaDescription.length} chars) should ideally be 120-160 characters.`);
      }
    } else {
      warnings.push('seo.metaDescription is missing.');
    }

    if (seo.ogImage) {
      validateImageObject(seo.ogImage, 'seo.ogImage', errors, warnings);
    }

    if (seo.canonicalUrl && !/^https:\/\/[^\s]+$/i.test(seo.canonicalUrl)) {
      errors.push(`seo.canonicalUrl "${seo.canonicalUrl}" must be a valid https:// URL.`);
    }

    if (seo.primaryKeyword && ptValidation.stats.wordCount > 50) {
      const plain = extractPlainText(bundle.body).toLowerCase();
      const kw = seo.primaryKeyword.toLowerCase().trim();
      if (kw) {
        const occurrences = countExactOccurrences(plain, kw);
        const kwWords = kw.split(/\s+/).length;
        const density = (occurrences * kwWords) / ptValidation.stats.wordCount;
        if (occurrences === 0) {
          warnings.push(`Primary keyword "${seo.primaryKeyword}" does not appear in the body copy.`);
        } else if (density > 0.04) {
          errors.push(`Primary keyword "${seo.primaryKeyword}" density is ${(density * 100).toFixed(1)}% (>4%), indicating keyword stuffing.`);
        }
      }
    }
  }

  // 8. Schema compatibility checks
  if (options.schemaProfile) {
    if (!options.schemaProfile.schemaPresent) {
      errors.push('Target Sanity project has no detected blog schema; provide schemas/blog-post.ts or pass --use-canonical-schema.');
    } else {
      const fm = options.schemaProfile.fieldMap || {};
      if (!fm.title) errors.push('Target schema profile is missing a mapped title field.');
      if (!fm.slug) errors.push('Target schema profile is missing a mapped slug field.');
      if (!fm.body) errors.push('Target schema profile is missing a mapped Portable Text body field.');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    metrics: {
      titleLength: title.length,
      slug,
      excerptLength: excerpt.length,
      ...ptValidation.stats,
    },
  };
}

function countExactOccurrences(haystack, needle) {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

export function extractReferencedIds(bundle) {
  const assetIds = new Set();
  const docRefIds = new Set();

  if (bundle.mainImage?.asset?._ref) assetIds.add(bundle.mainImage.asset._ref);
  if (bundle.seo?.ogImage?.asset?._ref) assetIds.add(bundle.seo.ogImage.asset._ref);
  if (bundle.authorRef) docRefIds.add(bundle.authorRef);
  for (const id of bundle.categoryRefs || []) if (id) docRefIds.add(id);
  for (const id of bundle.tagRefs || []) if (id) docRefIds.add(id);

  for (const blk of bundle.body || []) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk._type === 'image' && blk.asset?._ref) assetIds.add(blk.asset._ref);
    if (blk._type === 'imageGallery' && Array.isArray(blk.images)) {
      for (const img of blk.images) if (img?.asset?._ref) assetIds.add(img.asset._ref);
    }
    if (blk._type === 'block' && Array.isArray(blk.markDefs)) {
      for (const md of blk.markDefs) {
        if (md?._type === 'internalLink' && md.reference?._ref) {
          docRefIds.add(md.reference._ref);
        }
      }
    }
  }

  return { assetIds: [...assetIds], docRefIds: [...docRefIds] };
}

import crypto from 'node:crypto';

export const ALLOWED_DECORATORS = new Set(['strong', 'em', 'code', 'underline', 'strike-through']);
export const ALLOWED_BLOCK_STYLES = new Set(['normal', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']);
export const SANITY_IMAGE_REF_REGEX = /^image-[a-zA-Z0-9]+-\d+x\d+-[a-z0-9]+$/;

/**
 * Generates a deterministic or random Portable Text `_key` safe for Sanity arrays.
 */
export function generateKey(prefix = 'k', seed = null) {
  if (seed !== null && seed !== undefined) {
    const hash = crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 10);
    return `${prefix}_${hash}`;
  }
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

/**
 * Checks if a URL is safe for Portable Text external links.
 */
export function isSafeLinkHref(href) {
  if (typeof href !== 'string' || !href.trim()) return false;
  const trimmed = href.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  if (trimmed.startsWith('#')) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * Converts a title or phrase into a clean URL slug.
 */
export function slugify(input, maxLength = 96) {
  if (!input || typeof input !== 'string') return '';
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

/**
 * Parses inline markdown syntax into Portable Text `children` spans and `markDefs`.
 * Supports: `code`, **bold**, __bold__, *italic*, _italic_, ~~strike~~,
 * [text](https://...), [text](internal:docId).
 */
export function parseInlineMarkdown(text, options = {}) {
  const blockSeed = options.blockSeed ?? text;
  const spans = [];
  const markDefs = [];
  const warnings = [];
  const internalRefMap = options.internalRefMap ?? {};

  let buf = '';
  let spanIdx = 0;

  const flushPlain = (marks = []) => {
    if (!buf) return;
    spans.push({
      _type: 'span',
      _key: generateKey('sp', `${blockSeed}:p:${spanIdx++}:${buf}`),
      text: buf,
      marks: [...marks],
    });
    buf = '';
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // Backslash escape
    if (ch === '\\' && i + 1 < text.length) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code `...`
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        flushPlain();
        const codeText = text.slice(i + 1, end);
        spans.push({
          _type: 'span',
          _key: generateKey('sp', `${blockSeed}:c:${spanIdx++}:${codeText}`),
          text: codeText,
          marks: ['code'],
        });
        i = end + 1;
        continue;
      }
    }

    // Link [label](target)
    if (ch === '[') {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const rawTarget = text.slice(closeBracket + 2, closeParen).trim();
          const { target, title } = splitLinkTarget(rawTarget);

          flushPlain();
          const markKey = generateKey('mk', `${blockSeed}:l:${markDefs.length}:${target}`);

          if (target.startsWith('internal:')) {
            const rawRef = target.slice('internal:'.length).trim();
            const resolvedId = internalRefMap[rawRef] || rawRef;
            markDefs.push({
              _key: markKey,
              _type: 'internalLink',
              reference: {
                _type: 'reference',
                _ref: resolvedId,
              },
            });
            pushAnnotatedLabel(spans, label, markKey, `${blockSeed}:${spanIdx++}`);
          } else if (isSafeLinkHref(target)) {
            markDefs.push({
              _key: markKey,
              _type: 'link',
              href: target,
              ...(title ? { title } : {}),
              ...(target.startsWith('http') ? { blank: true } : {}),
            });
            pushAnnotatedLabel(spans, label, markKey, `${blockSeed}:${spanIdx++}`);
          } else {
            warnings.push(`Rejected unsafe or invalid link target "${target}" on "${label}"; preserved plain text.`);
            buf += label;
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if ((text.startsWith('**', i) || text.startsWith('__', i))) {
      const delim = text.slice(i, i + 2);
      const end = text.indexOf(delim, i + 2);
      if (end !== -1 && end > i + 2) {
        flushPlain();
        const inner = text.slice(i + 2, end);
        const nested = parseInlineMarkdown(inner, {
          blockSeed: `${blockSeed}:b:${spanIdx++}`,
          internalRefMap,
        });
        for (const sp of nested.spans) {
          sp.marks = dedupeMarks(['strong', ...sp.marks]);
          spans.push(sp);
        }
        markDefs.push(...nested.markDefs);
        warnings.push(...nested.warnings);
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (text.startsWith('~~', i)) {
      const end = text.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flushPlain();
        const inner = text.slice(i + 2, end);
        const nested = parseInlineMarkdown(inner, {
          blockSeed: `${blockSeed}:s:${spanIdx++}`,
          internalRefMap,
        });
        for (const sp of nested.spans) {
          sp.marks = dedupeMarks(['strike-through', ...sp.marks]);
          spans.push(sp);
        }
        markDefs.push(...nested.markDefs);
        warnings.push(...nested.warnings);
        i = end + 2;
        continue;
      }
    }

    // Italic *...* or _..._ (avoid mid-word underscores like my_var_name)
    if (ch === '*' || (ch === '_' && (i === 0 || /\s|[([{"']/.test(text[i - 1])))) {
      const end = findClosingEmphasis(text, i, ch);
      if (end !== -1 && end > i + 1) {
        flushPlain();
        const inner = text.slice(i + 1, end);
        const nested = parseInlineMarkdown(inner, {
          blockSeed: `${blockSeed}:e:${spanIdx++}`,
          internalRefMap,
        });
        for (const sp of nested.spans) {
          sp.marks = dedupeMarks(['em', ...sp.marks]);
          spans.push(sp);
        }
        markDefs.push(...nested.markDefs);
        warnings.push(...nested.warnings);
        i = end + 1;
        continue;
      }
    }

    buf += ch;
    i += 1;
  }

  flushPlain();

  if (spans.length === 0) {
    spans.push({
      _type: 'span',
      _key: generateKey('sp', `${blockSeed}:empty`),
      text: '',
      marks: [],
    });
  }

  return { spans, markDefs, warnings };
}

function pushAnnotatedLabel(spans, label, markKey, seed) {
  const nested = parseInlineMarkdown(label, { blockSeed: `${seed}:lbl` });
  for (const sp of nested.spans) {
    sp.marks = dedupeMarks([...sp.marks, markKey]);
    spans.push(sp);
  }
}

function dedupeMarks(marks) {
  return [...new Set(marks)];
}

function findClosingBracket(text, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < text.length; i += 1) {
    if (text[i] === '\\') { i += 1; continue; }
    if (text[i] === '[') depth += 1;
    else if (text[i] === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingParen(text, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < text.length; i += 1) {
    if (text[i] === '\\') { i += 1; continue; }
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingEmphasis(text, startIdx, delim) {
  for (let i = startIdx + 1; i < text.length; i += 1) {
    if (text[i] === '\\') { i += 1; continue; }
    if (text[i] === delim && text[i - 1] !== ' ') {
      if (delim === '_' && i + 1 < text.length && /[A-Za-z0-9]/.test(text[i + 1])) continue;
      return i;
    }
  }
  return -1;
}

function splitLinkTarget(raw) {
  const titleMatch = raw.match(/^(\S+)\s+["'](.+)["']$/);
  if (titleMatch) {
    return { target: titleMatch[1], title: titleMatch[2] };
  }
  return { target: raw, title: null };
}

function parseCodeFenceHeader(infoString) {
  const trimmed = infoString.trim();
  if (!trimmed) return { language: 'text', filename: null, highlightedLines: null };

  const tokens = trimmed.split(/\s+/);
  const language = tokens[0].toLowerCase();
  const rest = trimmed.slice(tokens[0].length).trim();

  let filename = null;
  const fnMatch = rest.match(/filename=["']([^"']+)["']/i);
  if (fnMatch) filename = fnMatch[1];

  let highlightedLines = null;
  const hlMatch = rest.match(/highlight=["']([^"']+)["']/i);
  if (hlMatch) {
    const nums = [];
    for (const part of hlMatch[1].split(',')) {
      const range = part.trim().match(/^(\d+)-(\d+)$/);
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        for (let n = start; n <= end && nums.length < 200; n += 1) nums.push(n);
      } else if (/^\d+$/.test(part.trim())) {
        nums.push(Number(part.trim()));
      }
    }
    if (nums.length > 0) highlightedLines = [...new Set(nums)];
  }

  return { language, filename, highlightedLines };
}

function parseDirectiveAttrs(rawAttrs) {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9_-]+)=["']([^"']*)["']/g;
  let m;
  while ((m = attrRegex.exec(rawAttrs)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function buildImageBlock(line, index, assetMap, warnings) {
  const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']+)["'])?\)$/);
  if (!imgMatch) return null;

  const alt = imgMatch[1].trim();
  const rawSrc = imgMatch[2].trim();
  const caption = imgMatch[3]?.trim() || undefined;

  let assetRef = null;
  if (rawSrc.startsWith('asset:')) {
    const key = rawSrc.slice('asset:'.length).trim();
    assetRef = assetMap[key] || key;
  } else if (SANITY_IMAGE_REF_REGEX.test(rawSrc)) {
    assetRef = rawSrc;
  } else if (assetMap[rawSrc]) {
    assetRef = assetMap[rawSrc];
  } else {
    warnings.push(`Image source "${rawSrc}" is not a Sanity asset reference (use upload-image.mjs and asset:<id> or assetMap).`);
    return null;
  }

  return {
    _type: 'image',
    _key: generateKey('img', `${index}:${assetRef}:${alt}`),
    asset: {
      _type: 'reference',
      _ref: assetRef,
    },
    ...(alt ? { alt } : {}),
    ...(caption ? { caption } : {}),
  };
}

/**
 * Converts Markdown (with optional callouts, galleries, fenced code, lists, images, links)
 * into a Sanity Portable Text array.
 *
 * @param {string} markdown
 * @param {{ assetMap?: Record<string, string>, internalRefMap?: Record<string, string>, normalizeH1ToH2?: boolean }} [options]
 */
export function markdownToPortableText(markdown, options = {}) {
  if (typeof markdown !== 'string') {
    throw new Error('markdownToPortableText expects a string.');
  }

  const assetMap = options.assetMap ?? {};
  const internalRefMap = options.internalRefMap ?? {};
  const normalizeH1ToH2 = options.normalizeH1ToH2 ?? true;

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  const warnings = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block ```
    if (trimmed.startsWith('```')) {
      const { language, filename, highlightedLines } = parseCodeFenceHeader(trimmed.slice(3));
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({
        _type: 'code',
        _key: generateKey('cd', `${blocks.length}:${language}:${codeLines.join('\n')}`),
        language,
        code: codeLines.join('\n'),
        ...(filename ? { filename } : {}),
        ...(highlightedLines ? { highlightedLines } : {}),
      });
      continue;
    }

    // Directive block :::callout{...} or :::gallery{...}
    const directiveStart = trimmed.match(/^:::(callout|gallery)(?:\{([^}]*)\})?$/i);
    if (directiveStart) {
      const kind = directiveStart[1].toLowerCase();
      const attrs = parseDirectiveAttrs(directiveStart[2] || '');
      const innerLines = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== ':::') {
        innerLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;

      if (kind === 'callout') {
        const innerPt = markdownToPortableText(innerLines.join('\n'), options);
        warnings.push(...innerPt.warnings);
        blocks.push({
          _type: 'callout',
          _key: generateKey('cal', `${blocks.length}:${attrs.title || ''}:${innerLines.join('\n')}`),
          tone: ['info', 'tip', 'warning', 'danger'].includes((attrs.tone || '').toLowerCase())
            ? attrs.tone.toLowerCase()
            : 'info',
          ...(attrs.title ? { title: attrs.title } : {}),
          body: innerPt.blocks,
        });
      } else {
        const galleryImages = [];
        for (const gLine of innerLines) {
          const gTrim = gLine.trim();
          if (!gTrim) continue;
          const imgObj = buildImageBlock(gTrim, `${blocks.length}:${galleryImages.length}`, assetMap, warnings);
          if (imgObj) galleryImages.push(imgObj);
        }
        if (galleryImages.length > 0) {
          blocks.push({
            _type: 'imageGallery',
            _key: generateKey('gal', `${blocks.length}:${galleryImages.map((g) => g.asset._ref).join(',')}`),
            layout: ['grid', 'carousel', 'columns'].includes((attrs.layout || '').toLowerCase())
              ? attrs.layout.toLowerCase()
              : 'grid',
            ...(attrs.caption ? { caption: attrs.caption } : {}),
            images: galleryImages,
          });
        }
      }
      continue;
    }

    // Horizontal rule -> skip cleanly
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      i += 1;
      continue;
    }

    // Heading #..######
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      let style = `h${Math.min(level, 4)}`;
      if (level === 1 && normalizeH1ToH2) {
        style = 'h2';
        warnings.push(`Downgraded body H1 "${headingMatch[2]}" to H2 so the document title remains the single H1.`);
      }
      const inline = parseInlineMarkdown(headingMatch[2], {
        blockSeed: `h:${blocks.length}:${headingMatch[2]}`,
        internalRefMap,
      });
      warnings.push(...inline.warnings);
      blocks.push({
        _type: 'block',
        _key: generateKey('hd', `${blocks.length}:${style}:${headingMatch[2]}`),
        style,
        markDefs: inline.markDefs,
        children: inline.spans,
      });
      i += 1;
      continue;
    }

    // Standalone image line
    if (trimmed.startsWith('![')) {
      const imgBlock = buildImageBlock(trimmed, blocks.length, assetMap, warnings);
      if (imgBlock) {
        blocks.push(imgBlock);
      }
      i += 1;
      continue;
    }

    // Blockquote > ...
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const quoteText = quoteLines.join(' ').trim();
      const inline = parseInlineMarkdown(quoteText, {
        blockSeed: `bq:${blocks.length}:${quoteText}`,
        internalRefMap,
      });
      warnings.push(...inline.warnings);
      blocks.push({
        _type: 'block',
        _key: generateKey('bq', `${blocks.length}:${quoteText}`),
        style: 'blockquote',
        markDefs: inline.markDefs,
        children: inline.spans,
      });
      continue;
    }

    // Unordered or ordered list items
    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      while (i < lines.length) {
        const cur = lines[i];
        const lm = cur.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
        if (!lm) break;
        const indentSpaces = lm[1].replace(/\t/g, '  ').length;
        const level = Math.min(4, Math.floor(indentSpaces / 2) + 1);
        const listItem = /^\d+\./.test(lm[2]) ? 'number' : 'bullet';
        const itemText = lm[3].trim();
        const inline = parseInlineMarkdown(itemText, {
          blockSeed: `li:${blocks.length}:${itemText}`,
          internalRefMap,
        });
        warnings.push(...inline.warnings);
        blocks.push({
          _type: 'block',
          _key: generateKey('li', `${blocks.length}:${listItem}:${level}:${itemText}`),
          style: 'normal',
          listItem,
          level,
          markDefs: inline.markDefs,
          children: inline.spans,
        });
        i += 1;
      }
      continue;
    }

    // Markdown table -> structured bullet list fallback (portable across all schemas)
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?\s*[-:| ]+\|/.test(lines[i + 1].trim())) {
      const headers = splitTableRow(trimmed);
      i += 2; // skip header & separator
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = splitTableRow(lines[i].trim());
        const summary = headers
          .map((h, idx) => `**${h}**: ${cells[idx] ?? ''}`)
          .join(' — ');
        const inline = parseInlineMarkdown(summary, {
          blockSeed: `tbl:${blocks.length}:${summary}`,
          internalRefMap,
        });
        warnings.push(...inline.warnings);
        blocks.push({
          _type: 'block',
          _key: generateKey('li', `${blocks.length}:tbl:${summary}`),
          style: 'normal',
          listItem: 'bullet',
          level: 1,
          markDefs: inline.markDefs,
          children: inline.spans,
        });
        i += 1;
      }
      warnings.push('Converted Markdown table rows into structured bullet items for broad Sanity Portable Text compatibility.');
      continue;
    }

    // Standard paragraph (collect contiguous plain text lines)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        curTrim.startsWith('#') ||
        curTrim.startsWith('```') ||
        curTrim.startsWith(':::') ||
        curTrim.startsWith('>') ||
        curTrim.startsWith('![') ||
        /^(\s*)([-*+]|\d+\.)\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim)
      ) {
        break;
      }
      paraLines.push(curTrim);
      i += 1;
    }
    const paraText = paraLines.join(' ').trim();
    if (paraText) {
      const inline = parseInlineMarkdown(paraText, {
        blockSeed: `p:${blocks.length}:${paraText}`,
        internalRefMap,
      });
      warnings.push(...inline.warnings);
      blocks.push({
        _type: 'block',
        _key: generateKey('blk', `${blocks.length}:${paraText}`),
        style: 'normal',
        markDefs: inline.markDefs,
        children: inline.spans,
      });
    }
  }

  return { blocks, warnings };
}

function splitTableRow(row) {
  return row
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

/**
 * Ensures Portable Text blocks have required `_key`s, `markDefs`, and adapts custom blocks
 * when the target Sanity schema does not support `code`, `callout`, or `imageGallery`.
 *
 * @param {unknown[]} rawBlocks
 * @param {{ supportsImage?: boolean, supportsCode?: boolean, supportsCallout?: boolean, supportsImageGallery?: boolean, supportsInternalLink?: boolean }} [capabilities]
 */
export function normalizeAndAdaptPortableText(rawBlocks, capabilities = {}) {
  const caps = {
    supportsImage: capabilities.supportsImage ?? true,
    supportsCode: capabilities.supportsCode ?? true,
    supportsCallout: capabilities.supportsCallout ?? true,
    supportsImageGallery: capabilities.supportsImageGallery ?? true,
    supportsInternalLink: capabilities.supportsInternalLink ?? true,
  };

  const adapted = [];
  const adaptations = [];

  for (let idx = 0; idx < rawBlocks.length; idx += 1) {
    const block = rawBlocks[idx];
    if (!block || typeof block !== 'object') continue;

    if (block._type === 'block') {
      const key = block._key || generateKey('blk', `${idx}`);
      const markDefs = Array.isArray(block.markDefs) ? block.markDefs.map((md, mIdx) => ({
        ...md,
        _key: md._key || generateKey('mk', `${idx}:${mIdx}`),
      })) : [];

      const children = Array.isArray(block.children)
        ? block.children.map((sp, sIdx) => ({
            _type: 'span',
            _key: sp._key || generateKey('sp', `${idx}:${sIdx}`),
            text: typeof sp.text === 'string' ? sp.text : '',
            marks: Array.isArray(sp.marks) ? sp.marks : [],
          }))
        : [{ _type: 'span', _key: generateKey('sp', `${idx}:0`), text: '', marks: [] }];

      const normalized = {
        _type: 'block',
        _key: key,
        style: block.style || 'normal',
        ...(block.listItem ? { listItem: block.listItem, level: block.level || 1 } : {}),
        markDefs,
        children,
      };
      adapted.push(normalized);
      continue;
    }

    if (block._type === 'callout' && !caps.supportsCallout) {
      const title = block.title ? `${block.title}: ` : '';
      const bodyText = extractPlainText(Array.isArray(block.body) ? block.body : []);
      adapted.push({
        _type: 'block',
        _key: block._key || generateKey('bq', `${idx}:callout`),
        style: 'blockquote',
        markDefs: [],
        children: [
          ...(title
            ? [{ _type: 'span', _key: generateKey('sp', `${idx}:ct`), text: title, marks: ['strong'] }]
            : []),
          { _type: 'span', _key: generateKey('sp', `${idx}:cb`), text: bodyText, marks: [] },
        ],
      });
      adaptations.push(`Converted unsupported "callout" block (${block._key || idx}) to blockquote.`);
      continue;
    }

    if (block._type === 'imageGallery' && !caps.supportsImageGallery) {
      const imgs = Array.isArray(block.images) ? block.images : [];
      if (caps.supportsImage) {
        for (let gIdx = 0; gIdx < imgs.length; gIdx += 1) {
          adapted.push({
            ...imgs[gIdx],
            _type: 'image',
            _key: imgs[gIdx]._key || generateKey('img', `${idx}:${gIdx}`),
          });
        }
        adaptations.push(`Expanded unsupported "imageGallery" block into ${imgs.length} standalone image block(s).`);
      } else {
        adaptations.push(`Dropped "imageGallery" block (${block._key || idx}) because target body schema does not accept image blocks.`);
      }
      continue;
    }

    if (block._type === 'code' && !caps.supportsCode) {
      const header = block.filename ? `${block.filename} (${block.language || 'text'}):` : `Code (${block.language || 'text'}):`;
      adapted.push({
        _type: 'block',
        _key: generateKey('cdh', `${idx}`),
        style: 'normal',
        markDefs: [],
        children: [{ _type: 'span', _key: generateKey('sp', `${idx}:h`), text: header, marks: ['strong'] }],
      });
      adapted.push({
        _type: 'block',
        _key: block._key || generateKey('cdb', `${idx}`),
        style: 'normal',
        markDefs: [],
        children: [{ _type: 'span', _key: generateKey('sp', `${idx}:c`), text: block.code || '', marks: ['code'] }],
      });
      adaptations.push(`Converted unsupported "code" block (${block._key || idx}) to inline-code Portable Text block.`);
      continue;
    }

    if (block._type === 'image' && !caps.supportsImage) {
      adaptations.push(`Omitted inline "image" block (${block._key || idx}) because target body schema only accepts text blocks.`);
      continue;
    }

    adapted.push({
      ...block,
      _key: block._key || generateKey('obj', `${idx}:${block._type || 'item'}`),
    });
  }

  return { blocks: adapted, adaptations };
}

/**
 * Validates Portable Text structure, keys, markDefs integrity, heading hierarchy, and image assets.
 */
export function validatePortableText(blocks, options = {}) {
  const errors = [];
  const warnings = [];
  const allowH1 = options.allowH1 ?? false;

  if (!Array.isArray(blocks) || blocks.length === 0) {
    errors.push('Portable Text body must be a non-empty array of blocks.');
    return { valid: false, errors, warnings, stats: { blockCount: 0, wordCount: 0, headings: [] } };
  }

  const seenBlockKeys = new Set();
  const headings = [];
  let prevHeadingLevel = 1;
  let imageCount = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (!blk || typeof blk !== 'object') {
      errors.push(`Block at index ${i} is not an object.`);
      continue;
    }
    if (!blk._type || typeof blk._type !== 'string') {
      errors.push(`Block at index ${i} is missing _type.`);
    }
    if (!blk._key || typeof blk._key !== 'string') {
      errors.push(`Block at index ${i} (${blk._type || 'unknown'}) is missing _key.`);
    } else if (seenBlockKeys.has(blk._key)) {
      errors.push(`Duplicate block _key "${blk._key}" at index ${i}.`);
    } else {
      seenBlockKeys.add(blk._key);
    }

    if (blk._type === 'block') {
      const style = blk.style || 'normal';
      if (!ALLOWED_BLOCK_STYLES.has(style)) {
        warnings.push(`Non-standard block style "${style}" at index ${i}.`);
      }
      if (/^h([1-6])$/.test(style)) {
        const level = Number(style.slice(1));
        if (level === 1 && !allowH1) {
          errors.push(`Block at index ${i} uses style "h1"; body headings must start at "h2".`);
        }
        if (level > prevHeadingLevel + 1 && level > 2) {
          warnings.push(`Heading hierarchy skips from h${prevHeadingLevel} to h${level} at index ${i}.`);
        }
        prevHeadingLevel = level;
        headings.push({ level, text: extractPlainText([blk]) });
      }
      if (blk.level !== undefined && !blk.listItem) {
        errors.push(`Block at index ${i} sets "level" without "listItem".`);
      }
      if (blk.listItem !== undefined && !['bullet', 'number'].includes(blk.listItem)) {
        errors.push(`Block at index ${i} has invalid listItem "${blk.listItem}".`);
      }

      if (!Array.isArray(blk.children) || blk.children.length === 0) {
        errors.push(`Text block "${blk._key || i}" must have a non-empty children array.`);
        continue;
      }

      const markDefs = Array.isArray(blk.markDefs) ? blk.markDefs : [];
      if (!Array.isArray(blk.markDefs)) {
        errors.push(`Text block "${blk._key || i}" must include a markDefs array.`);
      }
      const markDefMap = new Map();
      for (const md of markDefs) {
        if (!md?._key || !md?._type) {
          errors.push(`Invalid markDef in block "${blk._key || i}": missing _key or _type.`);
          continue;
        }
        if (md._type === 'link' && !isSafeLinkHref(md.href)) {
          errors.push(`Unsafe or invalid link href "${md.href}" in block "${blk._key || i}".`);
        }
        if (md._type === 'internalLink' && !md.reference?._ref) {
          errors.push(`internalLink annotation "${md._key}" in block "${blk._key || i}" is missing reference._ref.`);
        }
        markDefMap.set(md._key, md);
      }

      const usedMarkDefs = new Set();
      const seenSpanKeys = new Set();
      for (let s = 0; s < blk.children.length; s += 1) {
        const sp = blk.children[s];
        if (!sp || sp._type !== 'span') {
          errors.push(`Child ${s} of block "${blk._key || i}" must have _type: "span".`);
          continue;
        }
        if (!sp._key) {
          errors.push(`Span ${s} of block "${blk._key || i}" is missing _key.`);
        } else if (seenSpanKeys.has(sp._key)) {
          errors.push(`Duplicate span _key "${sp._key}" in block "${blk._key || i}".`);
        } else {
          seenSpanKeys.add(sp._key);
        }
        if (typeof sp.text !== 'string') {
          errors.push(`Span "${sp._key || s}" in block "${blk._key || i}" must have string text.`);
        }
        if (sp.marks !== undefined && !Array.isArray(sp.marks)) {
          errors.push(`Span "${sp._key || s}" marks must be an array.`);
        }
        for (const m of sp.marks ?? []) {
          if (ALLOWED_DECORATORS.has(m)) continue;
          if (!markDefMap.has(m)) {
            errors.push(`Span "${sp._key || s}" in block "${blk._key || i}" references unknown markDef "${m}".`);
          } else {
            usedMarkDefs.add(m);
          }
        }
      }

      for (const mkKey of markDefMap.keys()) {
        if (!usedMarkDefs.has(mkKey)) {
          warnings.push(`Orphaned markDef "${mkKey}" in block "${blk._key || i}" is not referenced by any span.`);
        }
      }
    } else if (blk._type === 'image') {
      imageCount += 1;
      validateImageObject(blk, `body[${i}]`, errors, warnings);
    } else if (blk._type === 'imageGallery') {
      const imgs = Array.isArray(blk.images) ? blk.images : [];
      if (imgs.length === 0) {
        errors.push(`imageGallery block "${blk._key || i}" must contain at least one image.`);
      }
      imgs.forEach((img, gIdx) => {
        imageCount += 1;
        validateImageObject(img, `body[${i}].images[${gIdx}]`, errors, warnings);
      });
    } else if (blk._type === 'code') {
      if (typeof blk.code !== 'string' || !blk.code.trim()) {
        errors.push(`code block "${blk._key || i}" must contain non-empty code string.`);
      }
    } else if (blk._type === 'callout') {
      if (Array.isArray(blk.body)) {
        const inner = validatePortableText(blk.body, { allowH1: false });
        errors.push(...inner.errors.map((e) => `callout(${blk._key || i}): ${e}`));
      } else if (typeof blk.body !== 'string' || !blk.body.trim()) {
        errors.push(`callout block "${blk._key || i}" must include a non-empty body.`);
      }
    }
  }

  const plainText = extractPlainText(blocks);
  const wordCount = plainText.trim() ? plainText.trim().split(/\s+/).length : 0;

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      blockCount: blocks.length,
      wordCount,
      readingTimeMinutes: Math.max(1, Math.ceil(wordCount / 220)),
      headings,
      imageCount,
    },
  };
}

export function validateImageObject(img, label, errors, warnings) {
  if (!img || typeof img !== 'object') {
    errors.push(`${label} must be an image object.`);
    return;
  }
  const ref = img.asset?._ref;
  if (!ref || typeof ref !== 'string') {
    errors.push(`${label} is missing asset._ref.`);
  } else if (ref.startsWith('/') || ref.startsWith('./') || ref.startsWith('../') || ref.startsWith('http://') || ref.startsWith('https://')) {
    errors.push(`${label}.asset._ref "${ref}" looks like a file path or URL; upload to Sanity Assets first.`);
  } else if (!/^image-[a-zA-Z0-9_-]+$/.test(ref)) {
    errors.push(`${label}.asset._ref "${ref}" is not a valid Sanity imageAsset ID.`);
  } else if (!SANITY_IMAGE_REF_REGEX.test(ref)) {
    warnings.push(`${label}.asset._ref "${ref}" does not match standard image-<hash>-<w>x<h>-<ext> pattern.`);
  }

  if (!img.alt || typeof img.alt !== 'string' || !img.alt.trim()) {
    errors.push(`${label} is missing accessibility alt text.`);
  } else if (img.alt.trim().length > 160) {
    warnings.push(`${label}.alt is ${img.alt.trim().length} characters; keep alt text concise (<= 125-160 chars).`);
  }
}

export function extractPlainText(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk._type === 'block' && Array.isArray(blk.children)) {
      parts.push(blk.children.map((c) => c?.text || '').join(''));
    } else if (blk._type === 'callout') {
      if (blk.title) parts.push(blk.title);
      if (Array.isArray(blk.body)) parts.push(extractPlainText(blk.body));
      else if (typeof blk.body === 'string') parts.push(blk.body);
    }
  }
  return parts.join('\n');
}

export function extractTableOfContents(blocks) {
  if (!Array.isArray(blocks)) return [];
  const toc = [];
  for (const blk of blocks) {
    if (blk?._type === 'block' && /^h[23]$/.test(blk.style || '')) {
      const heading = extractPlainText([blk]).trim();
      if (heading) {
        toc.push({
          level: Number(blk.style.slice(1)),
          title: heading,
          anchor: slugify(heading, 80),
        });
      }
    }
  }
  return toc;
}

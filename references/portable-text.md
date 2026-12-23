# Portable Text Specification & Authoring Guide

Sanity stores rich text as **Portable Text**: an ordered JSON array of typed block objects and custom content objects. Never store an entire multi-section article in a plain `text` or `string` field when the schema provides a Portable Text `array`.

## 1. Core Block Anatomy

Every entry in a Portable Text array **must** have a unique `_key` (alphanumeric/hyphen/underscore) and `_type`.

```json
{
  "_type": "block",
  "_key": "blk_intro_01",
  "style": "normal",
  "markDefs": [],
  "children": [
    {
      "_type": "span",
      "_key": "spn_intro_01",
      "text": "Zero-trust architectures verify every request.",
      "marks": []
    }
  ]
}
```

### Block Styles

- `"normal"`: Standard body paragraph.
- `"h2"`, `"h3"`, `"h4"`: Section and subsection headings. **Never use `"h1"` inside the article body** because the post's top-level `title` renders as the page `<h1>`.
- `"blockquote"`: Pull quotes, expert citations, or fallback callouts.

### Lists

Lists use standard `"_type": "block"` entries with `listItem` and `level` (never nested HTML arrays):

```json
{
  "_type": "block",
  "_key": "blk_list_01",
  "style": "normal",
  "listItem": "bullet",
  "level": 1,
  "markDefs": [],
  "children": [
    {
      "_type": "span",
      "_key": "spn_list_01",
      "text": "Enforce short-lived workload credentials.",
      "marks": []
    }
  ]
}
```

- `listItem`: `"bullet"` (unordered) or `"number"` (ordered).
- `level`: integer `>= 1` (`1` for top-level, `2` for nested items). Never set `level` when `listItem` is absent.

## 2. Spans, Decorators, and Annotations (`markDefs`)

### Decorators

Simple inline formatting names placed directly inside `span.marks`:

- `"strong"` (bold)
- `"em"` (italic)
- `"code"` (inline code)
- `"underline"`
- `"strike-through"`

### External Links & Internal References

Complex inline annotations store their data in the parent block's `markDefs` array and link via matching `_key`:

```json
{
  "_type": "block",
  "_key": "blk_link_01",
  "style": "normal",
  "markDefs": [
    {
      "_key": "lnk_certin",
      "_type": "link",
      "href": "https://www.cert-in.org.in/",
      "blank": true
    },
    {
      "_key": "ref_rel_01",
      "_type": "internalLink",
      "reference": {
        "_type": "reference",
        "_ref": "post-cloud-iam-guide"
      }
    }
  ],
  "children": [
    { "_type": "span", "_key": "s1", "text": "Follow ", "marks": [] },
    { "_type": "span", "_key": "s2", "text": "CERT-In guidelines", "marks": ["lnk_certin"] },
    { "_type": "span", "_key": "s3", "text": " alongside our ", "marks": [] },
    { "_type": "span", "_key": "s4", "text": "IAM hardening playbook", "marks": ["ref_rel_01"] },
    { "_type": "span", "_key": "s5", "text": ".", "marks": [] }
  ]
}
```

Security rule: only allow `https://`, `http://`, `mailto:`, or relative `/` URLs in `href`. Reject `javascript:` or `data:` links.

## 3. Custom Block Objects

### Image Block

Always reference an uploaded `sanity.imageAsset` `_id`—never a local file path or temporary URL:

```json
{
  "_type": "image",
  "_key": "img_arch_01",
  "asset": {
    "_type": "reference",
    "_ref": "image-a526b96131f4da2799071600492f8afbe4de62a3-1392x752-png"
  },
  "alt": "Layered zero-trust architecture across Indian financial cloud workloads",
  "caption": "Reference architecture for identity-aware segmentation across multi-cloud services."
}
```

### Code Block (`@sanity/code-input`)

```json
{
  "_type": "code",
  "_key": "code_01",
  "language": "typescript",
  "filename": "verify-token.ts",
  "code": "export function hasScope(scopes: string[], target: string) {\n  return scopes.includes(target);\n}",
  "highlightedLines": [2]
}
```

### Callout Block (`callout` in canonical schema)

```json
{
  "_type": "callout",
  "_key": "cal_01",
  "tone": "info",
  "title": "Compliance Note",
  "body": [
    {
      "_type": "block",
      "_key": "cal_blk_01",
      "style": "normal",
      "markDefs": [],
      "children": [
        { "_type": "span", "_key": "cal_spn_01", "text": "CERT-In requires reporting cyber incidents within 6 hours of detection.", "marks": [] }
      ]
    }
  ]
}
```

### Image Gallery Block (`imageGallery` in canonical schema)

```json
{
  "_type": "imageGallery",
  "_key": "gal_01",
  "layout": "grid",
  "caption": "Key stages of SOC telemetry correlation",
  "images": [
    {
      "_type": "image",
      "_key": "gal_img_01",
      "asset": { "_type": "reference", "_ref": "image-...-png" },
      "alt": "..."
    }
  ]
}
```

## 4. Validation Rules Checked by `portable-text.mjs`

1. Non-empty array with unique `_key` values across sibling blocks and spans.
2. Every `block` contains `children` (non-empty array of `span` objects) and `markDefs` array.
3. Every non-decorator entry in `span.marks` exists in the enclosing block's `markDefs`.
4. No orphaned `markDefs` (every `markDefs._key` is referenced by at least one span).
5. Heading hierarchy starts at `h2` and never skips levels (`h2 -> h4` without `h3` triggers a warning/error).
6. No `listItem` gaps or invalid `level < 1`.
7. Every `image` block contains a valid `asset._ref` matching `^image-[a-zA-Z0-9]+-\d+x\d+-[a-z0-9]+$` and non-empty `alt` text.

import {defineArrayMember, defineField, defineType} from 'sanity'

export const blogPostType = defineType({
  name: 'post',
  title: 'Blog Post',
  type: 'document',
  groups: [
    {name: 'content', title: 'Content', default: true},
    {name: 'taxonomy', title: 'Taxonomy & Attribution'},
    {name: 'seo', title: 'SEO & Social'},
  ],
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      group: 'content',
      validation: (rule) => rule.required().min(15).max(110),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      group: 'content',
      options: {
        source: 'title',
        maxLength: 96,
      },
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'excerpt',
      title: 'Excerpt',
      type: 'text',
      rows: 3,
      group: 'content',
      validation: (rule) => rule.max(350),
    }),
    defineField({
      name: 'mainImage',
      title: 'Main Image',
      type: 'image',
      group: 'content',
      options: {hotspot: true},
      fields: [
        defineField({
          name: 'alt',
          title: 'Alt Text',
          type: 'string',
          validation: (rule) => rule.required().max(160),
        }),
        defineField({
          name: 'caption',
          title: 'Caption',
          type: 'string',
        }),
      ],
    }),
    defineField({
      name: 'publishedAt',
      title: 'Published At',
      type: 'datetime',
      group: 'taxonomy',
    }),
    defineField({
      name: 'readingTime',
      title: 'Estimated Reading Time (minutes)',
      type: 'number',
      group: 'taxonomy',
      validation: (rule) => rule.min(1).integer(),
    }),
    defineField({
      name: 'author',
      title: 'Author',
      type: 'reference',
      group: 'taxonomy',
      to: [{type: 'author'}],
    }),
    defineField({
      name: 'categories',
      title: 'Categories',
      type: 'array',
      group: 'taxonomy',
      of: [defineArrayMember({type: 'reference', to: [{type: 'category'}]})],
    }),
    defineField({
      name: 'tags',
      title: 'Tags',
      type: 'array',
      group: 'taxonomy',
      of: [defineArrayMember({type: 'reference', to: [{type: 'tag'}]})],
    }),
    defineField({
      name: 'tableOfContents',
      title: 'Table of Contents',
      type: 'array',
      group: 'content',
      of: [
        defineArrayMember({
          name: 'tocItem',
          type: 'object',
          fields: [
            defineField({name: 'title', title: 'Heading', type: 'string', validation: (r) => r.required()}),
            defineField({name: 'anchor', title: 'Anchor', type: 'string', validation: (r) => r.required()}),
            defineField({name: 'level', title: 'Level', type: 'number', initialValue: 2}),
          ],
        }),
      ],
    }),
    defineField({
      name: 'body',
      title: 'Body',
      type: 'array',
      group: 'content',
      of: [
        defineArrayMember({
          type: 'block',
          styles: [
            {title: 'Normal', value: 'normal'},
            {title: 'H2', value: 'h2'},
            {title: 'H3', value: 'h3'},
            {title: 'H4', value: 'h4'},
            {title: 'Quote', value: 'blockquote'},
          ],
          marks: {
            decorators: [
              {title: 'Strong', value: 'strong'},
              {title: 'Emphasis', value: 'em'},
              {title: 'Code', value: 'code'},
              {title: 'Underline', value: 'underline'},
              {title: 'Strike', value: 'strike-through'},
            ],
            annotations: [
              {
                name: 'link',
                title: 'External Link',
                type: 'object',
                fields: [
                  defineField({name: 'href', title: 'URL', type: 'url', validation: (r) => r.required().uri({scheme: ['http', 'https', 'mailto']})}),
                  defineField({name: 'blank', title: 'Open in new tab', type: 'boolean', initialValue: true}),
                ],
              },
              {
                name: 'internalLink',
                title: 'Internal Reference',
                type: 'object',
                fields: [
                  defineField({
                    name: 'reference',
                    title: 'Target Document',
                    type: 'reference',
                    to: [{type: 'post'}],
                    validation: (r) => r.required(),
                  }),
                ],
              },
            ],
          },
        }),
        defineArrayMember({
          type: 'image',
          options: {hotspot: true},
          fields: [
            defineField({name: 'alt', title: 'Alt Text', type: 'string', validation: (r) => r.required()}),
            defineField({name: 'caption', title: 'Caption', type: 'string'}),
          ],
        }),
        // Requires @sanity/code-input registered in sanity.config.ts
        defineArrayMember({
          type: 'code',
          options: {
            withFilename: true,
            highlightedLines: true,
          },
        }),
        defineArrayMember({
          name: 'callout',
          title: 'Callout',
          type: 'object',
          fields: [
            defineField({
              name: 'tone',
              title: 'Tone',
              type: 'string',
              options: {list: ['info', 'tip', 'warning', 'danger']},
              initialValue: 'info',
            }),
            defineField({name: 'title', title: 'Title', type: 'string'}),
            defineField({
              name: 'body',
              title: 'Callout Body',
              type: 'array',
              of: [defineArrayMember({type: 'block'})],
            }),
          ],
        }),
        defineArrayMember({
          name: 'imageGallery',
          title: 'Image Gallery',
          type: 'object',
          fields: [
            defineField({
              name: 'layout',
              title: 'Layout',
              type: 'string',
              options: {list: ['grid', 'carousel', 'columns']},
              initialValue: 'grid',
            }),
            defineField({name: 'caption', title: 'Gallery Caption', type: 'string'}),
            defineField({
              name: 'images',
              title: 'Images',
              type: 'array',
              of: [
                defineArrayMember({
                  type: 'image',
                  options: {hotspot: true},
                  fields: [
                    defineField({name: 'alt', title: 'Alt Text', type: 'string', validation: (r) => r.required()}),
                    defineField({name: 'caption', title: 'Caption', type: 'string'}),
                  ],
                }),
              ],
              validation: (r) => r.min(2),
            }),
          ],
        }),
      ],
    }),
    defineField({
      name: 'faqs',
      title: 'FAQs',
      type: 'array',
      group: 'content',
      of: [
        defineArrayMember({
          name: 'faqItem',
          title: 'FAQ Item',
          type: 'object',
          fields: [
            defineField({name: 'question', title: 'Question', type: 'string', validation: (r) => r.required()}),
            defineField({name: 'answer', title: 'Answer', type: 'text', rows: 4, validation: (r) => r.required()}),
          ],
        }),
      ],
    }),
    defineField({
      name: 'references',
      title: 'References & Sources',
      type: 'array',
      group: 'content',
      of: [
        defineArrayMember({
          name: 'referenceItem',
          title: 'Reference',
          type: 'object',
          fields: [
            defineField({name: 'title', title: 'Title', type: 'string', validation: (r) => r.required()}),
            defineField({name: 'url', title: 'URL', type: 'url'}),
            defineField({name: 'publisher', title: 'Publisher / Organization', type: 'string'}),
          ],
        }),
      ],
    }),
    defineField({
      name: 'seo',
      title: 'SEO & Social Metadata',
      type: 'object',
      group: 'seo',
      fields: [
        defineField({name: 'metaTitle', title: 'Meta Title', type: 'string', validation: (r) => r.max(75)}),
        defineField({name: 'metaDescription', title: 'Meta Description', type: 'text', rows: 3, validation: (r) => r.max(180)}),
        defineField({name: 'primaryKeyword', title: 'Primary Keyword', type: 'string'}),
        defineField({name: 'keywords', title: 'Keywords', type: 'array', of: [defineArrayMember({type: 'string'})]}),
        defineField({name: 'ogTitle', title: 'Open Graph Title', type: 'string'}),
        defineField({name: 'ogDescription', title: 'Open Graph Description', type: 'text', rows: 2}),
        defineField({
          name: 'ogImage',
          title: 'Social Sharing Image',
          type: 'image',
          options: {hotspot: true},
          fields: [defineField({name: 'alt', title: 'Alt Text', type: 'string'})],
        }),
        defineField({name: 'canonicalUrl', title: 'Canonical URL', type: 'url'}),
        defineField({name: 'noIndex', title: 'Noindex', type: 'boolean', initialValue: false}),
      ],
    }),
  ],
  preview: {
    select: {
      title: 'title',
      author: 'author.name',
      media: 'mainImage',
    },
    prepare(selection) {
      return {
        ...selection,
        subtitle: selection.author ? `by ${selection.author}` : 'Draft post',
      }
    },
  },
})

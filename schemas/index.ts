import {authorType} from './author'
import {blogPostType} from './blog-post'
import {categoryType} from './category'
import {tagType} from './tag'

export {authorType, blogPostType, categoryType, tagType}

/**
 * Register in sanity.config.ts:
 *   import { codeInput } from '@sanity/code-input'
 *   import { schemaTypes } from './schemas'
 *   export default defineConfig({ ..., plugins: [codeInput()], schema: { types: schemaTypes } })
 */
export const schemaTypes = [blogPostType, authorType, categoryType, tagType]

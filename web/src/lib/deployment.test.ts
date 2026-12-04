import { expect, test } from 'vitest'
import { siteUrl } from './deployment'

test('the upload goes to the .site twin of the deployment', () => {
  expect(siteUrl('https://amiable-magpie-936.convex.cloud')).toBe('https://amiable-magpie-936.convex.site')
  expect(siteUrl('https://loyal-bison-279.convex.cloud/')).toBe('https://loyal-bison-279.convex.site')
  expect(siteUrl('http://127.0.0.1:3210')).toBe('http://127.0.0.1:3210')
})

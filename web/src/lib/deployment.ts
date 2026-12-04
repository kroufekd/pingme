// Where the web talks to. pingme runs on its own Convex project, so the host's VITE_CONVEX_URL is
// ignored on purpose; VITE_PINGME_CONVEX_URL points a local build or a self-hosted copy elsewhere.

export const CONVEX_URL: string =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_PINGME_CONVEX_URL) ||
  'https://amiable-magpie-936.convex.cloud'

/** HTTP actions (the file upload) live on the .convex.site twin of the deployment URL. */
export function siteUrl(convexUrl: string): string {
  return convexUrl.replace(/\/+$/, '').replace(/\.convex\.cloud$/, '.convex.site')
}

export const SITE_URL = siteUrl(CONVEX_URL)

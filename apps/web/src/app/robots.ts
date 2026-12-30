import type { MetadataRoute } from "next";

const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

/**
 * Crawl policy for the public marketing surface. App routes stay out: they
 * are session-dependent, and the root layout already marks every page
 * noindex unless a public page opts back in.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/pricing", "/trust"],
        disallow: ["/orgs", "/api", "/admin", "/book", "/e", "/r", "/accept-invite", "/sign-in", "/sign-up", "/forgot-password", "/reset-password", "/legal"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  };
}

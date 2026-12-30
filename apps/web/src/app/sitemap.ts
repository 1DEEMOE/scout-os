import type { MetadataRoute } from "next";

const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

/**
 * Public, indexable routes only. Legal pages are drafts pending counsel
 * (they carry their own noindex) and stay out until they are final.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: `${base}/`, lastModified: now, changeFrequency: "monthly", priority: 1 },
    { url: `${base}/pricing`, lastModified: now, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/trust`, lastModified: now, changeFrequency: "monthly", priority: 0.5 },
  ];
}

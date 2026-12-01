import type { MetadataRoute } from "next";
import { BRAND } from "@/brand";

/** Lets people add Nodwright to a phone's home screen. Nothing to install from a store. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND.name,
    short_name: BRAND.wordmark,
    description: BRAND.promise,
    start_url: "/orgs",
    scope: "/",
    display: "standalone",
    background_color: BRAND.colors.paper,
    theme_color: BRAND.colors.emerald,
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

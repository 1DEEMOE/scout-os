import { BRAND } from "@/brand";

export function GET(_req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  return ctx.params.then(({ orgId }) =>
    Response.json({
      name: "Crew",
      short_name: "Crew",
      description: "Today's jobs for the crew.",
      start_url: `/orgs/${orgId}/crew`,
      scope: `/orgs/${orgId}/crew`,
      display: "standalone",
      background_color: BRAND.colors.paper,
      theme_color: BRAND.colors.emerald,
      icons: [
        { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    }),
  );
}

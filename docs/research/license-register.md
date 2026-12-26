# License Register

All direct dependencies as pinned in package.json, with licenses from `npm view <pkg>@<version> license` (2026-11-03). Every one permits commercial SaaS use.

| Package | Version | License | Use |
|---|---|---|---|
| @anthropic-ai/sdk | 1.4.0 | Apache-2.0 | Model provider (router) |
| @eslint/js | 10.0.1 | MIT | Lint |
| @googleapis/gmail | 22.0.2 | Apache-2.0 | Gmail adapter |
| @hubspot/api-client | 14.1.3 | ISC | HubSpot adapter |
| @opentelemetry/api | 1.9.1 | Apache-2.0 | Tracing (pinned 1.9.1 by workspace override) |
| @opentelemetry/sdk-node | 0.220.0 | Apache-2.0 | Optional OTel SDK (no-op without a collector endpoint). Smallest 0.2xx release that clears the high advisories flagged by `pnpm audit`: GHSA-q7rr-3cgh-j5r3 (`sdk-node` and `exporter-prometheus` ≥ 0.217.0) and GHSA-45rx-2jwx-cxfr (`propagator-jaeger` ≥ 2.9.0, first brought in together by sdk-node 0.220.0). Peer range stays `@opentelemetry/api` ≥1.3 <1.10, so the 1.9.1 override stays. |
| @playwright/test | 1.64.1 | Apache-2.0 | Browser tests |
| @tailwindcss/postcss | 4.3.4 | MIT | Tailwind build |
| @trpc/client | 11.24.0 | MIT | Browser API client |
| @trpc/server | 11.24.0 | MIT | API layer |
| @types/node | 26.6.6 | MIT | Types |
| @types/pg | 8.23.1 | MIT | Types |
| @types/react | 19.3.0 | MIT | Types |
| @vercel/otel | 2.2.1 | MIT | OpenTelemetry registration in Next.js |
| better-auth | 1.7.16 | MIT | Authentication (ADR-003) |
| drizzle-orm | 0.45.4 | Apache-2.0 | Database access |
| eslint | 10.14.0 | MIT | Lint |
| google-auth-library | 11.3.3 | Apache-2.0 | Google OAuth |
| next | 16.4.5 | MIT | Web app (App Router) |
| pg | 8.23.1 | MIT | Postgres driver |
| pg-boss | 12.38.0 | MIT | Durable job queue (ADR-001) |
| pino | 10.4.0 | MIT | Structured logs |
| react | 19.3.1 | MIT | UI |
| react-dom | 19.3.1 | MIT | UI |
| stripe | 23.1.0 | MIT | Stripe Invoicing adapter and platform billing |
| superjson | 2.2.6 | MIT | API serialization (dates) |
| tailwindcss | 4.3.4 | MIT | Styling |
| tsx | 4.23.15 | MIT | Runs migrations, worker and scripts |
| typescript | 6.0.3 | Apache-2.0 | Language (6.x: typescript-eslint does not support 7 yet) |
| typescript-eslint | 8.72.1 | MIT | Lint |
| vitest | 5.1.0 | MIT | Unit and integration tests |
| zod | 4.6.7 | MIT | Validation and tool schemas |
| PostgreSQL | 16 | PostgreSQL License | Database. Local image: `postgres:16` (`docker-compose.yml`) |
| Redis | 7.2.4 | BSD-3-Clause | Local-only Redis (`redis:7.2.4-alpine`). The app does not link it. Floating `redis:7` is not used: 7.4+ is RSALv2/SSPL. |

## Transitive licenses that need a note

From `pnpm licenses list --prod`. Everything else is MIT, ISC, Apache-2.0, BSD, 0BSD or Unlicense.

| Package | License | Comes from | Assessment |
|---|---|---|---|
| @img/sharp-libvips-* | LGPL-3.0-or-later | Next.js image optimizer (optional) | Dynamically linked and unmodified; LGPL allows this. We serve no images through it today. See ip-flags #7. |
| lightningcss | MPL-2.0 | Tailwind CSS build | Build tool, unmodified; MPL is file-level and applies only to modifications. |
| caniuse-lite | CC-BY-4.0 | Build tooling (browser data) | Data used at build time; attribution requirement only. |

## Not planned yet

| Package | License | Note |
|---|---|---|
| @temporalio/client | MIT | Rejected for the MVP (ADR-001); upgrade path. |

## Excluded or restricted

| Item | License | Decision |
|---|---|---|
| Bops (OrgoAI/bops) | FSL-1.1-ALv2 | **No code, assets, prompts or branding used.** We build a competing product, which the license forbids. Research used public behavior only. |
| n8n | Sustainable Use License | Not a dependency. Do not embed or resell. |

## Lead intelligence (Session 6)

The customer-facing name at the time of this section was later dropped. See ip-flags #1. No product-name dependency was added then.

No new dependencies were added. The CSV reader (`packages/core/src/scout/csv.ts`) and distance function are written in-house. Data source: NOAA Storm Prediction Center local storm reports — US government work, public domain in the US (see ip-flags #9).

## Platform email (2026-11-05)

| Name | Version | License | Use |
|---|---|---|---|
| nodemailer | 10.2.1 | MIT-0 | Platform email over SMTP (password resets, invitations) |
| @types/nodemailer | 8.0.2 | MIT | Type definitions (dev only) |

## Chat-first UI (2026-11-06)

| Name | Version | License | Use |
|---|---|---|---|
| Outfit (brand kit `apps/web/src/fonts/Outfit.ttf`) | variable, files from the Nodwright brand kit | OFL-1.1 (`apps/web/src/fonts/OFL.txt`) | Interface typeface. Not an npm package. |
| @fontsource-variable/schibsted-grotesk | 5.3.0 | OFL-1.1 (font), MIT (package) | Removed from the web app and from package.json when Outfit replaced it. |
| @axe-core/playwright | 4.14.0 | MPL-2.0 | Accessibility checks in e2e tests only (dev dependency, not shipped) |

## Website research fallback (2026-12-26)

No new dependencies. Firecrawl is called over its REST API with Node's built-in `fetch`.

| Item | License / terms | Decision |
|---|---|---|
| Firecrawl API (api.firecrawl.dev) | Commercial service, Firecrawl terms of service | Optional, off by default (`WOS_RESEARCH_FETCHER`). Terms and data retention to be reviewed by the owner before it is turned on. See docs/design/research-firecrawl-adr.md. |
| firecrawl-mcp-server | MIT | Not used by the product. It is a tool for AI assistants, not a backend dependency. |
| Firecrawl (self-hosted engine) | AGPL-3.0 | Not used. Self-hosting needs a license review first. |
## Business map search (2026-12-26)

No new dependencies.

| Item | License / terms | Decision |
|---|---|---|
| Firecrawl Alexandria `firecrawl-maps` listings | Not stated by Firecrawl; listings carry Google Maps place ids | **Gated.** Registry status `needs_policy_review` (`firecrawl_maps`): refused in live mode until a terms review. Replaces the earlier owner override (2026-12-26). See ip-flags #14. |
| Apify Actor `compass/crawler-google-places` (via Apify REST API) | Apify platform terms; Actor pricing from $1.50 per 1,000 places; Google Maps terms apply to the data | **Gated.** Registry status `needs_policy_review` (`apify_google_places`). No SDK dependency (built-in `fetch`). Paid personal-data add-ons never requested. See docs/plans/acquisition-audit-2026-12-26.md §6. |

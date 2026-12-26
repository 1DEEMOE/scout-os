# ADR: Firecrawl as an optional fallback for website research

Status: proposed (draft PR). Date: 2026-12-26. Owner decision: build into Nodwright, assume the Firecrawl free plan (1,000 credits a month).

## Context

The research engine (`packages/core/src/discovery/research.ts`) reads a business's own website to find quoted evidence for a lead. It fetches pages directly (`research-fetch.ts`) and reads the HTML it gets back. Many small-business sites build their content with JavaScript, so the direct fetch gets an empty shell and the engine finds nothing.

Firecrawl (firecrawl.dev) renders a page in a browser and returns the HTML. It has an MCP server (`firecrawl/firecrawl-mcp-server`), but that is a tool for AI assistants such as Claude Desktop, not something a backend runs. The product calls Firecrawl's REST API (`POST https://api.firecrawl.dev/v2/scrape`) directly with `fetch`. No new npm dependency.

## Decision

Add `withFirecrawlFallback` (`packages/core/src/discovery/research-firecrawl.ts`). It wraps the existing direct fetcher:

1. Every page is fetched directly first, under all existing guards (https, same site, robots.txt, public addresses, size caps, per-host spacing).
2. Only a 200 HTML page with under 400 readable characters is sent to Firecrawl.
3. Firecrawl's HTML goes through the same extraction, hidden-text stripping, injection flagging and verbatim-quote checks.

Off by default. `researchDepsFromEnv` turns it on only with `WOS_RESEARCH_FETCHER=firecrawl_fallback` and `WOS_FIRECRAWL_API_KEY`.

## Guardrails

- robots.txt is always read directly, and a disallowed page is never fetched by anyone.
- A site that refuses us (403, 429, 5xx) is not retried through Firecrawl. Proxy is `basic`, never `enhanced` (anti-bot). No CAPTCHA or login handling.
- A Firecrawl result that ended on another site or another page (redirect, script navigation) is discarded.
- Only the public URL is sent. No tenant data, prospect data or model output goes to Firecrawl.
- The API key is used only in the Authorization header. It is not logged, stored or returned.
- Cost: `WOS_FIRECRAWL_DAILY_PAGE_CAP` (default 30 pages a day, about the free plan's 1,000 a month). A 402 (out of credits) turns Firecrawl off until the next UTC day. The counter is per process and resets on restart; Firecrawl's own plan limit is the hard stop. Any Firecrawl failure keeps the direct page, so research never gets worse than today.

## Not done here

- The research engine has no runtime caller yet: `discovery_research_tasks` are queued but nothing in `apps/web/worker.ts` runs them. This change prepares the fetcher; wiring a research job into the worker is a separate change, and the worker is suspended.
- `ResearchResult.costUsd` still reports model cost only. Firecrawl pages are counted in `deps.firecrawl` stats. On the free plan they cost $0.
- Vendor terms: Firecrawl's terms of service and data retention (pages are cached for 2 days by default; zero data retention needs a request to Firecrawl) need owner review before turning this on. See ip-flags.

## Alternatives

- Headless browser in our own worker (Playwright): no vendor, but heavy on a small Render instance and a larger attack surface. Revisit if volume grows.
- Self-hosted Firecrawl: AGPL-3.0. Running it as a separate unmodified service is likely fine, but needs a license review first. Not chosen.

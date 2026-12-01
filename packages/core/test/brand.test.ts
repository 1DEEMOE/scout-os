import { describe, expect, it } from "vitest";
import { DEFAULT_CATALOG } from "../src/billing/plans";
import { LEAD_FINDER_LABEL, PRO_PLAN_LABEL, PRODUCT_NAME, PRODUCT_TAGLINE, PRODUCT_WORDMARK, brandEmailHtml } from "../src/brand";

describe("public brand", () => {
  it("names the product Nodwright and keeps the plan id", () => {
    expect(PRODUCT_NAME).toBe("Nodwright");
    expect(PRODUCT_WORDMARK).toBe("nodwright");
    expect(PRODUCT_TAGLINE).toBe("AI does the work. You give the nod.");
    expect(LEAD_FINDER_LABEL).toBe("Lead Finder");
    expect(PRO_PLAN_LABEL).toBe("Pro");
    expect(DEFAULT_CATALOG.find((p) => p.id === "scout_pro")?.label).toBe("Pro");
  });

  it("email HTML uses the light lockup and does not set lime as text", () => {
    const html = brandEmailHtml("Hello\nhttps://example.test/reset", "https://app.example.test");
    expect(html).toContain("https://app.example.test/brand/logo-horizontal-light.png");
    expect(html).toContain("alt=\"nodwright\"");
    expect(html).toContain(PRODUCT_TAGLINE);
    expect(html).toContain("Hello<br>https://example.test/reset");
    expect(html).not.toMatch(/color:\s*#b6f03c/i);
    expect(brandEmailHtml("Hi", "javascript:alert(1)")).not.toContain("javascript:");
    expect(brandEmailHtml("<b>x</b>")).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});

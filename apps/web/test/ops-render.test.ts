import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { OpsBoard, OpsSkeleton } from "../src/ops/board";
import { OpsChrome } from "../src/ops/chrome";
import { CustomerRequest, customerCopy } from "../src/ops/customer";
import { emptySampleSnapshot, sampleSnapshot } from "../src/ops/sample";
import type { OpsShellData } from "../src/ops/nav";

const shell: OpsShellData = {
  orgId: "sample",
  orgName: "Sample Glass Co",
  role: "owner",
  isManager: true,
  isViewer: false,
  waiting: 2,
  orgs: [{ orgId: "sample", name: "Sample Glass Co", role: "owner" }],
  user: { name: "Sample Owner", email: "owner@sample.invalid" },
  isPlatformAdmin: false,
  live: false,
};

describe("ops render", () => {
  it("renders the overview with a sample banner, one heading, and no invented collected total", () => {
    const html = renderToStaticMarkup(createElement(OpsBoard, { snapshot: sampleSnapshot() }));
    expect(html).toContain("Sample.");
    expect(html).toContain("invented");
    expect(html.match(/<h1/g)?.length).toBe(1);
    expect(html).toContain("Missed calls");
    expect(html).toContain("Not listed yet");
    expect(html).toContain("no collected total");
    expect(html).toContain("Example prices");
    expect(html).toContain("MOCK invoices");
    expect(html).toContain("DEMO sample");
    expect(html).not.toContain("purple");
  });

  it("renders an empty shop without a fake rating or a zero missed-call count", () => {
    const html = renderToStaticMarkup(createElement(OpsBoard, { snapshot: emptySampleSnapshot() }));
    expect(html).toContain("clear right now.");
    expect(html).toContain("No review source is connected.");
    expect(html).toContain("Not listed yet");
  });

  it("exposes the shell landmarks, search, and the shop nav", () => {
    const html = renderToStaticMarkup(createElement(OpsChrome, { data: shell, path: "/ops-preview", banners: null, children: createElement("p", null, "Body") }));
    expect(html).toContain("sticky top-0 h-screen");
    expect(html).toContain("Skip to content");
    expect(html).toContain('aria-label="Workspace"');
    expect(html).toContain('aria-label="Search"');
    expect(html).toContain('aria-keyshortcuts="Control+K Meta+K"');
    expect(html).toContain("Ask Nodwright");
    expect(html).toContain("Approvals, 2 waiting");
    for (const label of ["Overview", "Inbox", "Schedule", "Jobs", "Customers", "Estimates &amp; invoices", "Claims", "Reviews", "AI Receptionist", "Reports", "Tasks", "Notifications"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("Body");
  });

  it("names the loading state without numbers", () => {
    const html = renderToStaticMarkup(createElement(OpsSkeleton));
    expect(html).toContain("Loading the overview");
    expect(html).not.toMatch(/\$\d/);
  });

  it("states the next step for each customer page, and that nothing is charged or filed", () => {
    for (const kind of ["booking", "estimate", "claim", "review", "message"] as const) {
      const copy = customerCopy(kind, "Sample Glass Co");
      const html = renderToStaticMarkup(createElement(CustomerRequest, { kind, business: "Sample Glass Co", sample: true, children: "Form" }));
      expect(html).toContain(copy.title);
      expect(html).toContain("Sample.");
      expect(copy.steps).toHaveLength(3);
      expect(html.toLowerCase()).not.toContain("error 400");
    }
    expect(customerCopy("estimate", "Sample Glass Co").trust).toMatch(/not collected/i);
    expect(customerCopy("claim", "Sample Glass Co").trust).toMatch(/does not submit claims/i);
    expect(customerCopy("review", "Sample Glass Co").trust).toMatch(/not a posted review/i);
    expect(customerCopy("booking", "Sample Glass Co").lede).toMatch(/does not charge/i);
  });
});

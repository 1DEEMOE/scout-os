import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as {
  orgId: string;
  scoutOrgId: string;
  emailTaskId: string;
  password: string;
};

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try {
      await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 });
      return;
    } catch (err) {
      if (attempt >= 4) throw err;
      await page.waitForTimeout(11_000);
    }
  }
}

test("claim packet and review desk: flags, zip, and a draft that is not posted", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signIn(page);

  await page.goto(`/orgs/${seed.orgId}/settings`);
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  const features = page.locator("li").filter({ hasText: "Proof-of-work claim packets" });
  await features.getByRole("button", { name: "Turn on" }).click();
  await expect(features.getByText("On", { exact: true })).toBeVisible();
  const reviewsFlag = page.locator("li").filter({ hasText: "Review requests and replies" });
  await reviewsFlag.getByRole("button", { name: "Turn on" }).click();
  await expect(reviewsFlag.getByText("On", { exact: true })).toBeVisible();

  await page.goto(`/orgs/${seed.orgId}/tasks/${seed.emailTaskId}`);
  await page.getByRole("button", { name: "Add demo photo" }).click();
  await expect(page.getByText("Chain intact")).toBeVisible();
  await page.getByLabel("VIN").fill("1HGCM82633A004352");
  await page.getByLabel("Glass part").fill("windshield");
  await page.getByRole("button", { name: "Save claim details" }).click();
  await expect(page.getByText("Done.")).toBeVisible();

  const zip = await page.request.get(`/api/orgs/${seed.orgId}/jobs/${seed.emailTaskId}/claim-packet/zip`);
  expect(zip.status()).toBe(200);
  expect(zip.headers()["content-type"]).toContain("zip");
  const bytes = Buffer.from(await zip.body());
  expect(bytes.subarray(0, 2).toString()).toBe("PK");
  expect(bytes.toString("utf8")).toContain("1HGCM82633A004352");
  const verified = await page.request.post(`/api/orgs/${seed.orgId}/jobs/${seed.emailTaskId}/claim-packet/verify`, {
    headers: { "content-type": "application/zip" },
    data: bytes,
  });
  expect(verified.status()).toBe(200);
  expect(await verified.json()).toMatchObject({ hashesMatch: true });

  await page.goto(`/orgs/${seed.orgId}/reviews`);
  await expect(page.getByRole("heading", { level: 1, name: "Reviews" })).toBeVisible();
  await page.getByLabel("https link").fill("https://reviews.example/e2e");
  await page.getByRole("button", { name: "Save review link" }).click();
  await expect(page.getByText("https://reviews.example/e2e").first()).toBeVisible();
  await page.getByLabel("Customer name").fill("Rae Customer");
  await page.getByLabel("Email").fill("rae@example.test");
  await page.getByRole("button", { name: "Record finished, paid job" }).click();
  await expect(page.getByText("Rae Customer")).toBeVisible();

  await page.getByLabel("Review text").fill("Careful with the glass, on time.");
  await page.getByRole("button", { name: "Save review and draft a reply" }).click();
  await expect(page.getByText("Needs your OK")).toBeVisible();
  await page.getByRole("button", { name: "Approve reply" }).click();
  await expect(page.getByText("Nodwright did not post it.")).toBeVisible();
  await expect(page.getByText("MOCK").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("agent booking discovery stays pending until auto-confirm", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.goto(`/orgs/${seed.scoutOrgId}/settings`);
  const flag = page.locator("li").filter({ hasText: "Bookable by AI agents" });
  await flag.getByRole("button", { name: "Turn on" }).click();
  await expect(flag.getByText("On", { exact: true })).toBeVisible();

  await page.goto(`/orgs/${seed.scoutOrgId}/settings/front-desk`);
  await page.getByLabel("Name customers see").fill("Scout Roofing Desk");
  await page.getByRole("button", { name: "Create booking link" }).click();
  const code = page.locator("code").filter({ hasText: "/book/" });
  await expect(code).toBeVisible();
  const link = (await code.textContent())!.trim();
  const token = link.split("/book/")[1]!;
  await page.getByRole("button", { name: "I've saved this link" }).click();

  const tomorrow = new Date(Date.now() + 86_400_000);
  const ymd = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  await page.getByLabel("Date").fill(ymd);
  await page.getByLabel("People").fill("2");
  await page.getByRole("button", { name: "Add time slots" }).click();
  await expect(page.getByText("Added 1 slot.")).toBeVisible();

  const openapi = await page.request.get(`/api/agent-book/${token}/openapi.json`);
  expect(openapi.status()).toBe(200);
  const spec = await openapi.json();
  expect(spec.openapi).toBe("3.0.3");
  expect(JSON.stringify(spec.paths)).toContain("request_booking");
  const llms = await page.request.get(`/api/agent-book/${token}/llms.txt`);
  expect(await llms.text()).toContain("Scout Roofing Desk");
  const mcp = await page.request.get(`/api/agent-book/${token}/mcp.json`);
  expect(await mcp.json()).toMatchObject({ live: false });

  const services = await page.request.get(`/api/agent-book/${token}/services`);
  const catalog = await services.json();
  expect(catalog.bookingPolicy).toBe("pending_approval");
  expect(JSON.stringify(catalog)).not.toContain("@");
  const availability = await page.request.get(`/api/agent-book/${token}/availability`);
  const slotId = (await availability.json()).slots[0].id as string;

  const pending = await page.request.post(`/api/agent-book/${token}/bookings`, {
    headers: { "content-type": "application/json", "idempotency-key": "e2e-agent-0001" },
    data: {
      slotId,
      agentName: "E2E Assistant",
      agentProvider: "Playwright",
      disclosureAck: true,
      customerName: "Casey",
      customerEmail: "casey@example.test",
    },
  });
  expect(pending.status()).toBe(202);
  const pendingBody = await pending.json();
  expect(pendingBody).toMatchObject({ status: "pending_approval", approvalRequired: true });
  const replay = await page.request.post(`/api/agent-book/${token}/bookings`, {
    headers: { "content-type": "application/json", "idempotency-key": "e2e-agent-0001" },
    data: {
      slotId,
      agentName: "E2E Assistant",
      disclosureAck: true,
      customerName: "Casey",
      customerEmail: "casey@example.test",
    },
  });
  expect((await replay.json()).bookingId).toBe(pendingBody.bookingId);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Confirm agent bookings automatically" }).click();
  await expect(page.getByText("Automatic confirmation is on")).toBeVisible();
  const confirmed = await page.request.post(`/api/agent-book/${token}/bookings`, {
    headers: { "content-type": "application/json", "idempotency-key": "e2e-agent-0002" },
    data: {
      slotId,
      agentName: "E2E Assistant",
      disclosureAck: true,
      customerName: "Drew",
      customerEmail: "drew@example.test",
    },
  });
  expect(confirmed.status()).toBe(202);
  expect(await confirmed.json()).toMatchObject({ status: "confirmed", approvalRequired: false });
});

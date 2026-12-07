import { writeFileSync } from "node:fs";
import path from "node:path";
import { proposeStrategy } from "../../../packages/core/src/discovery";

/** G6 multi-industry probe: runs the REAL strategy engine over ten plain-English descriptions and records what it understood. No database, no network, no providers. */
const LABELS = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bakery", "hair_salon", "nail_salon", "beauty_salon", "day_spa", "property_management_company", "commercial_real_estate", "office_building", "apartment_building", "hotel", "church", "school", "hospital", "gym", "restaurant", "auto_repair", "trucking_company", "construction_company", "corporate_office"]);
const territory = { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 };
const CASES: [string, string][] = [
  ["auto_glass", "I own a mobile windshield replacement company in Atlanta. I want more commercial customers and fleet accounts."],
  ["commercial_cleaning", "We run a commercial cleaning and janitorial company in Atlanta. We want recurring contracts with offices and property managers."],
  ["salon", "I own a hair salon in Atlanta. I want more returning clients, rebooking and referral partners."],
  ["automotive_repair", "We are an automotive repair and collision shop in Atlanta looking for fleet customers."],
  ["landscaping", "Commercial landscaping and grounds maintenance company in Atlanta wanting property management contracts."],
  ["roofing", "Roofing contractor in Atlanta, residential and commercial, storm repair."],
  ["hvac", "Commercial HVAC service company in Atlanta wanting maintenance contracts."],
  ["plumbing", "Plumbing and drain company in Atlanta."],
  ["professional_services", "Small accounting and bookkeeping firm in Atlanta wanting more small business clients."],
  ["custom", "We make handmade furniture and sell to interior designers."],
];
const rows = CASES.map(([id, description]) => {
  const s = proposeStrategy({ description, territory, taxonomy: { labels: LABELS, source: "official_csv", release: "probe" } });
  return { case: id, industryRecognised: s.industryId, model: s.model, understanding: s.understanding, needsClarification: s.needsClarification, objectives: s.objectives, categories: s.categories.map((c) => ({ id: c.id, label: c.label, group: c.group, relationship: c.relationship, matchedLabels: (c as { labels?: string[] }).labels ?? null })), sources: s.sources, exclusions: s.exclusions.slice(0, 3), researchRequirements: s.researchRequirements.slice(0, 3) };
});
const out = path.resolve(import.meta.dirname, "../../../docs/apex/evidence/multi-industry/strategy-probe.json");
writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), note: "Real strategy engine, synthetic descriptions, fixed territory. Shows what the engine understands; it does not show that discovery, research or outreach would work for the industry.", rows }, null, 1));
for (const r of rows) console.log(r.case.padEnd(22), "industry:", String(r.industryRecognised).padEnd(20), "model:", String(r.model).padEnd(22), "categories:", r.categories.length, r.needsClarification.length ? "| clarify: " + r.needsClarification[0] : "");

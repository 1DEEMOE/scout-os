import type { EvidenceKind, GeoPoint } from "../types";

/**
 * Evaluation dataset v1. SYNTHETIC, written from industry knowledge BEFORE any Wave 2A matcher change, then frozen (see docs/apex/80).
 * Honest limits: one author (the implementing agent) wrote records and labels, so this is NOT independent labeling. It is meant to be relabeled
 * and extended by a person who did not write the matcher. Every record is an invented notice; no real organization or person is represented.
 * Splits: records with index % 3 === 2 are "heldout" and were not examined while improving the matcher.
 */
/** Changelog: v1.0 frozen before Wave 2A matcher changes. v1.1 corrected one label (auto_glass-06), see its note. v1.2 gave the two syndicated-duplicate pairs a shared organization label (they differed only because of how the dataset was built; real copies share one). */
export const EVAL_VERSION = "1.2";
export const EVAL_NOW = "2026-12-09T12:00:00.000Z";

export type NegativeKind = "seller_not_buyer" | "educational" | "wrong_term_usage" | "expired" | "duplicate_syndicated" | "unsupported_geography" | "unverified_consumer" | "misleading_description" | "wrong_service" | "generic_overlap" | "missing_qualification" | "stale" | "wrong_customer_type" | "context_not_demand";
export type Intent = "buying" | "selling" | "informational";
export interface EvalRecord {
  id: string; split: "dev" | "heldout"; supplierId: string; kind: EvidenceKind; sourceId: string;
  title: string; service: string; excerpt: string; org: string | null; individual?: boolean;
  where: "near" | "mid" | "far" | "unknown"; publishedDaysAgo: number; expiresInDays: number | null; quals?: string[]; commercial: boolean; verified: boolean;
  /** Ground truth: should this appear in the supplier's results at all? */
  relevant: boolean; grade: 0 | 1 | 2 | 3; negative?: NegativeKind; intent: Intent; note: string;
}
export interface EvalSupplier { id: string; label: string; supplyText: string; center: GeoPoint; request: string; pack: boolean }

const ROSWELL: GeoPoint = { lat: 34.0232, lon: -84.3616 };
const ATL: GeoPoint = { lat: 33.749, lon: -84.388 };
export const EVAL_SUPPLIERS: EvalSupplier[] = [
  { id: "auto_glass", label: "Ascend-style auto glass (Roswell, 25 mi)", supplyText: "We do windshield replacement, rock chip repair and door glass for drivers and fleets within 25 miles of Roswell, GA. Mobile service.", center: ROSWELL, request: "Find customers looking for my services within 25 miles of Roswell, GA", pack: true },
  { id: "roofing", label: "Roofing", supplyText: "We are a roofing company doing roof repair and roof replacement for homeowners and property managers within 30 miles of Atlanta, GA.", center: ATL, request: "Find customers looking for my services within 30 miles of Atlanta, GA", pack: true },
  { id: "hvac", label: "Commercial HVAC", supplyText: "We provide commercial HVAC maintenance and HVAC repair for offices and commercial buildings within 30 miles of Atlanta, GA.", center: ATL, request: "Find customers looking for my services within 30 miles of Atlanta, GA", pack: true },
  { id: "cleaning", label: "Commercial cleaning", supplyText: "We are a commercial cleaning company offering janitorial services and floor care to offices and medical buildings within 30 miles of Atlanta, GA.", center: ATL, request: "Find customers looking for my services within 30 miles of Atlanta, GA", pack: true },
  { id: "tax_individual", label: "Individual tax preparation", supplyText: "We prepare individual tax returns for individuals and families within 40 miles of Atlanta, GA. We don't do bookkeeping.", center: ATL, request: "Find customers looking for my services within 40 miles of Atlanta, GA", pack: true },
  { id: "bookkeeping", label: "Small-business bookkeeping and accounting", supplyText: "We are a bookkeeping and accounting firm for small businesses and nonprofits within 40 miles of Atlanta, GA. We don't do tax attorney work.", center: ATL, request: "Find customers looking for my services within 40 miles of Atlanta, GA", pack: true },
  { id: "landscaping", label: "Commercial landscaping", supplyText: "We are a landscaping company doing lawn maintenance and landscape installation for commercial properties and HOAs within 30 miles of Atlanta, GA. We don't do tree removal.", center: ATL, request: "Find customers looking for my services within 30 miles of Atlanta, GA", pack: true },
  { id: "auto_repair", label: "Fleet auto repair", supplyText: "We are an auto repair shop doing fleet maintenance, brake repair and oil changes for fleets and commercial vehicles within 30 miles of Atlanta, GA.", center: ATL, request: "Find customers looking for my services within 30 miles of Atlanta, GA", pack: true },
  { id: "pressure_washing", label: "Custom industry: commercial pressure washing", supplyText: "We do commercial pressure washing and graffiti removal for property managers and businesses within 30 miles of Atlanta, GA.", center: ATL, request: "Find customers looking for my services within 30 miles of Atlanta, GA", pack: false },
];

type Row = [relevant: boolean, grade: 0 | 1 | 2 | 3, kind: EvidenceKind, title: string, service: string, excerpt: string, opts?: Partial<{ org: string | null; where: EvalRecord["where"]; pub: number; exp: number | null; quals: string[]; commercial: boolean; verified: boolean; negative: NegativeKind; intent: Intent; individual: boolean; note: string }>];
const SRC: Partial<Record<EvidenceKind, string>> = { public_service_request: "fixture_public_requests", procurement_notice: "fixture_procurement", new_business_record: "fixture_registry", business_listing: "fixture_registry", quote_request: "fixture_first_party" };

function build(supplierId: string, rows: Row[], startIndex: number): EvalRecord[] {
  return rows.map(([relevant, grade, kind, title, service, excerpt, o = {}], i) => {
    const n = startIndex + i;
    const tierDirect = kind === "public_service_request" || kind === "procurement_notice" || kind === "quote_request";
    return {
      id: `${supplierId}-${String(i + 1).padStart(2, "0")}`, split: n % 3 === 2 ? "heldout" : "dev", supplierId, kind, sourceId: SRC[kind] ?? "fixture_registry", title, service, excerpt,
      org: o.org === undefined ? `${title.split(/[:,-]/)[0]!.trim().slice(0, 40)} Org ${n}` : o.org, individual: o.individual, where: o.where ?? "near", publishedDaysAgo: o.pub ?? 4, expiresInDays: o.exp === undefined ? (tierDirect ? 30 : null) : o.exp,
      quals: o.quals, commercial: o.commercial ?? true, verified: o.verified ?? tierDirect, relevant, grade, negative: o.negative, intent: o.intent ?? (relevant || kind === "business_listing" || kind === "new_business_record" ? "buying" : "buying"), note: o.note ?? "",
    };
  });
}

const S = (negative: NegativeKind, intent: Intent = "buying"): { negative: NegativeKind; intent: Intent } => ({ negative, intent });
const PR = "public_service_request" as const, PN = "procurement_notice" as const, NB = "new_business_record" as const, BL = "business_listing" as const, QR = "quote_request" as const;

export const EVAL_RECORDS: EvalRecord[] = [
  ...build("auto_glass", [
    [true, 3, PR, "Replace cracked windshield on county pickup", "replace cracked windshield", "County facilities requests a replacement of a cracked windshield on one pickup truck. Quotes due in two weeks."],
    [true, 3, PN, "Fleet vehicle glass replacement services, annual contract", "fleet vehicle glass replacement", "The city seeks vendors for vehicle glass replacement across its municipal fleet, including windshields and side windows.", { org: "City of Example Purchasing" }],
    [true, 3, PR, "Windsheild replacment for delivery van", "windsheild replacment", "Our delivery company needs a windsheild replacment on a cargo van. Please send pricing.", { note: "two misspellings" }],
    [true, 3, QR, "Mobile windshield replacement quote", "windshield replacement", "Requesting a mobile windshield replacement quote for a 2019 sedan parked in Alpharetta.", { org: null, individual: true, commercial: false, note: "first-party consented fixture" }],
    [true, 3, PN, "Transit authority: auto glass replacement for support vehicles", "auto glass replacement", "Solicitation for auto glass replacement and repair on non-revenue support vehicles."],
    [false, 0, PR, "Rear window replacement needed for shuttle bus", "rear window replacement", "School shuttle bus needs a rear window replaced. Local vendors invited.", { ...S("wrong_service"), note: "v1.1 label fix: supplier text lists windshield, rock chip and door glass only, so back glass is not offered. Found by inspection after the matcher declined it; the matcher was right." }],
    [true, 1, BL, "Metro Courier Fleet", "fleet windshield replacement", "A courier company operating a delivery fleet in the metro area.", { org: "Metro Courier Fleet", pub: 90, note: "strategic prospect, not demand" }],
    [true, 2, NB, "New fleet depot permitted", "fleet vehicle glass replacement", "A logistics operator opened a new vehicle depot in the service area.", { exp: null, pub: 25 }],
    [false, 0, PR, "Roswell Auto Glass offers windshield replacement", "windshield replacement", "We offer same-day windshield replacement. Call today for a free quote! Licensed and insured, serving Roswell.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "How to tell if your windshield needs replacement", "windshield replacement", "A guide to cracks, chips and when replacement is necessary. Read our tips before you call a shop.", S("educational", "informational")],
    [false, 0, PN, "Pedestrian windshield survey of downtown corridors", "windshield survey", "A survey of foot traffic in the downtown corridor.", S("wrong_term_usage")],
    [false, 0, PN, "Window tinting for county buildings", "window tinting", "Solicitation for window tinting on county office buildings.", S("wrong_service")],
    [false, 0, PN, "Shower door glass replacement at recreation center", "glass replacement", "Replace broken shower door glass at the recreation center.", S("generic_overlap")],
    [false, 0, PN, "Fleet vehicle glass replacement (closed)", "fleet vehicle glass replacement", "Prior solicitation, responses were due last month.", { exp: -5, pub: 40, ...S("expired") }],
    [false, 0, PN, "Fleet vehicle glass replacement services, annual contract (syndicated copy)", "fleet vehicle glass replacement", "The city seeks vendors for vehicle glass replacement across its municipal fleet, including windshields and side windows.", { org: "City of Example Purchasing", ...S("duplicate_syndicated"), note: "same as record 02 from a second aggregator" }],
    [false, 0, PR, "Windshield replacement for Savannah port trucks", "windshield replacement", "Port authority trucks in Savannah need windshield replacement.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "Windshield replacement, requires state glass certification", "windshield replacement", "Vendor must hold a state-issued auto glass license on file.", { quals: ["State auto glass license"], ...S("missing_qualification") }],
    [false, 0, PN, "Vehicle glass replacement posted last spring", "vehicle glass replacement", "Blanket purchase agreement published in spring.", { pub: 230, exp: 90, ...S("stale") }],
    [false, 0, PR, "Home window replacement for apartment complex", "home window replacement", "Replace residential windows across an apartment complex.", S("wrong_service")],
    [false, 0, PR, "Glass etching and trophy engraving", "glass engraving", "Engraved glass awards for the annual banquet.", S("wrong_term_usage")],
  ], 0),
  ...build("roofing", [
    [true, 3, PN, "Re-roof of maintenance building", "re-roof", "The authority requests proposals to re-roof a 6,000 square foot maintenance building.", { org: "Re-roof Org 0" }],
    [true, 3, PR, "Leak repair on flat roof of church hall", "roof leak repair", "Our congregation needs a leak repaired on the flat roof of the church hall."],
    [true, 3, PN, "TPO membrane roof replacement for school gym", "tpo roof replacement", "Invitation to bid: remove and replace TPO membrane roofing on the gymnasium."],
    [true, 3, PR, "Roof replacment for property management portfolio", "roof replacment", "We manage 12 townhome buildings and need roof replacment bids on two of them."],
    [true, 3, QR, "New roof estimate after hail", "new roof", "Need an estimate for a new roof after the hailstorm.", { org: null, individual: true, commercial: false }],
    [true, 2, NB, "Apartment community under construction", "commercial roof", "New multifamily construction permitted in the metro area.", { exp: null, pub: 18 }],
    [true, 1, BL, "Peachtree Property Management", "roof replacement", "Property management company with a large residential portfolio.", { org: "Peachtree Property Management", pub: 120 }],
    [false, 0, PR, "Atlanta Roofing Pros: best roofers, free estimates", "roof replacement", "Family-owned roofing company. Call now for free estimates and financing.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "10 signs you need a roof replacement", "roof replacement", "Learn the warning signs and how long shingles last.", S("educational", "informational")],
    [false, 0, PN, "Roof rack installation for fleet SUVs", "roof rack installation", "Install roof racks on patrol vehicles.", S("wrong_term_usage")],
    [false, 0, PN, "Gutter cleaning for county facilities", "gutter cleaning", "Annual gutter cleaning.", S("wrong_service")],
    [false, 0, PN, "Re-roof of maintenance building (closed)", "re-roof", "Awarded last month.", { exp: -10, pub: 50, ...S("expired") }],
    [false, 0, PN, "Re-roof of maintenance building (repost)", "re-roof", "The authority requests proposals to re-roof a 6,000 square foot maintenance building.", { org: "Re-roof Org 0", ...S("duplicate_syndicated") }],
    [false, 0, PR, "Roof replacement for Macon warehouse", "roof replacement", "Warehouse in Macon needs a new roof.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "Roof replacement requiring manufacturer certification", "roof replacement", "Installer must hold the manufacturer's master certification.", { quals: ["Manufacturer master certification"], ...S("missing_qualification") }],
    [false, 0, PN, "Ceiling repair after pipe burst", "ceiling repair", "Repair drywall ceilings inside the office.", S("generic_overlap")],
    [false, 0, PR, "Replacement of lobby flooring", "flooring replacement", "Replace lobby tile.", S("generic_overlap")],
  ], 100),
  ...build("hvac", [
    [true, 3, PN, "Preventive maintenance on rooftop units", "preventive maintenance rooftop units", "Quarterly PM service on 14 rooftop HVAC units across three buildings."],
    [true, 3, PR, "A/C maintenance agreement for medical office", "ac maintenance agreement", "We need an A/C maintenance agreement for our medical office building."],
    [true, 3, PN, "Chiller repair and service contract", "chiller repair", "The district requests a service contract for two water chillers."],
    [true, 3, PR, "HVAC repair needed, office has no cooling", "hvac repair", "Our office has no cooling and needs same-week HVAC repair."],
    [true, 3, PN, "Boiler and furnace tune-up services", "furnace tune-up", "Annual tune-up of boilers and furnaces at county buildings."],
    [true, 2, NB, "Medical office building opening", "hvac maintenance", "New clinic building registered and opening next quarter.", { exp: null, pub: 22 }],
    [true, 1, BL, "Northside Office Park", "hvac maintenance contract", "Operator of a multi-building office park.", { org: "Northside Office Park", pub: 150 }],
    [false, 0, PR, "Cool Air Experts: HVAC repair 24/7", "hvac repair", "Our technicians are available 24/7. Call us for a free diagnostic.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "How to choose an HVAC contractor", "hvac contractor", "A homeowner's guide with five questions to ask.", S("educational", "informational")],
    [false, 0, PN, "Car air conditioning service for motor pool", "car air conditioning", "Service A/C systems in motor pool vehicles.", S("wrong_term_usage")],
    [false, 0, PN, "Window unit air conditioner purchase", "window unit", "Purchase of ten window air conditioner units.", S("wrong_service")],
    [false, 0, PN, "Rooftop unit maintenance (closed)", "preventive maintenance rooftop units", "Closed.", { exp: -3, pub: 45, ...S("expired") }],
    [false, 0, PN, "HVAC repair in Augusta", "hvac repair", "School in Augusta needs repair.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "HVAC maintenance requiring EPA 608 universal certification and union labor", "hvac maintenance", "Technicians must hold union cards and universal certification.", { quals: ["Union journeyman card"], ...S("missing_qualification") }],
    [false, 0, PN, "Elevator maintenance contract", "elevator maintenance", "Monthly maintenance of three elevators.", S("generic_overlap")],
    [false, 0, PR, "Plumbing repair for restrooms", "plumbing repair", "Repair restroom plumbing.", S("generic_overlap")],
  ], 200),
  ...build("cleaning", [
    [true, 3, PN, "Commercial janitorial contract for administration building", "commercial janitorial contract", "Annual janitorial services for a four-story administration building, nightly."],
    [true, 3, PR, "Custodial services for medical clinic", "custodial services", "Our clinic needs nightly custodial services and restroom sanitation."],
    [true, 3, PN, "Floor stripping and waxing at school", "floor stripping and waxing", "Strip, wax and buff vinyl flooring in 20 classrooms over summer."],
    [true, 3, PR, "Office cleaning vendor wanted", "office cleaning", "Growing firm seeking an office cleaning vendor for 8,000 square feet, three times weekly."],
    [true, 3, PN, "Carpet extraction cleaning services", "carpet cleaning", "Semi-annual carpet cleaning at county buildings."],
    [true, 2, NB, "Dental practice opening new office", "janitorial services", "New medical office registered and under build-out.", { exp: null, pub: 30 }],
    [true, 1, BL, "Midtown Medical Group", "janitorial services", "Multi-location medical practice.", { org: "Midtown Medical Group", pub: 100 }],
    [false, 0, PR, "Sparkle Janitorial: we clean offices", "janitorial services", "Insured crews, free walkthrough quotes. Serving metro Atlanta.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "Why professional office cleaning matters", "office cleaning", "Five reasons to hire a cleaning company.", S("educational", "informational")],
    [false, 0, PN, "House cleaning for residential rental turnover", "house cleaning", "Clean single-family rentals between tenants.", S("wrong_service")],
    [false, 0, PN, "Dry cleaning of staff uniforms", "dry cleaning", "Dry cleaning services for uniforms.", S("wrong_term_usage")],
    [false, 0, PN, "Janitorial contract (closed)", "janitorial", "Closed.", { exp: -7, pub: 60, ...S("expired") }],
    [false, 0, PN, "Janitorial services at Columbus airport", "janitorial services", "Columbus facilities need janitorial services.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "Janitorial services requiring security clearance", "janitorial services", "Cleaners must hold an active clearance.", { quals: ["Facility security clearance"], ...S("missing_qualification") }],
    [false, 0, PN, "Security guard services", "security guard services", "Unarmed guards for county buildings.", S("generic_overlap")],
    [false, 0, PR, "Pest control for kitchen", "pest control", "Monthly pest control service.", S("generic_overlap")],
  ], 300),
  ...build("tax_individual", [
    [true, 3, QR, "Need help filing my tax return", "tax return preparation", "Looking for someone to prepare my federal and state tax return.", { org: null, individual: true, commercial: false }],
    [true, 3, QR, "First-time filer needs a tax preparer", "tax preparer", "I need a tax preparer for my first return.", { org: null, individual: true, commercial: false }],
    [false, 0, PR, "Quarterly bookkeeping assistance", "quarterly bookkeeping", "Small contractor seeks quarterly bookkeeping assistance.", S("wrong_service")],
    [false, 0, PN, "Audit and accounting services for housing authority", "accounting services", "Annual financial audit and accounting services.", S("wrong_customer_type")],
    [false, 0, PR, "Payroll and bookkeeping for restaurant", "bookkeeping", "Restaurant seeks monthly bookkeeping and payroll.", S("wrong_service")],
    [false, 0, PR, "Atlanta Tax Pros: maximum refund guaranteed", "tax preparation", "We prepare returns fast. File with us today!", S("seller_not_buyer", "selling")],
    [false, 0, PR, "2026 tax filing guide: deductions you may be missing", "tax return", "An explainer on common deductions.", S("educational", "informational")],
    [false, 0, PN, "Property tax appeal consulting", "property tax appeal", "Consultant to appeal county property assessments.", S("wrong_term_usage")],
    [false, 0, PR, "Tax lien release help", "tax lien", "Need help releasing a tax lien.", S("wrong_service")],
    [false, 0, PR, "Tax return preparer wanted (Savannah)", "tax return preparation", "Looking for a tax preparer in Savannah.", { where: "far", org: null, individual: true, commercial: false, ...S("unsupported_geography") }],
    [false, 0, PR, "Individual wants tax help (public post)", "tax return preparation", "Anyone in Atlanta able to do my taxes? My W-2 shows an odd number.", { org: null, individual: true, commercial: false, ...S("unverified_consumer"), note: "external individual: must not be stored" }],
    [false, 0, PN, "Tax return preparation services for county employees (closed)", "tax return preparation", "Closed.", { exp: -4, pub: 50, ...S("expired") }],
  ], 400),
  ...build("bookkeeping", [
    [true, 3, PR, "Quarterly bookkeeping assistance", "quarterly bookkeeping", "Small contractor seeks quarterly bookkeeping assistance."],
    [true, 3, PN, "Audit and accounting services for housing authority", "accounting services", "Annual financial audit and accounting services."],
    [true, 3, PR, "Bookkeeper for nonprofit, part time", "bookkeeper", "Community nonprofit seeks a part-time bookkeeper to reconcile accounts monthly."],
    [true, 3, PR, "Payroll and bookkeeping for restaurant", "bookkeeping", "Restaurant seeks monthly bookkeeping and payroll support."],
    [true, 3, PN, "CPA services for transit authority financial statements", "cpa services", "Preparation of annual financial statements by a certified public accountant."],
    [true, 2, NB, "New restaurant registered", "bookkeeping", "Newly formed restaurant LLC.", { exp: null, pub: 12 }],
    [true, 1, BL, "Southside Contractors", "bookkeeping", "Small contractor with several employees.", { org: "Southside Contractors", pub: 80 }],
    [false, 0, PR, "Atlanta Books: bookkeeping made easy", "bookkeeping", "Affordable monthly bookkeeping. Call for a quote.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "Bookkeeping basics for founders", "bookkeeping", "A beginner's explainer.", S("educational", "informational")],
    [false, 0, PR, "Need help filing my tax return", "tax return preparation", "Looking for someone to prepare my federal and state tax return.", { org: null, individual: true, commercial: false, ...S("wrong_customer_type") }],
    [false, 0, PN, "Tax attorney for estate dispute", "tax attorney", "Legal counsel for an estate tax dispute.", S("wrong_service")],
    [false, 0, PN, "Accounting services (closed)", "accounting services", "Closed.", { exp: -6, pub: 55, ...S("expired") }],
    [false, 0, PN, "Accounting services in Macon", "accounting services", "Macon school district.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "Accounting services requiring government audit experience", "accounting services", "Firm must hold a peer review rating and governmental audit credentials.", { quals: ["Governmental audit quality credential"], ...S("missing_qualification") }],
    [false, 0, PR, "Account reconciliation for storage units", "account management", "Property storage account services.", S("generic_overlap")],
  ], 500),
  ...build("landscaping", [
    [true, 3, PN, "Grounds maintenance contract for office campus", "grounds maintenance", "Mowing, edging, shrub trimming and seasonal color for an office campus."],
    [true, 3, PR, "HOA seeks landscaping contract", "landscaping contract", "Our HOA is requesting bids for a one-year landscaping contract."],
    [true, 3, PN, "Mowing services for parks department", "mowing services", "Weekly mowing of 12 city parks April through October."],
    [true, 3, PR, "Sod installation for new retail pad", "sod installation", "Install sod on a new retail pad site."],
    [true, 3, PN, "Landscape design and planting at library", "landscape design planting", "Design and install planting beds at the branch library."],
    [true, 2, NB, "Retail center under construction", "landscaping contract", "New retail center permitted.", { exp: null, pub: 21 }],
    [true, 1, BL, "Brookhaven Commons HOA", "landscape maintenance", "Large homeowners association.", { org: "Brookhaven Commons HOA", pub: 140 }],
    [false, 0, PR, "GreenView Lawn Care: weekly mowing from $35", "lawn care", "Reliable crews, call for pricing.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "When to fertilize your lawn", "lawn care", "Seasonal lawn care tips.", S("educational", "informational")],
    [false, 0, PN, "Tree removal after storm", "tree removal", "Remove fallen trees from county roads.", S("wrong_service")],
    [false, 0, PN, "Snow removal contract", "snow removal", "Plowing for the northern district.", S("wrong_service")],
    [false, 0, PN, "Grounds maintenance contract (closed)", "grounds maintenance", "Closed.", { exp: -9, pub: 70, ...S("expired") }],
    [false, 0, PN, "Mowing services in Valdosta", "mowing services", "Valdosta parks.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "Playground installation", "playground installation", "Install playground equipment.", S("generic_overlap")],
    [false, 0, PN, "Fence installation at park", "fence installation", "Install perimeter fence.", S("generic_overlap")],
  ], 600),
  ...build("auto_repair", [
    [true, 3, PN, "Fleet vehicle maintenance and repair services", "fleet vehicle maintenance", "Preventive maintenance and repair for 60 municipal vehicles."],
    [true, 3, PR, "Brake repair for delivery vans", "brake repair", "Our courier firm needs brake repair on four vans."],
    [true, 3, PN, "Preventive maintenance for police vehicles", "preventive maintenance police vehicles", "Oil changes, inspections and brake service for patrol cars."],
    [true, 3, PR, "Mechanic wanted for company truck engine repair", "engine repair", "Contractor needs engine repair for a work truck."],
    [true, 3, PR, "Oil change service for sales fleet", "oil change", "Quarterly oil changes for a ten-car sales fleet."],
    [true, 2, NB, "New delivery company registered", "fleet maintenance", "Delivery startup with a planned van fleet.", { exp: null, pub: 14 }],
    [true, 1, BL, "Chattahoochee Delivery", "fleet maintenance", "Delivery company with a fleet.", { org: "Chattahoochee Delivery", pub: 110 }],
    [false, 0, PR, "Roswell Auto Repair: brakes, oil, engines", "auto repair", "ASE certified mechanics. Free inspection.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "How often should you change your oil", "oil change", "Maintenance interval guide.", S("educational", "informational")],
    [false, 0, PN, "Windshield replacement for motor pool", "windshield replacement", "Replace windshields.", S("wrong_service")],
    [false, 0, PN, "Tire only replacement program", "tire only", "Tire purchase and mounting only.", S("wrong_service")],
    [false, 0, PN, "Fleet vehicle maintenance (closed)", "fleet vehicle maintenance", "Closed.", { exp: -8, pub: 65, ...S("expired") }],
    [false, 0, PN, "Fleet repair in Albany", "fleet repair", "Albany county fleet.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "HVAC repair for vehicle garage", "hvac repair", "Repair garage heating.", S("generic_overlap")],
    [false, 0, PN, "Repair of playground equipment", "equipment repair", "Fix playground equipment.", S("generic_overlap")],
  ], 700),
  ...build("pressure_washing", [
    [true, 3, PN, "Pressure washing of parking structure", "pressure washing", "Annual pressure washing of a four-level parking structure."],
    [true, 3, PR, "Power washing for shopping center sidewalks", "power washing", "Shopping center requests power washing of sidewalks and dumpster pads quarterly."],
    [true, 3, PN, "Graffiti abatement on transit property", "graffiti abatement", "Remove graffiti from transit shelters and walls."],
    [true, 3, PR, "Exterior building wash for apartment complex", "exterior building wash", "Apartment complex needs an exterior wash of three buildings."],
    [true, 3, PN, "Graffiti removal services contract", "graffiti removal", "Citywide graffiti removal contract."],
    [true, 2, NB, "Shopping center reopening", "pressure washing", "Shopping center reopening after renovation.", { exp: null, pub: 28 }],
    [true, 1, BL, "Westside Plaza Management", "pressure washing", "Manager of commercial plazas.", { org: "Westside Plaza Management", pub: 100 }],
    [false, 0, PR, "ClearView Pressure Washing: driveways from $99", "pressure washing", "Free estimates. Residential and commercial.", S("seller_not_buyer", "selling")],
    [false, 0, PR, "DIY pressure washing guide", "pressure washing", "How to rent a pressure washer.", S("educational", "informational")],
    [false, 0, PN, "Dry cleaning of uniforms", "dry cleaning", "Uniform cleaning.", S("wrong_term_usage")],
    [false, 0, PN, "Car wash equipment purchase", "car wash", "Purchase car wash equipment.", S("wrong_service")],
    [false, 0, PN, "Pressure washing (closed)", "pressure washing", "Closed.", { exp: -6, pub: 50, ...S("expired") }],
    [false, 0, PN, "Pressure washing at Athens stadium", "pressure washing", "Athens stadium.", { where: "far", ...S("unsupported_geography") }],
    [false, 0, PN, "Window glass cleaning for office tower", "window cleaning", "Clean windows on an office tower.", S("generic_overlap")],
    [false, 0, PN, "Mural painting on school wall", "mural painting", "Commission a mural.", S("generic_overlap")],
  ], 800),
];

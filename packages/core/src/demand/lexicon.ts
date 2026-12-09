/**
 * Service lexicon. A lexicon is a convenience, never a gate: an industry without an entry is handled as a custom industry
 * (supply.ts extracts the owner's stated services), so nobody waits for a developer to add a pack.
 */
export interface LexiconService { id: string; label: string; synonyms: string[] }
export interface LexiconIndustry {
  id: string;
  label: string;
  /** Words that suggest this industry in a business description. */
  cues: string[];
  services: LexiconService[];
  /** Words that mark a different service even though they look similar (trap terms). */
  negative: string[];
  /** Phrases that, on a public request, indicate demand for these services. */
  demandPhrases: string[];
  defaultCustomerCategories: Array<"consumer" | "commercial" | "fleet" | "property_manager" | "public_sector" | "referral_partner">;
}

export const LEXICON: readonly LexiconIndustry[] = [
  { id: "auto_glass", label: "Auto glass", cues: ["auto glass", "windshield", "vehicle glass", "car glass"],
    services: [
      { id: "windshield_replacement", label: "Windshield replacement", synonyms: ["windshield replacement", "windshield", "replace windshield", "replace windshields", "windscreen", "auto glass replacement", "automobile glass", "vehicle glass replacement"] },
      { id: "door_glass", label: "Door glass", synonyms: ["door glass", "side window", "door window"] },
      { id: "back_glass", label: "Back glass", synonyms: ["back glass", "rear window", "rear glass", "back window"] },
      { id: "chip_repair", label: "Chip repair", synonyms: ["chip repair", "rock chip", "crack repair"] },
    ],
    negative: ["window tinting", "home window", "house window", "residential window", "glass table", "survey", "glass etching", "glass engraving", "trophy", "shower door", "washer fluid", "wiper", "storefront", "storefront glass"],
    demandPhrases: ["windshield replacement", "auto glass", "vehicle glass", "fleet glass", "broken car window"],
    defaultCustomerCategories: ["consumer", "commercial", "fleet"] },
  { id: "roofing", label: "Roofing", cues: ["roof", "roofing", "roofer"],
    services: [
      { id: "roof_repair", label: "Roof repair", synonyms: ["roof repair", "repair roof", "leak repair", "roof leak", "shingle repair", "missing shingles", "storm damage roof", "roof patch", "flashing repair", "roof recoating", "roof coating"] },
      { id: "roof_replacement", label: "Roof replacement", synonyms: ["roof replacement", "replace roof", "re-roof", "reroof", "new roof", "metal roof", "roof panels", "roof tear-off", "reroofing"] },
      { id: "commercial_roofing", label: "Commercial roofing", synonyms: ["commercial roofing", "flat roof", "tpo", "commercial roof"] },
    ],
    negative: ["roof rack", "roof cleaning", "gutter", "solar panel", "solar array", "access ladder"],
    demandPhrases: ["roof repair", "roofing contractor", "roof replacement", "roofing"],
    defaultCustomerCategories: ["consumer", "commercial", "property_manager"] },
  { id: "hvac", label: "HVAC", cues: ["hvac", "heating and cooling", "air conditioning", "furnace"],
    services: [
      { id: "hvac_maintenance", label: "HVAC maintenance", synonyms: ["hvac maintenance", "hvac preventive maintenance", "ac maintenance", "air conditioning maintenance", "rooftop unit", "chiller", "boiler", "air handler", "furnace tune-up", "boiler tune-up", "hvac controls", "building automation", "air handler service", "pm service rooftop"] },
      { id: "hvac_repair", label: "HVAC repair", synonyms: ["hvac repair", "ac repair", "air conditioner repair", "furnace repair", "heating repair", "heat pump", "cooling failure", "no cooling", "no heat", "compressor repair", "thermostat repair"] },
      { id: "hvac_install", label: "HVAC installation", synonyms: ["hvac installation", "install hvac", "hvac replacement", "new furnace", "new air conditioner"] },
    ],
    negative: ["car air conditioning", "auto ac", "window unit"],
    demandPhrases: ["hvac maintenance", "hvac service", "air conditioning repair", "heating and cooling"],
    defaultCustomerCategories: ["consumer", "commercial", "property_manager"] },
  { id: "commercial_cleaning", label: "Commercial cleaning", cues: ["commercial cleaning", "janitorial", "office cleaning", "cleaning company", "cleaning service"],
    services: [
      { id: "janitorial", label: "Janitorial service", synonyms: ["janitorial", "janitor", "custodial", "office cleaning", "commercial cleaning", "janitorial services", "floor stripping", "nightly cleaning", "restroom cleaning", "restroom sanitation", "post-construction cleaning", "sanitation services", "janitorial labor", "cleaning crew", "commercial cleaning crew"] },
      { id: "floor_care", label: "Floor care", synonyms: ["floor care", "floor waxing", "carpet cleaning"] },
    ],
    negative: ["house cleaning", "maid service", "dry cleaning", "car wash"],
    demandPhrases: ["janitorial", "commercial cleaning", "office cleaning"],
    defaultCustomerCategories: ["commercial", "property_manager", "public_sector"] },
  { id: "tax_prep", label: "Tax preparation", cues: ["tax prep", "tax preparation", "tax preparer", "accounting", "bookkeeping"],
    services: [
      { id: "tax_preparation", label: "Tax preparation", synonyms: ["tax preparation", "tax prep", "tax return", "tax preparer", "file taxes"] },
      { id: "accounting", label: "Accounting", synonyms: ["accounting", "accountant", "cpa", "financial audit", "audit services", "financial statements", "cpa services", "auditor"] },
      { id: "bookkeeping", label: "Bookkeeping", synonyms: ["bookkeeping", "bookkeeper", "bank reconciliation", "reconciliation", "quickbooks", "catch up books", "books cleanup", "bookkeeping catch-up", "payroll bookkeeping", "categorizing expenses"] },
    ],
    negative: ["tax lien", "tax attorney", "property tax appeal"],
    demandPhrases: ["accounting services", "tax preparation", "bookkeeping", "tax preparer"],
    defaultCustomerCategories: ["consumer", "commercial", "referral_partner"] },
  { id: "landscaping", label: "Landscaping", cues: ["landscap", "lawn", "grounds maintenance"],
    services: [
      { id: "lawn_maintenance", label: "Lawn maintenance", synonyms: ["lawn maintenance", "lawn care", "mowing", "grounds maintenance", "landscape maintenance", "landscaping contract", "turf maintenance", "lawn crew", "edging", "shrub care", "grounds care", "landscape upkeep", "irrigation repair"] },
      { id: "landscape_install", label: "Landscape installation", synonyms: ["landscape installation", "landscape design", "planting", "sod installation", "mulching", "mulch", "bed refresh", "sod"] },
    ],
    negative: ["tree removal", "snow removal", "synthetic turf", "artificial turf", "turf installation synthetic"],
    demandPhrases: ["landscaping", "grounds maintenance", "lawn maintenance", "landscape maintenance"],
    defaultCustomerCategories: ["consumer", "commercial", "property_manager", "public_sector"] },
  { id: "auto_repair", label: "Automotive repair", cues: ["auto repair", "mechanic", "automotive repair", "car repair", "garage"],
    services: [
      { id: "fleet_maintenance", label: "Fleet maintenance", synonyms: ["fleet maintenance", "fleet repair", "vehicle maintenance", "fleet vehicle maintenance", "police vehicle"] },
      { id: "general_repair", label: "General repair", synonyms: ["auto repair", "car repair", "vehicle repair", "brake repair", "oil change", "engine repair", "transmission repair", "tire rotation", "tire service", "engine diagnostics", "vehicle servicing", "preventive servicing", "motor pool", "motor pool servicing", "tune-up"] },
    ],
    negative: ["auto glass", "windshield", "tire only", "car wash", "collision", "auto body", "body shop", "detailing"],
    demandPhrases: ["fleet maintenance", "auto repair", "vehicle repair"],
    defaultCustomerCategories: ["consumer", "fleet", "commercial"] },
];

export const lexiconById = (id: string): LexiconIndustry | undefined => LEXICON.find((i) => i.id === id);

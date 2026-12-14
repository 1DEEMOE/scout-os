/**
 * Industry vocabulary. The platform is one product for every kind of business, so wording that depends on who the customer is
 * comes from the business's own description (reviewed plan text, services, ideal customer), never from a hard-coded trade.
 * Nothing here changes scoring, evidence or permissions. It only chooses words, and the default is neutral.
 */
export interface Vocab {
  key: "auto_glass" | "automotive_repair" | "hvac" | "plumbing" | "commercial_cleaning" | "landscaping" | "salon" | "professional" | "roofing" | "general";
  /** What a prospective customer is called in running text. */
  one: string;
  many: string;
  /** What a good match usually looks like for this kind of business. */
  matchKind: string;
  /** Why a business in a category can be relevant, without claiming a need. */
  relevanceNote: (category: string) => string;
}

const NO_NEED = "That makes it commercially relevant. It does not show that it needs your service now.";
const RULES: [RegExp, Vocab][] = [
  [/windshield|auto ?glass|glass repair|vehicle glass/i, { key: "auto_glass", one: "commercial account", many: "commercial accounts", matchKind: "fleets, dealerships and automotive partners", relevanceNote: (c) => `${c} operates or services vehicles. ${NO_NEED}` }],
  [/auto(motive)? repair|mechanic|collision|body shop|tire shop|oil change/i, { key: "automotive_repair", one: "fleet or vehicle account", many: "fleet and vehicle accounts", matchKind: "businesses that run vehicles and may use a repair partner", relevanceNote: (c) => `${c} operates or services vehicles. ${NO_NEED}` }],
  [/hvac|heating|air ?condition|furnace|refrigeration/i, { key: "hvac", one: "property", many: "properties and service contracts", matchKind: "commercial properties that may need recurring equipment service", relevanceNote: (c) => `${c} occupies or manages buildings with heating or cooling equipment. ${NO_NEED}` }],
  [/plumb|drain|pipe\b|water heater/i, { key: "plumbing", one: "property", many: "properties and service contracts", matchKind: "commercial properties and property managers", relevanceNote: (c) => `${c} manages or occupies buildings with plumbing. ${NO_NEED}` }],
  [/cleaning|janitorial/i, { key: "commercial_cleaning", one: "property", many: "properties and contracts", matchKind: "commercial properties and contract opportunities", relevanceNote: (c) => `${c} manages or occupies commercial space. ${NO_NEED}` }],
  [/landscap|lawn|grounds/i, { key: "landscaping", one: "property", many: "properties", matchKind: "properties that need recurring maintenance", relevanceNote: (c) => `${c} owns or manages grounds. ${NO_NEED}` }],
  [/salon|barber|spa\b|nails|hair/i, { key: "salon", one: "client", many: "clients", matchKind: "appointments, rebooking and referrals", relevanceNote: () => "Clients can be rebooked or referred. Rebooking is only suggested for people who have already visited." }],
  [/account|tax|legal|law\b|consult|bookkeep|advis/i, { key: "professional", one: "prospective client", many: "prospective clients", matchKind: "relevant commercial relationships and prospective clients", relevanceNote: (c) => `${c} could be a relevant business relationship. ${NO_NEED}` }],
  [/roof|storm|hail/i, { key: "roofing", one: "property", many: "properties", matchKind: "properties near recent storm reports", relevanceNote: () => "Public storm reports are not evidence of damage to a specific property." }],
];
export const GENERAL: Vocab = { key: "general", one: "customer", many: "customers", matchKind: "businesses that match your plan", relevanceNote: (c) => `${c} matches the kind of business you described. ${NO_NEED}` };

/** Pass whatever text describes the business: plan summary, services, ideal customer, trade. */
export function vocabFor(...parts: (string | null | undefined | string[])[]): Vocab {
  const text = parts.flat().filter(Boolean).join(" ");
  return RULES.find(([re]) => re.test(text))?.[1] ?? GENERAL;
}

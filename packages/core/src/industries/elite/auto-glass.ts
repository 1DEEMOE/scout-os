import { elitePackSchema, type ElitePack, type ElitePackInput } from "./schema";

const opts = (...v: [string, string][]) => v.map(([value, label]) => ({ value, label }));

/**
 * Auto glass — elite pack, added because Ascend Auto Glass needs one complete quote-to-job path (a pack is how the jobs workspace knows what to ask).
 * Every dollar figure is an EXAMPLE (priceBasis "example") until the owner confirms it; quotes are non-binding and every send needs approval.
 * Intake is exactly what a first-party quote request collects: the vehicle, the glass service, a general location (ZIP only, never a street address
 * until booking), whether the customer wants mobile service, appointment preferences, and contact plus communication preferences.
 */
const autoGlass = {
  eliteVersion: 1,
  id: "auto_glass",
  intake: [
    { id: "glass_service", label: "Glass service", type: "select", required: true, options: opts(["chip_repair", "Chip or crack repair"], ["windshield", "Windshield replacement"], ["side_rear", "Side or rear window"]), ask: "What do you need: a chip repair, a windshield replacement, or a side or back window?" },
    { id: "vehicle_year", label: "Vehicle year", type: "number", required: true, min: 1980, max: 2030, ask: "What year is the vehicle?" },
    { id: "vehicle_make", label: "Vehicle make", type: "text", required: true, ask: "What is the make, for example Honda or Ford?" },
    { id: "vehicle_model", label: "Vehicle model", type: "text", required: true, ask: "And the model?" },
    { id: "adas_camera", label: "Camera or sensors behind the glass", type: "select", showIf: { field: "glass_service", op: "eq", value: "windshield" }, options: opts(["yes", "Yes"], ["no", "No"], ["unsure", "Not sure"]), ask: "Does the windshield have a camera or sensors mounted to it, such as lane assist?" },
    { id: "insurance_claim", label: "Going through insurance", type: "boolean", ask: "Do you plan to use your auto insurance?" },
    { id: "service_zip", label: "Service ZIP code", type: "text", required: true, ask: "What ZIP code will the vehicle be in?" },
    { id: "mobile_service", label: "Mobile service", type: "boolean", required: true, ask: "Would you like us to come to you, or will you bring the vehicle in?" },
    { id: "preferred_date", label: "Preferred date", type: "date", required: true, ask: "What day works best?" },
    { id: "preferred_window", label: "Preferred time", type: "select", required: true, options: opts(["morning", "Morning"], ["afternoon", "Afternoon"], ["any", "Any time"]), ask: "Morning or afternoon?" },
    { id: "contact_preference", label: "How to reach you", type: "select", required: true, options: opts(["email", "Email"], ["text", "Text message"], ["call", "Phone call"]), ask: "What is the best way to reach you about this quote?" },
  ],
  pricing: {
    variantField: "glass_service",
    variants: {
      chip_repair: [{ type: "fixed", id: "chip_repair", label: "Chip or crack repair", cents: 8900 }],
      windshield: [
        { type: "fixed", id: "windshield_glass", label: "Windshield glass and installation", cents: 34900 },
        { type: "fixed", id: "adas_calibration", label: "Camera calibration", cents: 19900, when: { field: "adas_camera", op: "in", value: ["yes", "unsure"] } },
      ],
      side_rear: [{ type: "fixed", id: "side_rear_glass", label: "Side or rear glass and installation", cents: 27500 }],
    },
    common: [{ type: "fixed", id: "mobile_fee", label: "Mobile service fee", cents: 3500, when: { field: "mobile_service", op: "eq", value: true } }],
    taxBps: 0,
    depositBps: 0,
    priceBasis: "example",
    bindingAllowedByDefault: false,
  },
  scheduling: {
    model: "block",
    resources: [{ kind: "tech", sizes: ["service", "install"] }],
    blocks: ["8-10", "10-12", "12-2", "2-4"],
    dispatchRequiresApproval: true,
  },
  documents: [
    { id: "estimate", label: "Glass estimate", required: true, jurisdiction: "all", needsSignature: false },
    { id: "work_authorization", label: "Work authorization", required: true, jurisdiction: "all", needsSignature: true },
    { id: "safe_drive_away_note", label: "Safe drive-away time note", required: false, jurisdiction: "all", needsSignature: false },
  ],
  compliance: {
    forbiddenFields: ["vin", "license_plate", "card_number"],
    requiredBusinessFields: [{ id: "business_address", label: "Business address", jurisdiction: "all" }],
    approvalFloors: { send_estimate: 2, dispatch_tech: 2, send_invoice: 3 },
    disclosures: [
      { id: "estimate_note", appliesTo: ["estimate"], jurisdiction: "all", text: "This estimate is based on the vehicle details you gave. The price can change if the glass or sensors turn out to be different when we inspect the vehicle.", source: "Owner-configurable estimate policy; not legal advice.", legalReview: "pending" },
      { id: "calibration_note", appliesTo: ["estimate"], jurisdiction: "all", text: "Vehicles with a camera behind the windshield may need a calibration after replacement. It is shown as its own line when it applies.", source: "Owner-configurable service policy; not legal advice.", legalReview: "pending" },
    ],
  },
  cadences: [
    { id: "estimate_followup", trigger: "estimate_viewed_no_reply", offsetHours: 24, channel: "email", purpose: "followup", body: "Hi {{name}}, following up on your glass estimate from {{business}}. Happy to answer questions or get a time booked.", approvalTier: 2, consentCheckedAtSend: true },
    { id: "day_before", trigger: "day_before", offsetHours: -24, channel: "sms", purpose: "reminder", body: "{{business}}: reminder, your glass appointment is tomorrow {{time}}. Reply STOP to opt out.", approvalTier: 2, consentCheckedAtSend: true },
    { id: "review_ask", trigger: "job_done", offsetHours: 24, channel: "email", purpose: "review", body: "Hi {{name}}, thanks for choosing {{business}}. A quick review helps a lot: {{review_link}}", approvalTier: 2, consentCheckedAtSend: true },
  ],
  kpis: [
    { id: "speed_to_lead", label: "Speed to first reply", definition: "Median minutes from quote request to first approved reply." },
    { id: "quote_win_rate", label: "Quote win rate", definition: "Booked appointments divided by estimates sent in the period." },
    { id: "mobile_share", label: "Mobile share", definition: "Share of completed jobs done at the customer's location in the period." },
  ],
  integrations: ["Google Calendar", "QuickBooks", "Stripe or Square"],
  frontDeskFaq: [
    { q: "How much is a windshield?", a: "It depends on the vehicle and whether it has a camera behind the glass. The owner reviews every estimate before it is sent." },
    { q: "Do you come to me?", a: "Mobile service is available in the areas the owner serves; it appears as its own line on the estimate." },
    { q: "Can you work with my insurance?", a: "Say you plan to use insurance and the owner will explain the next step. Nothing is filed for you automatically." },
    { q: "How long until I can drive?", a: "The safe drive-away time depends on the adhesive used; the technician tells you before they leave." },
  ],
  briefingSections: ["Quote requests waiting", "Estimates awaiting owner approval", "Appointments today"],
} satisfies ElitePackInput;

export const AUTO_GLASS_ELITE: ElitePack = elitePackSchema.parse(autoGlass);

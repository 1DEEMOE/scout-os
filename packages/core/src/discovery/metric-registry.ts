/**
 * Financial and acquisition metric registry: the single place where a customer-facing figure is defined.
 * Every figure the product shows about money or acquisition should appear here with the same wording the page uses (test/metric-registry.test.ts
 * checks that each surface still contains its label). Nothing here changes a calculation; it documents and names what the code already does.
 */
export type Surface = "command_center" | "results" | "results_period" | "autopilot" | "finance" | "billing";
export interface FinancialMetric {
  key: string;
  /** Customer-facing name. */
  name: string;
  definition: string;
  source: string;
  calculation: string;
  period: string;
  attribution: string;
  currency: string;
  costCoverage: string;
  /** The role gate and feature flag the backend enforces when producing the figure. */
  permissions: string;
  limitations: string;
  /** The exact label each surface uses for this figure. */
  labels: Partial<Record<Surface, string>>;
}

const OUTCOMES = "Outcome events you recorded by hand (append-only) and, where a payment provider is connected, payments it confirmed.";
const RESULTS_GATE = "Any signed-in member of the workspace, feature scout.results. Enforced in the backend.";
const NO_COST = "Not applicable: this is revenue, not cost.";
const ATTR = "Not attributed: this figure counts everything recorded, whatever its origin.";
const USD = "US dollars, whole cents. Other currencies are not supported.";
const LIFETIME = "All recorded history.";

export const FINANCIAL_METRICS: readonly FinancialMetric[] = [
  { key: "collected", name: "Payments collected", definition: "Money you recorded as received, with entries you later marked as mistakes left out.", source: OUTCOMES,
    calculation: "Sum of revenue_collected and repeat_business amounts that are not voided by a correction. Integer cents.", period: "Results: all history, or the selected reporting period (each payment belongs to the day it was recorded).",
    attribution: ATTR, currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "Counts the day a payment was recorded, which may be later than the day it was received; there is no separate business date yet. A later correction removes a payment from the period it was recorded in.",
    labels: { results: "Collected", results_period: "Payments collected" } },
  { key: "refunds", name: "Refunds recorded", definition: "Money you recorded as given back.", source: OUTCOMES, calculation: "Sum of refund_issued amounts not voided by a correction. A refund may relate to a sale in an earlier period.",
    period: "All history, or the selected period.", attribution: ATTR, currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "A refund is counted in the period it was recorded, not the period of the sale it relates to.", labels: { results_period: "Refunds recorded" } },
  { key: "net_collected", name: "Net collected, as recorded", definition: "Collected minus refunds, over everything recorded so far.", source: OUTCOMES, calculation: "collected − refunds. Never more than was collected: a refund larger than the net so far is refused when recorded.",
    period: LIFETIME, attribution: ATTR, currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "A lifetime figure. It is not a current-month figure and should not be compared with one. It is not an accounting statement and not incremental revenue.",
    labels: { command_center: "Collected, net of refunds", results: "Net collected, as recorded" } },
  { key: "net_recorded", name: "Net recorded", definition: "Collected minus refunds recorded in the selected period. It can be negative.", source: OUTCOMES, calculation: "collected − refunds, restricted to events recorded inside the period bounds in the workspace time zone ([start, end)).",
    period: "Today, last 7 days, last 30 days, this month, last month, this quarter, year to date, or all history.", attribution: ATTR, currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE,
    limitations: "Restated reporting: a correction changes the period of the original entry after the fact. Operational reporting, not an immutable accounting statement.", labels: { results_period: "Net recorded" } },
  { key: "assisted_net", name: "Assisted: interaction before the sale", definition: "Net money from customers who had a recorded interaction with you through Nodwright before the sale, inside the attribution window.", source: OUTCOMES,
    calculation: "Attribution policy (default 180 days) applied to each business's whole history; the business's net in the period is then assigned to its class.", period: "All history, or the selected period.",
    attribution: "Assisted means an interaction came before the sale. It does not mean Nodwright caused the sale.", currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "Assisted is not incremental: the customer may have bought anyway.",
    labels: { results: "Assisted: interaction before the sale", results_period: "Assisted: interaction before the sale" } },
  { key: "customer_reported_net", name: "Customer said how they found you", definition: "Net money from customers who told you how they found you.", source: OUTCOMES, calculation: "As assisted, for businesses classed customer_reported.", period: "All history, or the selected period.",
    attribution: "Reported by the customer; not verified.", currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "Self-reported.", labels: { results: "Customer said how they found you", results_period: "Customer said how they found you" } },
  { key: "unattributed_net", name: "No Nodwright link recorded", definition: "Net money from customers with no recorded interaction before the sale.", source: OUTCOMES, calculation: "As assisted, for businesses with no qualifying interaction.", period: "All history, or the selected period.",
    attribution: "No link recorded. It may still have come from your marketing; it is simply not recorded as tied to Nodwright.", currency: USD, costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "The period view words this 'No Nodwright link recorded' (to be unified in the vocabulary pass).",
    labels: { results: "No Nodwright link recorded", results_period: "No Nodwright link recorded" } },
  { key: "customers_recorded", name: "Customers recorded", definition: "Businesses you marked as customers.", source: OUTCOMES, calculation: "Count of businesses with a customer_acquired event (not voided) inside the period.", period: "All history, or the selected period.",
    attribution: ATTR, currency: "Not money.", costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "Counts what you recorded, not verified sales.", labels: { results: "Customers recorded", results_period: "Customers recorded" } },
  { key: "corrections_recorded", name: "Corrections recorded in this period", definition: "Entries you marked as mistakes during the period.", source: OUTCOMES, calculation: "Count of outcome_corrected events recorded inside the period.", period: "Selected period.",
    attribution: "Not applicable.", currency: "Not money.", costCoverage: NO_COST, permissions: RESULTS_GATE, limitations: "A correction's own date is when it was recorded, not the date of the entry it voided.", labels: { results_period: "Corrections recorded in this period" } },
  { key: "provider_spend", name: "Spent today", definition: "What discovery and research providers charged or reserved for work in the workspace today.", source: "Provider usage the platform recorded against the workspace budget.", calculation: "Sum of recorded and reserved provider cost today against the workspace daily and monthly limits.",
    period: "Today and the current month.", attribution: "Not applicable.", currency: "US dollars; micro-dollar precision internally.", costCoverage: "Provider charges only. It is not the total cost of acquiring customers.", permissions: "Workspace members with Autopilot access.",
    limitations: "Excludes your own time, software, advertising and any cost not recorded.", labels: { autopilot: "Spent today" } },
  { key: "cost_per_customer", name: "Cost per customer", definition: "Recorded acquisition cost divided by customers recorded, shown only when cost coverage is complete enough.", source: "Recorded costs and customers recorded.", calculation: "cost ÷ customers, withheld when any cost category is missing.",
    period: LIFETIME, attribution: "Assisted customers only where stated.", currency: USD, costCoverage: "Withheld unless every cost category has been recorded or marked none.", permissions: RESULTS_GATE, limitations: "A limited estimate even when shown. Provider spend is not total acquisition cost.", labels: { results: "Cost per customer" } },
  { key: "roi", name: "Return on investment", definition: "Net collected from assisted customers against recorded cost, shown only when cost coverage is complete.", source: "Recorded costs and outcomes.", calculation: "(assisted net − cost) ÷ cost, withheld when coverage is incomplete.",
    period: LIFETIME, attribution: "Assisted revenue only; assisted is not incremental.", currency: USD, costCoverage: "Withheld unless complete.", permissions: RESULTS_GATE, limitations: "Never implies profit. With incomplete costs the product shows 'Not shown'.", labels: { results: "Return on investment" } },
  { key: "profit", name: "Profit", definition: "Not calculated: the product does not record the costs of delivering the work.", source: "None.", calculation: "None.", period: "Not applicable.", attribution: "Not applicable.", currency: "Not applicable.", costCoverage: "Delivery costs are not recorded.", permissions: RESULTS_GATE, limitations: "Always shown as 'Not shown'.", labels: { results: "Profit" } },
  { key: "invoices_overdue", name: "Overdue invoices", definition: "Invoices from your billing system that are past due.", source: "Invoices synced from your billing provider (for example Stripe).", calculation: "Sum of amount due on invoices past their due date.", period: "As of today.",
    attribution: "Not applicable: invoices are not tied to Nodwright outcomes.", currency: "As billed.", costCoverage: NO_COST, permissions: "Workspace members; reminders need approval.", limitations: "A different source from recorded revenue. The two are not expected to match and are never reconciled with each other.", labels: { finance: "Overdue" } },
  { key: "ai_usage_spend", name: "AI usage against the monthly AI budget", definition: "What the workspace's AI assistants consumed this month, measured against the monthly AI budget the owner set.", source: "Metered AI usage recorded per call (Settings, Billing).", calculation: "Sum of recorded AI cost this month, compared with the budget.",
    period: "Current calendar month.", attribution: "Not applicable.", currency: "US dollars; micro-dollar precision internally.", costCoverage: "AI assistant usage only. It is not provider spend for discovery or research and it is not total acquisition cost.", permissions: "Workspace members with Billing access.",
    limitations: "Different from \"Spent today\" on Autopilot (discovery and research providers). The two are separate meters and are never added together or reconciled.", labels: { billing: "Monthly AI budget" } },
] as const;

export const financialMetric = (key: string): FinancialMetric => { const m = FINANCIAL_METRICS.find((x) => x.key === key); if (!m) throw new Error(`unknown metric ${key}`); return m; };

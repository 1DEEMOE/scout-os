/**
 * Discovery documents for one business's booking link.
 * The OpenAPI file and the tool manifest describe the same three operations.
 * This is not a live MCP server: nothing here opens a socket or calls a vendor.
 */

export interface DiscoveryService {
  id: string;
  label: string;
  durationMinutes: number | null;
  /** Null when the figure is still an example and must not be quoted as a price. */
  priceCents: number | null;
}

export interface DiscoveryProfile {
  businessName: string;
  timezone: string;
  disclosure: string;
  bookingPolicy: "pending_approval" | "auto_confirm";
  services: DiscoveryService[];
}

const bookingSchema = {
  type: "object",
  additionalProperties: false,
  required: ["slotId", "agentName", "disclosureAck", "customerName", "customerEmail"],
  properties: {
    slotId: { type: "string", description: "An id from list_availability." },
    serviceId: { type: "string", description: "Optional id from list_services." },
    agentName: { type: "string", description: "The assistant's name. Required." },
    agentProvider: { type: "string", description: "Who operates the assistant." },
    disclosureAck: { type: "boolean", description: "Must be true. The caller has shown the disclosure to the customer." },
    customerName: { type: "string" },
    customerEmail: { type: "string", format: "email" },
    customerPhone: { type: "string" },
    notes: { type: "string" },
    clientRef: { type: "string", description: "Idempotency key. A repeat with the same key returns the original request." },
  },
} as const;

export function agentBookingOpenApi(origin: string, token: string, profile: DiscoveryProfile): Record<string, unknown> {
  const base = `${origin}/api/agent-book/${encodeURIComponent(token)}`;
  return {
    openapi: "3.0.3",
    info: {
      title: `Book with ${profile.businessName}`,
      version: "1.0.0",
      description: "Read services and live availability, then request a booking. Requests stay pending until a person at the business confirms them, unless that business has turned on auto-confirm. Do not send card numbers or government ids.",
    },
    servers: [{ url: base }],
    paths: {
      "/services": { get: { operationId: "list_services", summary: "Services this business offers", responses: { "200": { description: "Service list and booking policy" } } } },
      "/availability": {
        get: {
          operationId: "list_availability",
          summary: "Open times",
          parameters: [
            { name: "from", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "to", in: "query", schema: { type: "string", format: "date-time" } },
          ],
          responses: { "200": { description: "Open slots. No customer data." } },
        },
      },
      "/bookings": {
        post: {
          operationId: "request_booking",
          summary: "Request a time for a customer",
          parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: bookingSchema } } },
          responses: { "202": { description: "Accepted. status is pending_approval or confirmed." } },
        },
      },
    },
  };
}

export function agentBookingMcpManifest(origin: string, token: string, profile: DiscoveryProfile): Record<string, unknown> {
  const base = `${origin}/api/agent-book/${encodeURIComponent(token)}`;
  return {
    protocol: "mcp-tool-manifest",
    version: "2026-12-01",
    live: false,
    note: "A description of tools an agent can call over HTTPS. Nodwright does not run an MCP session for this link.",
    businessName: profile.businessName,
    bookingPolicy: profile.bookingPolicy,
    tools: [
      { name: "list_services", description: "List services, the disclosure, and whether bookings wait for a person.", method: "GET", url: `${base}/services`, inputSchema: { type: "object", properties: {} } },
      {
        name: "list_availability",
        description: "List open appointment times. The response has no customer names or contact details.",
        method: "GET",
        url: `${base}/availability`,
        inputSchema: { type: "object", properties: { from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" } } },
      },
      {
        name: "request_booking",
        description: "Request a booking. It stays pending for a person at the business unless auto-confirm is on. Identify yourself. Acknowledge the disclosure.",
        method: "POST",
        url: `${base}/bookings`,
        inputSchema: bookingSchema,
      },
    ],
  };
}

export function agentBookingLlmsTxt(origin: string, token: string, profile: DiscoveryProfile): string {
  const base = `${origin}/api/agent-book/${encodeURIComponent(token)}`;
  const services = profile.services.length
    ? profile.services.map((s) => `- ${s.label}${s.durationMinutes ? ` (${s.durationMinutes} min)` : ""}${s.priceCents != null ? ` — ${s.priceCents} cents` : ""}`).join("\n")
    : "- Ask the business which service the customer needs.";
  const policy = profile.bookingPolicy === "auto_confirm"
    ? "This business has turned on automatic confirmation. A valid request is recorded as confirmed. No message is sent to the customer by this call."
    : "A request is not an appointment. It stays pending until a person at the business confirms it.";
  return `# Book with ${profile.businessName}

> ${profile.disclosure}

${policy}

## Services

${services}

Time zone: ${profile.timezone}

## How to call

- [Service list](${base}/services)
- [Open times](${base}/availability)
- [OpenAPI](${base}/openapi.json)
- [Tool manifest](${base}/mcp.json)
- Request a booking: POST ${base}/bookings

Send Idempotency-Key (or clientRef) so a retry does not create a second request.
Send agentName. Set disclosureAck to true only after the customer has been shown the disclosure.
Do not send card numbers, government ids, or another customer's data.
`;
}

// Next.js instrumentation hook: starts OTel in the nodejs runtime when a
// collector endpoint is configured (without OTEL_EXPORTER_OTLP_ENDPOINT that part
// is a no-op), and logs whether the communication ledger keyring is configured.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initOtel, logContactKeyringStatus, logger } = await import("@wos/core");
    await initOtel("nodwright-web");
    // Outbound email/SMS consults the communication ledger once it is adopted: report at startup whether its keyring is configured.
    logContactKeyringStatus(logger);
  }
}

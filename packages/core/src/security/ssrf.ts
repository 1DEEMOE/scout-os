/**
 * Outbound fetches must hit an allowlisted https host. User-supplied URLs are not fetched.
 * The product calls two public NOAA hosts directly: api.weather.gov (NWS alerts)
 * and www.spc.noaa.gov (SPC storm-report CSVs).
 */
const ALLOWED_HOSTS = new Set(["api.weather.gov", "www.spc.noaa.gov"]);

export class UnsafeUrlError extends Error {
  readonly code = "UNSAFE_URL";
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

/**
 * Fetches an allowlisted URL and does not follow redirects blindly.
 * Each hop is checked again. A redirect to any other host is rejected.
 */
export async function fetchAllowlisted(
  raw: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  hops = 2,
): Promise<Response> {
  const url = assertSafeOutbound(raw);
  const res = await fetchImpl(url.toString(), { ...init, redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    if (hops <= 0) throw new UnsafeUrlError("Too many redirects");
    const location = res.headers.get("location");
    if (!location) throw new UnsafeUrlError("Redirect is missing a location");
    return fetchAllowlisted(new URL(location, url).toString(), init, fetchImpl, hops - 1);
  }
  return res;
}

export function assertSafeOutbound(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Outbound URL is not absolute");
  }
  if (url.protocol !== "https:") throw new UnsafeUrlError("Outbound URL must be https");
  if (url.username || url.password) throw new UnsafeUrlError("Outbound URL must not carry credentials");
  if (!ALLOWED_HOSTS.has(url.hostname)) throw new UnsafeUrlError(`Outbound host ${url.hostname} is not allowlisted`);
  if (url.port && url.port !== "443") throw new UnsafeUrlError("Outbound URL must use the default https port");
  return url;
}

/**
 * Operator-configured endpoints (Lead Engine adapters: WOS_PERMITS_FEED_URL
 * and friends). The host is chosen by the operator, not the end user, but the
 * URL still may not carry credentials, use http, or point at a non-default
 * port — and redirects are re-checked hop by hop, like the allowlist path.
 * Private/loopback hosts are refused: an operator URL must be a public feed.
 */
export function assertSafeOperatorUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Operator URL is not absolute");
  }
  if (url.protocol !== "https:") throw new UnsafeUrlError("Operator URL must be https");
  if (url.username || url.password) throw new UnsafeUrlError("Operator URL must not carry credentials");
  if (url.port && url.port !== "443") throw new UnsafeUrlError("Operator URL must use the default https port");
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    /^127\./.test(host) ||
    host === "::1" ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new UnsafeUrlError("Operator URL must not point at a private or loopback host");
  }
  return url;
}

export async function fetchOperatorUrl(
  raw: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  hops = 2,
): Promise<Response> {
  const url = assertSafeOperatorUrl(raw);
  const res = await fetchImpl(url.toString(), { ...init, redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    if (hops <= 0) throw new UnsafeUrlError("Too many redirects");
    const location = res.headers.get("location");
    if (!location) throw new UnsafeUrlError("Redirect is missing a location");
    return fetchOperatorUrl(new URL(location, url).toString(), init, fetchImpl, hops - 1);
  }
  return res;
}

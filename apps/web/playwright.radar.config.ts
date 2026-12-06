import base from "./playwright.config";

/**
 * Radar-only run: the web server without the background worker (the Radar spec never needs a queue worker, and the stock config's worker
 * readiness pattern no longer matches the worker's log line). A production build in mock mode is refused by the staging gate unless
 * WOS_ALLOW_PUBLIC_RELAXED_MODE=yes is set explicitly; pass it on the command line for a LOCAL run against the disposable e2e database.
 */
const [web] = (base.webServer ?? []) as NonNullable<typeof base.webServer> extends infer T ? (T extends unknown[] ? T : [T]) : never;
export default { ...base, testMatch: /radar\.spec\.ts/, webServer: [web!] };

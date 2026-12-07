# Relaxed-mode startup and sign-in rate limit: findings

## WOS_ALLOW_PUBLIC_RELAXED_MODE [measured, tested]
- **Why 503:** `next start` runs with NODE_ENV=production. The Playwright config sets WOS_MOCK_MODE=1 (mock providers). In `apps/web/src/server/staging-gate.ts`, production + mock mode (or email verification explicitly off) + no staging gate means "a relaxed deployment reachable by the internet", so the middleware answers 503 to everything except `/api/healthz`.
- **What the override relaxes:** only that 503. It runs in middleware before authentication, so it does not alter sign-in, sessions, authorization, RLS or tenant isolation, and it does not turn mock mode on (the test config does that). It does let a mock-mode app serve public pages and the API.
- **Defect found (fixed):** the override was a bare `=yes`, so setting it by mistake on a real deployment would have made a public mock deployment answer requests. It is now honoured **only if `APP_ORIGIN` is a loopback host** (localhost, 127.0.0.1, [::1], *.localhost). On any real hostname it is ignored and the app still answers 503.
- **Permitted environments:** local test runs only. The staging worker boundary also refuses it (`worker-boundary.ts`). The Playwright config now sets it itself next to a localhost `APP_ORIGIN`, so no command-line flag is needed.
- **Production configuration:** not rejected at boot, but inert (see above). No deploy file sets it.
- **Regression tests:** `staging-gate.test.ts` (loopback honoured; undefined, real, look-alike origins refused), `relaxed-mode-isolation.test.ts` (flag absent from every render/env/Dockerfile/YAML file; set only in the Playwright config beside a localhost origin; look-alike hosts such as `localhost.evil.example` and `127.0.0.1.nip.io` rejected).

## Sign-in rate-limit failure [measured, diagnosed]
- **Limiter:** better-auth, database-backed, `/sign-in/email` max 10 per 60 s per client. Every browser request in the suite comes from 127.0.0.1, so all specs share one counter.
- **Cause:** shared state between specs. The suite has about 70 sign-in call sites in a ~11-minute single-worker run; the helper waits 11 s up to 4 times when throttled, which can exceed the 60 s test budget late in a run. It is not an application defect, and the limiter behaved as designed.
- **Fix:** the test budget was raised (60 s to 150 s); the limiter is untouched. `signin-rate-limit-config.test.ts` asserts the limiter is enabled, database-backed, still 10 per 60 s, and has no environment switch.
- **Unresolved:** a cleaner fix is reusing signed-in sessions across specs (storageState), which would also shorten the suite. Not done.

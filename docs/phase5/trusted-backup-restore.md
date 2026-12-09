# Trusted PG17 backup/restore and exposure assessment (S31)

## Status
- A **trusted, integrity-verified PG17 client** was NOT obtained in this session. Doing so needs a download/install that I did not do without your permission. [U]
- Available now: system `pg_dump` 16.15 (Ubuntu package) and an embedded PG17.12 server (npm `@embedded-postgres`, server binaries only). A PG16 client dumping a PG17 server is unsupported, so a PG17 dump/restore drill is **not claimed**.
- PG16 dump/restore with the system client is covered by `docs/phase4/database-init-and-restore.md` and `scripts/phase4-fingerprint.sql` (fingerprint diff after restore).

## Exposure assessment: earlier third-party PyPI `postgresql-binaries` 17.11 tooling
Evidence only; I do not assume compromise and I cannot prove absence.
- Wheel sha256 `a222525752d64f8788693f559f736d6de130cc973f28c99badffff69e2cf2224` (11.5 MB). Contents: `__init__.py` (extracts the bundled tarball with `filter="data"`), `py.typed`, dist-info, `postgresql-17.11.0-x86_64-unknown-linux-gnu.tar.gz`. The 5 RECORD hashes match — this only proves the wheel is self-consistent, not that it is the genuine publisher build. [V]
- `pg_dump`, `pg_restore`, `psql` link only libpq, libzstd, liblz4, libcrypto, libz, libc, libm, libreadline; no libcurl; the only URL strings are postgresql.org. [V]
- Session environment holds AWS-style variables whose values are 14 characters (look like placeholders, not real credentials); values were not printed. [V]
- Not done: comparison to PyPI's published digest (fetch was refused by the egress allowlist); dynamic/network tracing. [U]
- Data exposure: the tooling only ever touched disposable local databases with synthetic data; no production database or secret was reachable from it. [V]
Conclusion: **compromise not shown; not excluded.** Treat output from that tool as untrusted for any production purpose and do not reuse it.

## Owner-run trusted procedure (recommended, not executed)
1. Install the PGDG apt repository with its signing key verified against the published fingerprint (or use your managed provider's PG17 client/image), `apt install postgresql-client-17`.
2. `pg_dump --format=custom --no-owner` from a read-only role (`wos_backup`) to an encrypted location; record sha256 of the dump.
3. Restore into an empty PG17 database as owner; run `scripts/phase4-fingerprint.sql` on both; diff must be empty (known benign normalizations are documented in the script header).
4. Run `scripts/phase5-release-rehearsal.sh` against the restored copy before any migration on production.
Decision D6 in `decision-register.md`.

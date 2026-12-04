import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const composePath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../docker-compose.yml");

describe("local docker compose", () => {
  const text = readFileSync(composePath, "utf8");

  it("publishes Postgres 17 (matching CI and production) and Redis only on 127.0.0.1", () => {
    // Version pin: render.yaml postgresMajorVersion "17" and the CI service
    // image are production truth; local must match so dump/restore behaviour
    // (e.g. the transaction_timeout restore issue) reproduces faithfully.
    expect(text).toMatch(/image:\s*postgres:17\b/);
    expect(text).toMatch(/image:\s*redis:7\.2\.4-alpine\b/);
    expect(text).toContain('"127.0.0.1:5432:5432"');
    expect(text).toContain('"127.0.0.1:6379:6379"');
    expect(text).not.toMatch(/0\.0\.0\.0:\d+/);
    expect(text).not.toMatch(/-\s*"\d+:\d+"/);
  });

  it("requires POSTGRES_PASSWORD from the environment and does not embed one", () => {
    const assignment = text.split("\n").find((line) => /^\s*POSTGRES_PASSWORD:/.test(line));
    expect(assignment).toMatch(/^\s*POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD:\?[^}]+\}\s*$/);
    expect(text).not.toMatch(/POSTGRES_PASSWORD:\s*['"][^'"]+['"]/);
  });
});

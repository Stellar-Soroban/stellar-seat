// Regression check: the account overview must not show invented numbers. The
// dashboard used to hardcode "+0% from last month", "0%" occupation, and a
// per-event "$5,678" / "81%" in the events table. Dependency-free: it inspects
// the page source, since the repo has no component test harness.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../src/app/account/page.tsx", import.meta.url),
  "utf8",
);

const HARDCODED = [
  "$5,678",
  "81%",
  "+0% from last month",
  ">0%<",
];

test("account overview has no hardcoded metric values", () => {
  const found = HARDCODED.filter((literal) => source.includes(literal));
  assert.deepEqual(
    found,
    [],
    `hardcoded dashboard metric(s) found: ${found.join(", ")}`,
  );
});

// Regression check for issue #43: soroban.updateAuction must reject a bid that
// is not positive or not strictly greater than the stored highest bid, and must
// do so before it writes the Bid row. Dependency-free: it inspects the
// procedure's source, since the repo has no test runner or database fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Reads the router with full-line comments removed, so commented-out code
// cannot satisfy a check.
const source = readFileSync(
  new URL("../src/server/api/routers/soroban.ts", import.meta.url),
  "utf8",
).replace(/^\s*\/\/.*$/gm, "");

test("updateAuction rejects non-positive and non-increasing bids before writing", () => {
  // Returns the source of updateAuction: from its name up to the next procedure.
  const start = source.indexOf("updateAuction: publicProcedure");
  assert.notEqual(start, -1, "procedure updateAuction not found");
  const next = source.indexOf(
    ": publicProcedure",
    start + "updateAuction: publicProcedure".length,
  );
  const body = source.slice(start, next === -1 ? undefined : next);

  const write = body.indexOf("ctx.db.bid.create");
  assert.notEqual(write, -1, "updateAuction must write the Bid row");

  const positive = body.indexOf("input.highestBid > 0");
  assert.notEqual(
    positive,
    -1,
    "updateAuction must reject non-positive bids (highestBid > 0)",
  );
  assert.ok(
    positive < write,
    "the positive-bid check must run before ctx.db.bid.create",
  );

  const read = body.indexOf("ctx.db.assetAuction.findUnique");
  const compare = body.indexOf("input.highestBid <= Number(auction.highestBid");
  assert.notEqual(
    compare,
    -1,
    "updateAuction must reject bids that do not exceed the stored highestBid",
  );
  assert.ok(
    read !== -1 && read < compare && compare < write,
    "the highestBid check must run after reading the auction and before ctx.db.bid.create",
  );
});

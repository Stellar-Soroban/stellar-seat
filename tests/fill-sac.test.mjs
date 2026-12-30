// Runs scripts/fill_sac.cjs with a stub `stellar` on PATH and a stub Prisma
// client, so it needs no network, no database and no real key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(
  new URL("../scripts/fill_sac.cjs", import.meta.url),
);
const SECRET = "STUB_SECRET_NOT_A_REAL_KEY";
const ASSETS = 101 * 6;

// Records each upsert and the disconnect.
const PRISMA_STUB = `
const Module = require("module");
const { appendFileSync } = require("fs");
const log = (entry) =>
  appendFileSync(process.env.STUB_DB_LOG, JSON.stringify(entry) + "\\n");
class PrismaClient {
  stellaAssetContract = { upsert: async (args) => log(args) };
  $disconnect = async () => log("disconnect");
}
const load = Module._load;
Module._load = (request, ...rest) =>
  request === "@prisma/client" ? { PrismaClient } : load(request, ...rest);
`;

// Records each command line, then runs the given shell lines.
function runScript(deploy) {
  const dir = mkdtempSync(join(tmpdir(), "fill-sac-"));
  try {
    const cli = join(dir, "stellar");
    writeFileSync(
      cli,
      `#!/bin/sh
echo "$*" >> "$STUB_CLI_LOG"
[ "$STELLAR_ACCOUNT" = "${SECRET}" ] || { echo "no source account" >&2; exit 2; }
for asset; do :; done
if [ "$2" = id ]; then echo "C-$asset"; exit 0; fi
${deploy}
`,
    );
    chmodSync(cli, 0o755);
    const prismaStub = join(dir, "prisma-stub.cjs");
    writeFileSync(prismaStub, PRISMA_STUB);
    const cliLog = join(dir, "cli.log");
    const dbLog = join(dir, "db.log");

    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--require", prismaStub, SCRIPT],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}${delimiter}${process.env.PATH}`,
          ISSUER_PRIVATE_KEY: SECRET,
          ISSUER_PUBLIC_KEY: "GSTUB",
          STUB_CLI_LOG: cliLog,
          STUB_DB_LOG: dbLog,
        },
      },
    );
    const lines = (file) =>
      existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    return {
      status,
      output: stdout + stderr,
      commands: lines(cliLog),
      db: lines(dbLog).map((line) => JSON.parse(line)),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const assertSecretHidden = ({ commands, output }) => {
  assert.ok(commands.length > 0, "the stub CLI was never called");
  assert.ok(!commands.join("\n").includes(SECRET), "secret on a command line");
  assert.ok(!output.includes(SECRET), "secret in the output");
};

test("stores every deployed contract and disconnects", () => {
  // The real CLI reports progress on stderr when a deploy succeeds.
  const run = runScript('echo "Deployed!" >&2; echo "C-$asset"');
  assert.equal(run.status, 0, run.output);
  assert.equal(run.db.length, ASSETS + 1);
  assert.deepEqual(run.db[0], {
    where: { address: "C-ENTRYXX00000:GSTUB" },
    create: {
      code: "ENTRYXX00000",
      issuer: "GSTUB",
      address: "C-ENTRYXX00000:GSTUB",
    },
    update: { code: "ENTRYXX00000", issuer: "GSTUB" },
  });
  assert.equal(run.db.at(-1), "disconnect");
  assertSecretHidden(run);
});

test("looks up the address of a contract that already exists", () => {
  const run = runScript(
    'echo "HostError: Error(Storage, ExistingValue)" >&2; exit 1',
  );
  assert.equal(run.status, 0, run.output);
  assert.equal(run.db.length, ASSETS + 1);
  assertSecretHidden(run);
});

test("a failed deploy fails the run without printing the secret", () => {
  const run = runScript('echo "bad account $STELLAR_ACCOUNT" >&2; exit 1');
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /bad account \[redacted\]/);
  assert.deepEqual(run.db, ["disconnect"]);
  assertSecretHidden(run);
});

const { execFile } = require("child_process");
const { promisify } = require("util");
const { PrismaClient } = require("@prisma/client");

const execFileAsync = promisify(execFile);
const prisma = new PrismaClient();

const issuerSecretKey = process.env.ISSUER_PRIVATE_KEY;
const issuerPublicKey = process.env.ISSUER_PUBLIC_KEY;

/**
 * Issuer Accounts are limited to 4096 unique Events (HEXADECIMAL 3 bytes),
 * each with 65,536 unique Tickets (HEXADECIMAL 4 bytes)
 * @param eventSequence
 * @param ticketSequence
 * @param size
 * MEDIUM: 3 event-bytes + 4 bytes (4096 unique tickets)
 * LARGE: 3 event-bytes + 5 bytes (65,536 unique tickets)
 * X-LARGE: 3 bytes + 6 bytes (16,777,216 unique tickets)
 * @returns string
 */
function createUniqueAssetCode(
  eventSequence, // : number,
  ticketSequence, //: number,
  size, //: "medium" | "large" | "x-large",
) {
  // All assets start with ENTRY
  let code = "ENTRY";
  let uniqueTciketsSize = 4;
  if (size === "large") {
    code = "ENTR";
    uniqueTciketsSize = 5;
  } else if (size === "x-large") {
    code = "TIX";
    uniqueTciketsSize = 6;
  }

  // Add event sequence number in HEX
  code += eventSequence.toString(16).toUpperCase().padStart(3, "X");
  // Add sequence number in HEX
  code += ticketSequence
    .toString(16)
    .toUpperCase()
    .padStart(uniqueTciketsSize, "0");

  return code;
}

// The CLI can echo its source account in an error, so never print it as is.
function redactSecret(text) {
  return issuerSecretKey
    ? String(text).replaceAll(issuerSecretKey, "[redacted]")
    : String(text);
}

/**
 * Runs the Stellar CLI without a shell and returns the contract address it
 * prints. The CLI reads the source account from STELLAR_ACCOUNT, which keeps
 * the secret key out of the command line. Only the exit code decides success:
 * the CLI also writes progress messages to stderr.
 */
async function runStellar(args) {
  const { stdout } = await execFileAsync("stellar", args, {
    env: { ...process.env, STELLAR_ACCOUNT: issuerSecretKey },
  });
  const address = stdout.trim();
  if (!address) {
    throw new Error(`stellar ${args.join(" ")} printed no contract address`);
  }
  return address;
}

async function deployAssetContract(
  eventSequence, // : number,
  ticketSequence, //: number,
) {
  const assetCode = createUniqueAssetCode(
    eventSequence,
    ticketSequence,
    "medium",
  );
  const options = [
    "--network",
    "testnet",
    "--asset",
    `${assetCode}:${issuerPublicKey}`,
  ];

  let address;
  try {
    address = await runStellar(["contract", "asset", "deploy", ...options]);
    console.log(`Deployed ${assetCode}, Address: ${address}`);
  } catch (error) {
    // `contract id asset` computes the address without checking that the
    // contract exists, so only use it when the deploy says that it does.
    if (!/ExistingValue|already exists/.test(error.stderr)) throw error;
    console.log(`Attempting to fetch existing SAC`);
    address = await runStellar(["contract", "id", "asset", ...options]);
    console.log(`Fetched ${assetCode}, Address: ${address}`);
  }
  return { code: assetCode, issuer: issuerPublicKey, address };
}

async function main() {
  if (!issuerSecretKey || !issuerPublicKey) {
    throw new Error("ISSUER_PRIVATE_KEY and ISSUER_PUBLIC_KEY must be set");
  }

  for (let eventSequence = 0; eventSequence <= 100; eventSequence++) {
    for (let ticketSequence = 0; ticketSequence <= 5; ticketSequence++) {
      console.log(
        `Deploying Asset Contract for Event: ${eventSequence}, Ticket: ${ticketSequence}`,
      );
      const { code, issuer, address } = await deployAssetContract(
        eventSequence,
        ticketSequence,
      );
      await prisma.stellaAssetContract.upsert({
        where: { address },
        create: { code, issuer, address },
        update: { code, issuer },
      });
    }
  }
  console.log("All asset contracts deployed and stored successfully.");
}

main()
  .catch((error) => {
    console.error("An error occurred:", redactSecret(error.stack ?? error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

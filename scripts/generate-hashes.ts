/**
 * One-time script to generate bcrypt hashes for admin credentials.
 * Run with: npm run generate-hashes
 *
 * Copy the output values into your .env file as:
 *   ADMIN_ID_HASH=<hash1>
 *   ADMIN_PASSWORD_HASH=<hash2>
 *
 * NEVER store plain-text credentials in any file.
 */

import bcrypt from "bcryptjs";
import crypto from "crypto";

const SALT_ROUNDS = 12;

async function main() {
  const adminId = process.env.PLAIN_ADMIN_ID;
  const adminPassword = process.env.PLAIN_ADMIN_PASSWORD;

  if (!adminId || !adminPassword) {
    console.error(
      "Usage: PLAIN_ADMIN_ID=<id> PLAIN_ADMIN_PASSWORD=<password> npm run generate-hashes"
    );
    console.error(
      "\nExample: PLAIN_ADMIN_ID=kwsaiworkforce PLAIN_ADMIN_PASSWORD=kws229177aiworkforce npm run generate-hashes"
    );
    process.exit(1);
  }

  console.log("\n🔐  Generating bcrypt hashes (salt rounds: 12)...\n");

  const [idHash, passwordHash] = await Promise.all([
    bcrypt.hash(adminId, SALT_ROUNDS),
    bcrypt.hash(adminPassword, SALT_ROUNDS),
  ]);

  const jwtSecret = crypto.randomBytes(32).toString("hex");

  console.log("Add these values to your .env file:\n");
  console.log(`ADMIN_ID_HASH=${idHash}`);
  console.log(`ADMIN_PASSWORD_HASH=${passwordHash}`);
  console.log(`JWT_SECRET=${jwtSecret}`);
  console.log(
    "\n⚠️  Do NOT commit your .env file. Keep these values secret.\n"
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

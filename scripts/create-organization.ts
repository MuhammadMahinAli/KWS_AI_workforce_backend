import "dotenv/config";
import mongoose from "mongoose";
import { createOrganization } from "../src/workforce/identity";

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri || !process.argv[2] || !process.stdout.isTTY) {
    throw new Error("Interactive setup requires a MongoDB URI and name");
  }
  await mongoose.connect(uri);
  try {
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const result = await createOrganization({ name: process.argv[2] });
    console.log("Save this one-time owner credential in a private secret manager.");
    console.log(JSON.stringify(result));
  } finally {
    await mongoose.disconnect();
  }
}
main().catch(() => {
  console.error("Tenant setup failed. Check the organization name, private terminal and MongoDB replica set.");
  process.exitCode = 1;
});

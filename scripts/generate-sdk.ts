import { readFile, writeFile } from "node:fs/promises";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";
import { createWorkforceRouter } from "../src/workforce/api";
import { getSpecification } from "../src/workforce/contract";

async function generate() {
  // Route declarations register their schemas without connecting to a database.
  createWorkforceRouter();
  const json = JSON.stringify(getSpecification(), null, 2) + "\n";
  const nodes = await openapiTS(Buffer.from(json), {
    alphabetize: true,
    defaultNonNullable: false,
  });
  const outputs = {
    "sdk/openapi.json": json,
    "sdk/schema.d.ts": COMMENT_HEADER + astToString(nodes),
  };

  for (const [file, content] of Object.entries(outputs)) {
    if (process.argv.includes("--check")) {
      if (await readFile(file, "utf8") !== content) {
        throw new Error(`${file} is stale. Run npm run generate:sdk and commit both generated files.`);
      }
    } else {
      await writeFile(file, content);
    }
  }
}

void generate().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

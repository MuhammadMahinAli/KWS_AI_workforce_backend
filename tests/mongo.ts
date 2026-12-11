import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    testMongoUri: string;
  }
}

export default async function setup(project: TestProject) {
  const mongo = await MongoMemoryReplSet.create({
    binary: { version: "7.0.50" },
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  project.provide("testMongoUri", mongo.getUri());
  return async () => { await mongo.stop(); };
}

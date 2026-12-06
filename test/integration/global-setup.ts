import { readdirSync, readFileSync } from "node:fs";

import { Client } from "pg";
import type { TestProject } from "vitest/node";

import { databaseConnection, removeTestUsers, TEST_SCHEMA } from "./local-backend.ts";

/*
 * Integration tests run against the local Amplify stack (`mise run dev`), but never against
 * its app tables: each run builds its own schema from migrations/, and the API runs with that
 * schema as its search_path. Only sign-in accounts are shared (the auth schema is the
 * platform's); test accounts are removed before the run (leftovers from an interrupted one)
 * and after.
 */

declare module "vitest" {
  export interface ProvidedContext {
    /** One key for the run, so rows one file sealed open in the next (the sweeps read all). */
    messageKey: string;
  }
}

const migrations = new URL("../../migrations/", import.meta.url);

async function connect() {
  const client = new Client({ host: "127.0.0.1", ...(await databaseConnection()) });
  await client.connect();
  return client;
}

async function dropSchema() {
  const client = await connect();
  try {
    await client.query(`drop schema if exists ${TEST_SCHEMA} cascade`);
  } finally {
    await client.end();
  }
}

/** Applies every migration, in order, to a fresh test schema. */
async function buildSchema() {
  const client = await connect();
  try {
    await client.query(`drop schema if exists ${TEST_SCHEMA} cascade`);
    await client.query(`create schema ${TEST_SCHEMA}`);
    await client.query(`set search_path to ${TEST_SCHEMA}`);
    for (const file of readdirSync(migrations)
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      // Migrations name "public" in places; here that's the test schema.
      const sql = readFileSync(new URL(file, migrations), "utf8").replaceAll("public.", "");
      await client.query(sql);
    }
  } finally {
    await client.end();
  }
}

export async function setup(project: TestProject) {
  await removeTestUsers();
  await buildSchema();
  project.provide(
    "messageKey",
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  );
}

export async function teardown() {
  await dropSchema();
  await removeTestUsers();
}

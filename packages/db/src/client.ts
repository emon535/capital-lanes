import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDb>["db"];

/**
 * One pool per process. The VPS Postgres allows ~30 connections across web, api and worker,
 * so the API keeps its pool small.
 */
export function createDb(url: string, opts: { max?: number; appName?: string } = {}) {
  const sqlClient = postgres(url, {
    max: opts.max ?? 5,
    idle_timeout: 30,
    connect_timeout: 10,
    connection: { application_name: opts.appName ?? "capitallanes" },
    onnotice: () => {},
  });
  const db = drizzle(sqlClient, { schema });
  return { db, sql: sqlClient, close: () => sqlClient.end({ timeout: 5 }) };
}

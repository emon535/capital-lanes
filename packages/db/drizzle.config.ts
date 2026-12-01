import { defineConfig } from "drizzle-kit";

// `pnpm --filter @capitallanes/db generate` writes a new SQL migration into ./drizzle after
// schema.ts changes. Review it, commit it. Never edit a migration that has shipped.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  casing: "snake_case",
});

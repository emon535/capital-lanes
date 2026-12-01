import { createDb } from "@capitallanes/db";
import { mapsEnabled, quoteForJourney } from "@capitallanes/maps";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import { stubProvider } from "./payments/provider";
import { worldpayProvider } from "./payments/worldpay";

const config = loadConfig();
const { db, close } = createDb(config.databaseUrl, { max: 8, appName: "capitallanes-api" });
const payments = config.worldpay ? worldpayProvider(config.worldpay) : stubProvider;
const app = buildApp({ db, config, quote: quoteForJourney, payments });

if (!mapsEnabled()) app.log.warn("GOOGLE_MAPS_API_KEY is not set: every booking will be refused as UNPRICEABLE");
app.log.info(`payments: ${payments.name}${config.worldpay ? ` (${config.worldpay.baseUrl})` : " (no Worldpay credentials)"}`);

const shutdown = async (signal: string) => {
  app.log.info(`${signal}: shutting down`);
  await app.close();
  await close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ host: config.host, port: config.port });

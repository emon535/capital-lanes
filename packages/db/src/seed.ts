import { sql } from "drizzle-orm";
import { VEHICLE_CLASSES, VEHICLE_LABELS, VEHICLE_SPECS } from "@capitallanes/pricing";
import type { Db } from "./client";
import { vehicleClasses } from "./schema";

/** Upserts the car classes from the pricing package (the single source of truth for now). */
export async function seedVehicleClasses(db: Db) {
  const rows = VEHICLE_CLASSES.map((code, i) => ({
    code,
    label: VEHICLE_LABELS[code],
    passengers: VEHICLE_SPECS[code].passengers,
    suitcases: VEHICLE_SPECS[code].suitcases,
    handLuggage: VEHICLE_SPECS[code].handLuggage,
    sortOrder: i,
  }));
  await db
    .insert(vehicleClasses)
    .values(rows)
    .onConflictDoUpdate({
      target: vehicleClasses.code,
      set: {
        label: sql`excluded.label`,
        passengers: sql`excluded.passengers`,
        suitcases: sql`excluded.suitcases`,
        handLuggage: sql`excluded.hand_luggage`,
        sortOrder: sql`excluded.sort_order`,
        updatedAt: sql`now()`,
      },
    });
}

// Loads a seed tournament straight into the database (local development, or a one-off ECS task).
// Usage: tsx src/seed.ts <seed.json> [organizer-user-id]
import { readFile } from "node:fs/promises";
import { migrate, pool } from "./db.js";
import { publish } from "./events.js";
import { importTournament } from "./import.js";

const [file, organizer = "local-organizer"] = process.argv.slice(2);
if (!file) throw new Error("Usage: tsx src/seed.ts <seed.json> [organizer-user-id]");

await migrate();
const seed = JSON.parse(await readFile(file, "utf8"));
const { tournamentId, scheduled } = await importTournament(seed, organizer);
await publish("MatchScheduled", scheduled);
console.log(`Tournament ${tournamentId}: ${seed.teams.length} teams, ${scheduled.length} matches (organizer ${organizer})`);
await pool.end();

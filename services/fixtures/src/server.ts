import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate, pool } from "./db.js";

const applied = await migrate();
if (applied.length) console.log(JSON.stringify({ msg: "migrations applied", applied }));

const server = createApp().listen(config.port, () => {
  console.log(JSON.stringify({ msg: "fixtures service listening", port: config.port }));
});

// ECS sends SIGTERM before stopping a task (deployments, scale-in): finish requests, then exit.
process.on("SIGTERM", () => {
  console.log(JSON.stringify({ msg: "SIGTERM: draining" }));
  server.close(() => pool.end().then(() => process.exit(0)));
});

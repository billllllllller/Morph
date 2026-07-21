import { loadEnvFile } from "node:process";
import { createApp } from "./app.js";

try {
  loadEnvFile();
} catch (error) {
  if (!error || typeof error !== "object" || (error as NodeJS.ErrnoException).code !== "ENOENT") {
    throw error;
  }
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const { app, database } = createApp();

const server = app.listen(port, host, () => {
  console.log(`Morph API listening on http://${host}:${port}`);
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

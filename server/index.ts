import "dotenv/config";
import { start, configFromEnv } from "./runtime.js";

const runtime = await start(configFromEnv());
console.log(`Krikbuzz Live listening on port ${runtime.port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void runtime.close().catch(console.error));
}

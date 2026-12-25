import "dotenv/config";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { configFromEnv, start, type Config } from "../server/runtime.js";

export async function fixture(interval: number, options: Partial<Config> = {}) {
  const defaults = configFromEnv();
  const parent = new Pool({ connectionString: defaults.databaseUrl, connectionTimeoutMillis: 5000 });
  const schema = "test_" + randomUUID().replaceAll("-", "");
  try {
    await parent.query(`CREATE SCHEMA "${schema}"`);
  } catch (error) {
    await parent.end();
    throw error;
  }
  const url = new URL(defaults.databaseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  const config: Config = { ...defaults, llm: {}, redisPrefix: schema, ...options, port: 0, interval, databaseUrl: url.toString() };
  const nodes: Awaited<ReturnType<typeof start>>[] = [];
  return {
    async node() {
      const node = await start(config);
      nodes.push(node);
      return node;
    },
    async close() {
      try {
        for (const node of nodes.reverse()) await node.close();
        await parent.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await parent.end();
      }
    },
  };
}

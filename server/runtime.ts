import { createServer } from "node:http";
import express from "express";
import { Pool, type PoolClient } from "pg";
import { createClient } from "redis";
import { MatchStore, matchId, type Ball } from "./db.js";
import { cursor, LiveFeed } from "./live.js";

const channel = "krikbuzz:live";
export interface Config {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  interval: number;
}

export function configFromEnv(): Config {
  return {
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: process.env.DATABASE_URL ?? "postgres://krikbuzz:krikbuzz@127.0.0.1:5432/krikbuzz",
    redisUrl: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
    interval: 2500,
  };
}

export async function start(config: Config) {
  const pool = new Pool({ connectionString: config.databaseUrl });
  pool.on("error", error => console.error("Postgres idle connection failed", error.message));
  const redis = createClient({ url: config.redisUrl, disableOfflineQueue: true });
  const subscriber = redis.duplicate();
  redis.on("error", error => console.error("Redis publisher", error.message));
  subscriber.on("error", error => console.error("Redis subscriber", error.message));
  const store = new MatchStore(pool);
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "8kb" }));
  const server = createServer(app);
  let feed: LiveFeed | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let leader: PoolClient | undefined;
  let ticking: Promise<void> | undefined;
  let closing = false;

  const publishBall = (ball: Ball) => {
    feed?.wake();
    void redis.publish(channel, JSON.stringify({ type: "wake", seq: ball.seq })).catch(() => undefined);
  };

  const tick = async () => {
    if (!leader) {
      const candidate = await pool.connect();
      try {
        const result = await candidate.query<{ elected: boolean }>("SELECT pg_try_advisory_lock(36001002) AS elected");
        if (!result.rows[0]?.elected) {
          candidate.release();
          return;
        }
      } catch (error) {
        candidate.release(true);
        throw error;
      }
      leader = candidate;
      candidate.once("error", () => {
        if (leader === candidate) leader = undefined;
        candidate.release(true);
      });
    }
    if (closing) return;
    const ball = await store.append(undefined, config.interval);
    if (ball) publishBall(ball);
  };

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/matches", async (_req, res) => res.json(await store.list()));
  app.get("/api/matches/:id/balls", async (req, res) => {
    if (req.params.id !== matchId) return res.status(404).json({ error: "Match not found" });
    const since = cursor(req.query.since);
    if (since === null) return res.status(400).json({ error: "Invalid sequence" });
    return res.json({ balls: await store.balls(since) });
  });

  const close = async () => {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    feed?.close();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await ticking;
    if (leader) {
      const client = leader;
      leader = undefined;
      client.removeAllListeners("error");
      client.release(true);
    }
    if (subscriber.isOpen) subscriber.destroy();
    if (redis.isOpen) redis.destroy();
    await pool.end();
  };

  try {
    await store.init();
    await Promise.all([redis.connect(), subscriber.connect()]);
    feed = await LiveFeed.start(store, server);
    await subscriber.subscribe(channel, () => feed?.wake());
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (config.interval > 0) {
      timer = setInterval(() => {
        if (ticking || closing) return;
        ticking = tick().catch(error => console.error("Simulator tick failed", error))
          .finally(() => { ticking = undefined; });
      }, Math.min(100, config.interval));
    }
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listening port");
    return { close, port: address.port, store };
  } catch (error) {
    await close();
    throw error;
  }
}

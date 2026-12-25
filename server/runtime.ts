import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { Pool, type PoolClient } from "pg";
import { createClient } from "redis";
import { MatchStore, matchId, type Ball } from "./db.js";
import { cursor, LiveFeed } from "./live.js";
import { auth, seedAdmin } from "./auth.js";
import { predictionRoutes } from "./predictions.js";
import { answerMatch, createCommentary, createLlm, type LlmConfig } from "./ai.js";
import { chatRoutes, rateScript } from "./chat.js";
import { generateSummary, latestSummary } from "./summary.js";
import { pushRoutes, type PushConfig } from "./push.js";

export interface Config {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  interval: number;
  adminEmail?: string;
  adminPassword?: string;
  redisPrefix?: string;
  llm?: LlmConfig;
  push?: PushConfig;
}

export function configFromEnv(): Config {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  return {
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: process.env.DATABASE_URL ?? "postgres://krikbuzz:krikbuzz@127.0.0.1:5432/krikbuzz",
    redisUrl: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
    interval: 2500,
    adminEmail: process.env.ADMIN_EMAIL,
    adminPassword: process.env.ADMIN_PASSWORD,
    llm: { url: process.env.LLM_URL, key: process.env.LLM_KEY, model: process.env.LLM_MODEL },
    push: VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT
      ? { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY, subject: VAPID_SUBJECT }
      : undefined,
  };
}

export async function start(config: Config) {
  const prefix = config.redisPrefix ?? "krikbuzz";
  const channel = prefix + ":live";
  const pool = new Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 });
  pool.on("error", error => console.error("Postgres idle connection failed", error.message));
  const redis = createClient({ url: config.redisUrl, disableOfflineQueue: true });
  const subscriber = redis.duplicate();
  redis.on("error", error => console.error("Redis publisher", error.message));
  subscriber.on("error", error => console.error("Redis subscriber", error.message));
  const store = new MatchStore(pool);
  const account = auth(pool);
  const predictions = predictionRoutes(store);
  const push = pushRoutes(pool, config.push);
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "8kb" }));
  const server = createServer(app);
  let feed: LiveFeed | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let leader: PoolClient | undefined;
  let ticking: Promise<void> | undefined;
  let closing = false;

  const llm = createLlm(config.llm ?? {});
  const publishEvent = (event: { type: string; seq?: number }) => {
    if (closing) return;
    void redis.publish(channel, JSON.stringify(event)).catch(() => feed?.publish(event));
  };
  const comment = createCommentary(llm, publishEvent);
  const chat = chatRoutes(store, llm, async userId =>
    Number(await redis.eval(rateScript, { keys: [`${prefix}:chat:${userId}`], arguments: [randomUUID()] })) === 1,
    publishEvent);

  const publishBall = (ball: Ball) => {
    feed?.wake();
    void redis.publish(channel, JSON.stringify({ type: "wake", seq: ball.seq })).catch(() => undefined);
    comment(ball);
    if (ball.kind === "wicket") void push.wicket(ball).catch(error => console.error("Wicket alerts failed", error));
    if (ball.score.complete) {
      void generateSummary(store, llm, ball.innings).catch(error => console.error("Innings summary failed", error));
    }
  };

  const tick = async () => {
    if (!leader) {
      const candidate = await pool.connect();
      try {
        const result = await candidate.query<{ elected: boolean }>(
          "SELECT pg_try_advisory_lock(36001002, 'matches'::regclass::oid::int) AS elected");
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
  app.post("/api/auth/signup", account.signup);
  app.post("/api/auth/login", account.login);
  app.get("/api/push/key", push.key);
  app.post("/api/push/subscribe", account.requireUser, push.subscribe);
  app.post("/api/push/unsubscribe", account.requireUser, push.unsubscribe);
  app.get("/api/matches", async (_req, res) => res.json(await store.list()));
  const requireMatch: RequestHandler = (req, res, next) => {
    if (req.params.id === matchId) next();
    else res.status(404).json({ error: "Match not found" });
  };
  app.use("/api/matches/:id", requireMatch);
  app.get("/api/matches/:id/balls", async (req, res) => {
    const since = cursor(req.query.since);
    if (since === null) return res.status(400).json({ error: "Invalid sequence" });
    return res.json({ balls: await store.balls(since) });
  });
  app.get("/api/matches/:id/leaderboard", predictions.leaderboard);
  app.get("/api/matches/:id/summary", async (_req, res) => res.json({ summary: await latestSummary(store) }));
  app.post("/api/matches/:id/predictions", account.requireUser, predictions.predict);
  app.get("/api/matches/:id/chat", chat.list);
  app.post("/api/matches/:id/chat", account.requireUser, chat.post);
  app.post("/api/matches/:id/ask", async (req, res) => {
    const { question } = req.body ?? {};
    if (typeof question !== "string" || !question.trim() || question.length > 300) {
      return res.status(400).json({ error: "Enter a question between 1 and 300 characters" });
    }
    return res.json({ answer: await answerMatch(store, llm, question) });
  });
  app.post("/api/matches/:id/simulate", account.requireUser, account.requireAdmin, async (_req, res) => {
    const ball = await store.append();
    if (ball) publishBall(ball);
    res.json({ ball });
  });

  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 400 || error.status === 413) {
      res.status(error.status).json({ error: "Invalid request body" });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "Something went wrong" });
  };
  app.use(express.static(fileURLToPath(new URL("../dist/", import.meta.url))));
  app.use(handleError);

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
    await seedAdmin(pool, config.adminEmail, config.adminPassword);
    await Promise.all([redis.connect(), subscriber.connect()]);
    feed = await LiveFeed.start(store, server);
    await subscriber.subscribe(channel, message => {
      const event = JSON.parse(message) as { type: string; seq?: number };
      if (event.type === "wake") feed?.wake();
      else if (event.type === "chat" || event.type === "commentary") feed?.publish(event);
    });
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

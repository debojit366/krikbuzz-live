import type { RequestHandler } from "express";
import type { Pool } from "pg";
import { sendNotification, type PushSubscription } from "web-push";
import type { Ball } from "./db.js";

export type PushConfig = { publicKey: string; privateKey: string; subject: string };
const endpointHosts = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);

function validEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
      (endpointHosts.has(url.hostname) || url.hostname.endsWith(".notify.windows.com"));
  } catch {
    return false;
  }
}

function subscription(body: Partial<PushSubscription> | undefined): PushSubscription | null {
  if (!validEndpoint(body?.endpoint) || !body?.keys) return null;
  const { auth, p256dh } = body.keys;
  if (typeof auth !== "string" || !/^[\w-]{22}$/.test(auth) ||
      typeof p256dh !== "string" || !/^[\w-]{87}$/.test(p256dh) ||
      Buffer.from(p256dh, "base64url")[0] !== 4) return null;
  return { endpoint: body.endpoint, keys: { auth, p256dh } };
}

export function pushRoutes(pool: Pool, config?: PushConfig, send = sendNotification) {
  const key: RequestHandler = (_req, res) => { res.json({ publicKey: config?.publicKey ?? null }); };
  const subscribe: RequestHandler = async (req, res) => {
    if (!config) {
      res.status(503).json({ error: "Wicket alerts are unavailable on this server" });
      return;
    }
    const value = subscription(req.body);
    if (!value) {
      res.status(400).json({ error: "Invalid push subscription" });
      return;
    }
    await pool.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, subscription) VALUES ($1, $2, $3)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, subscription = EXCLUDED.subscription`,
      [value.endpoint, res.locals.user.id, value]);
    res.status(201).json({ subscribed: true });
  };

  const unsubscribe: RequestHandler = async (req, res) => {
    if (!validEndpoint(req.body?.endpoint)) {
      res.status(400).json({ error: "Invalid push subscription" });
      return;
    }
    await pool.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2", [req.body.endpoint, res.locals.user.id]);
    res.json({ subscribed: false });
  };

  async function wicket(ball: Ball) {
    if (!config || ball.kind !== "wicket") return;
    const payload = JSON.stringify({
      title: "Wicket!",
      body: `${ball.batter} is out. The score is ${ball.score.runs}/${ball.score.wickets}.`,
      tag: `wicket-${ball.seq}`,
    });
    let after = "";
    const batch = 20;
    while (true) {
      const result = await pool.query<{ endpoint: string; subscription: PushSubscription }>(
        "SELECT endpoint, subscription FROM push_subscriptions WHERE endpoint > $1 ORDER BY endpoint LIMIT $2", [after, batch]);
      await Promise.allSettled(result.rows.map(async row => {
        try {
          await send(row.subscription, payload, { vapidDetails: config, TTL: 90, timeout: 5000 });
        } catch (error) {
          const code = (error as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) {
            await pool.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND subscription = $2", [row.endpoint, row.subscription]);
          } else {
            console.error("Wicket notification delivery failed", code ?? "network error");
          }
        }
      }));
      if (result.rows.length < batch) return;
      after = result.rows.at(-1)!.endpoint;
    }
  }
  return { key, subscribe, unsubscribe, wicket };
}

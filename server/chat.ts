import type { RequestHandler } from "express";
import { createLlm, isAbusive } from "./ai.js";
import { matchId, type MatchStore } from "./db.js";

export type Chat = { id: string; name: string; text: string; at: string };
export const rateScript = `
local now = redis.call('TIME')
local ms = now[1] * 1000 + math.floor(now[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ms - 10000)
if redis.call('ZCARD', KEYS[1]) >= 5 then
  return 0
end
redis.call('ZADD', KEYS[1], ms, ARGV[1])
redis.call('PEXPIRE', KEYS[1], 10000)
return 1
`;

export function chatRoutes(store: MatchStore, llm: ReturnType<typeof createLlm>, reserve: (userId: string) => Promise<boolean>, emit: (event: { type: "chat"; message: Chat }) => void) {
  const list: RequestHandler = async (_req, res) => {
    const result = await store.pool.query<Chat>(
      `SELECT chat.id, users.name, chat.text, chat.created_at AS at FROM chat JOIN users ON chat.user_id = users.id
       WHERE match_id = $1 ORDER BY chat.id DESC LIMIT 50`, [matchId]);
    res.json({ messages: result.rows.reverse() });
  };

  const post: RequestHandler = async (req, res) => {
    const { text } = req.body ?? {};
    if (typeof text !== "string" || !text.trim() || text.trim().length > 300) {
      res.status(400).json({ error: "Enter a message between 1 and 300 characters" });
      return;
    }
    const user = res.locals.user;
    let allowed: boolean;
    try {
      allowed = await reserve(user.id);
    } catch {
      res.status(503).json({ error: "Chat is temporarily unavailable" });
      return;
    }
    if (!allowed) {
      res.set("Retry-After", "10").status(429).json({ error: "You can send up to five messages every ten seconds" });
      return;
    }
    if (await isAbusive(llm, text.trim())) {
      res.status(422).json({ error: "This message was blocked by moderation" });
      return;
    }
    const result = await store.pool.query<Omit<Chat, "name">>(
      "INSERT INTO chat (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, text, created_at AS at",
      [matchId, user.id, text.trim()]);
    const message = { ...result.rows[0]!, name: user.name };
    emit({ type: "chat", message });
    res.status(201).json({ message });
  };
  return { list, post };
}

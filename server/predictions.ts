import type { RequestHandler } from "express";
import { matchId, MatchStore, transaction } from "./db.js";
import { nextPredictableOver, oversPerInnings, type Bucket } from "./scoring.js";

export function predictionRoutes(store: MatchStore) {
  const predict: RequestHandler = async (req, res) => {
    const { innings, over, bucket } = req.body ?? {};
    if (!Number.isSafeInteger(innings) || innings < 1 || !Number.isInteger(over) || over < 1 || over > oversPerInnings ||
        !["0-5", "6-10", "11+"].includes(bucket)) {
      res.status(400).json({ error: "Enter an innings, over, and valid runs bucket" });
      return;
    }

    const result = await transaction(store.pool, async client => {
      const match = await store.current(client, true);
      const open = nextPredictableOver(match.score, match.last_over);
      if (!open || open.innings !== innings || open.over !== over) return "locked";
      const inserted = await client.query(
        `INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [matchId, res.locals.user.id, innings, over, bucket as Bucket]);
      return inserted.rowCount ? "saved" : "duplicate";
    });
    if (result !== "saved") {
      res.status(409).json({ error: result === "locked" ? "That over is not open for predictions" : "You already predicted this over" });
      return;
    }
    res.status(201).json({ prediction: { innings, over, bucket } });
  };

  const leaderboard: RequestHandler = async (_req, res) => {
    const result = await store.pool.query<{ id: string; name: string; points: number; predictions: number }>(
      `SELECT users.id, users.name, SUM(predictions.points)::int AS points, COUNT(*)::int AS predictions
       FROM predictions JOIN users ON predictions.user_id = users.id
       WHERE match_id = $1 AND predictions.points IS NOT NULL
       GROUP BY users.id ORDER BY points DESC, users.id LIMIT 100`, [matchId]);
    res.json({ leaderboard: result.rows.map((row, index) => ({ ...row, rank: index + 1 })) });
  };
  return { predict, leaderboard };
}

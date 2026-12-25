import { Pool, type PoolClient } from "pg";
import { applyDelivery, formatScore, newInnings, nextPredictableOver, predictionPoints, randomDelivery, teams, type Delivery, type Score } from "./scoring.js";

export const matchId = "demo";
export const pageSize = 256;
export type Ball = ReturnType<typeof makeBall>;

function makeBall(seq: number, scored: ReturnType<typeof applyDelivery>, at: string) {
  return {
    type: "ball" as const, matchId, seq, at,
    innings: scored.score.innings, over: scored.over, overComplete: scored.overComplete,
    kind: scored.kind, batter: scored.batter, runs: scored.runs, batRuns: scored.batRuns,
    extras: scored.extras, legal: scored.legal, score: formatScore(scored.score),
  };
}

export async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export class MatchStore {
  constructor(readonly pool: Pool) {}

  async init() {
    await transaction(this.pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(36001001)");
      await client.query(`
        CREATE TABLE IF NOT EXISTS matches (
          id text PRIMARY KEY,
          seq bigint NOT NULL DEFAULT 0,
          score jsonb NOT NULL,
          last_over int,
          last_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS balls (
          match_id text NOT NULL REFERENCES matches(id),
          seq bigint NOT NULL,
          innings int NOT NULL,
          over_number int NOT NULL,
          runs int NOT NULL,
          payload jsonb NOT NULL,
          PRIMARY KEY (match_id, seq)
        );
        CREATE INDEX IF NOT EXISTS balls_over ON balls (match_id, innings, over_number);
        CREATE TABLE IF NOT EXISTS users (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          email text NOT NULL UNIQUE,
          name text NOT NULL,
          password_hash text NOT NULL,
          role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin'))
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash text PRIMARY KEY,
          user_id bigint NOT NULL REFERENCES users(id),
          expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days'
        );
        CREATE TABLE IF NOT EXISTS predictions (
          match_id text NOT NULL REFERENCES matches(id),
          user_id bigint NOT NULL REFERENCES users(id),
          innings int NOT NULL,
          over_number int NOT NULL,
          bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
          points smallint,
          PRIMARY KEY (match_id, innings, over_number, user_id)
        );
        CREATE TABLE IF NOT EXISTS chat (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          match_id text NOT NULL REFERENCES matches(id),
          user_id bigint NOT NULL REFERENCES users(id),
          text text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS chat_recent ON chat (match_id, id DESC);
        CREATE TABLE IF NOT EXISTS innings_summaries (
          match_id text NOT NULL REFERENCES matches(id),
          innings int NOT NULL,
          summary jsonb NOT NULL,
          PRIMARY KEY (match_id, innings)
        );
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint text PRIMARY KEY,
          user_id bigint NOT NULL REFERENCES users(id),
          subscription jsonb NOT NULL
        );
      `);
      await client.query("INSERT INTO matches (id, score) VALUES ($1, $2) ON CONFLICT DO NOTHING", [matchId, newInnings()]);
    });
  }

  async current(client: Pool | PoolClient = this.pool, lock = false) {
    const result = await client.query<{ seq: string; score: Score; last_over: number | null; last_at: Date | null }>(
      `SELECT seq, score, last_over, last_at FROM matches WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [matchId]);
    return result.rows[0]!;
  }

  async list() {
    const row = await this.current();
    return [{ id: matchId, status: "live", teams, seq: Number(row.seq), innings: row.score.innings,
      batting: teams[(row.score.innings - 1) % 2]!.short, score: formatScore(row.score),
      predictionTarget: nextPredictableOver(row.score, row.last_over) }];
  }

  async balls(since: number, through = Number.MAX_SAFE_INTEGER, limit?: number) {
    const result = await this.pool.query<{ payload: Ball }>(
      "SELECT payload FROM balls WHERE match_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq LIMIT $4",
      [matchId, since, through, limit ?? null]);
    return result.rows.map(row => row.payload);
  }

  async append(delivery?: Delivery, minimumDelay = 0) {
    return transaction(this.pool, async client => {
      const row = await this.current(client, true);
      const now = new Date();
      if (row.last_at && now.getTime() - row.last_at.getTime() < minimumDelay) return null;
      const score = row.score.complete ? newInnings(row.score.innings + 1) : row.score;
      const scored = applyDelivery(score, delivery ?? randomDelivery());
      const ball = makeBall(Number(row.seq) + 1, scored, now.toISOString());
      await client.query(
        "INSERT INTO balls (match_id, seq, innings, over_number, runs, payload) VALUES ($1, $2, $3, $4, $5, $6)",
        [matchId, ball.seq, ball.innings, ball.over, ball.runs, ball]);
      await client.query("UPDATE matches SET seq = $2, score = $3, last_over = $4, last_at = $5 WHERE id = $1",
        [matchId, ball.seq, scored.score, ball.over, now]);
      if (ball.overComplete || ball.score.complete) {
        const total = await client.query<{ runs: number }>(
          "SELECT SUM(runs)::int AS runs FROM balls WHERE match_id = $1 AND innings = $2 AND over_number = $3",
          [matchId, ball.innings, ball.over]);
        const runs = total.rows[0]!.runs;
        await client.query(
          `UPDATE predictions SET points = CASE bucket WHEN '0-5' THEN $4::smallint WHEN '6-10' THEN $5::smallint ELSE $6::smallint END
           WHERE match_id = $1 AND innings = $2 AND over_number = $3`,
          [matchId, ball.innings, ball.over, predictionPoints("0-5", runs), predictionPoints("6-10", runs), predictionPoints("11+", runs)]);
      }
      return ball;
    });
  }
}

import type { MatchStore } from "./db.js";
import { teams } from "./scoring.js";
import type { createLlm } from "./ai.js";

export type InningsSummary = { innings: number; highlights: [string, string, string] };

async function highlights(store: MatchStore, innings: number): Promise<InningsSummary | null> {
  const result = await store.pool.query<{
    score: { runs: number; wickets: number; overs: string; complete: boolean };
    batter: string;
    bat_runs: number;
    over_number: number;
    over_runs: number;
  }>(
    `WITH innings AS MATERIALIZED (
       SELECT seq, over_number, runs, payload FROM balls WHERE match_id = 'demo' AND innings = $1
     ),
     final AS (SELECT payload->'score' AS score FROM innings ORDER BY seq DESC LIMIT 1),
     batting AS (
       SELECT payload->>'batter' AS batter, SUM((payload->>'batRuns')::int)::int AS bat_runs
       FROM innings GROUP BY batter ORDER BY bat_runs DESC, batter LIMIT 1
     ),
     overs AS (
       SELECT over_number, SUM(runs)::int AS over_runs
       FROM innings GROUP BY over_number ORDER BY over_runs DESC, over_number LIMIT 1
     )
     SELECT * FROM final CROSS JOIN batting CROSS JOIN overs`, [innings]);
  const row = result.rows[0];
  if (!row?.score.complete) return null;
  const team = teams[(innings - 1) % 2]!;
  return { innings, highlights: [
    `${team.name} finished on ${row.score.runs}/${row.score.wickets} after ${row.score.overs} overs.`,
    `Top scorer: ${row.batter} with ${row.bat_runs} ${row.bat_runs === 1 ? "run" : "runs"} off the bat.`,
    `Highest-scoring over: over ${row.over_number} yielded ${row.over_runs} ${row.over_runs === 1 ? "run" : "runs"}.`,
  ] };
}

export async function generateSummary(store: MatchStore, llm: ReturnType<typeof createLlm>, innings: number) {
  const summary = await highlights(store, innings);
  if (!summary) return;
  const reply = await llm('Order these three cricket highlights for readers. Return only {"order":[0,1,2]} with each index used once.', summary);
  const order = (reply as { order?: unknown } | null)?.order;
  if (Array.isArray(order) && order.length === 3 && order.every(index => index === 0 || index === 1 || index === 2) && new Set(order).size === 3) {
    const source = summary.highlights;
    summary.highlights = [source[order[0] as 0 | 1 | 2], source[order[1] as 0 | 1 | 2], source[order[2] as 0 | 1 | 2]];
  }
  await store.pool.query(
    "INSERT INTO innings_summaries (match_id, innings, summary) VALUES ('demo', $1, $2) ON CONFLICT DO NOTHING",
    [innings, summary]);
}

export async function latestSummary(store: MatchStore) {
  const match = await store.current();
  const completed = match.score.innings - Number(!match.score.complete);
  if (completed === 0) return null;
  const result = await store.pool.query<{ summary: InningsSummary }>(
    "SELECT summary FROM innings_summaries WHERE match_id = 'demo' AND innings = $1", [completed]);
  return result.rows[0]?.summary ?? highlights(store, completed);
}

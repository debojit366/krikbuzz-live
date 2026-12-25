export const oversPerInnings = 10;
export const teams = [
  { name: "Mumbai Meteors", short: "MUM", players: ["Arjun Mehta", "Rohan Shah", "Kabir Desai", "Vikram Patil", "Dev Joshi", "Aman Rao", "Ishaan Naik", "Neil Sethi", "Aditya Kale", "Karan Roy", "Varun Rao"] },
  { name: "Bengal Blazers", short: "BEN", players: ["Sayan Das", "Arin Ghosh", "Ritwik Sen", "Neel Dutta", "Ravi Pal", "Sourav Dey", "Anik Roy", "Indra Bose", "Avi Nath", "Rohan Paul", "Rishi Saha"] },
] as const;

export interface Score {
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  striker: number;
  nonStriker: number;
  nextBatter: number;
  complete: boolean;
}

export type Delivery =
  | { kind: "legal" | "no-ball"; batRuns: number }
  | { kind: "wide"; extras: number }
  | { kind: "wicket" };

export type Bucket = "0-5" | "6-10" | "11+";
const buckets: Bucket[] = ["0-5", "6-10", "11+"];

export function newInnings(innings = 1): Score {
  return { innings, runs: 0, wickets: 0, legalBalls: 0, striker: 0, nonStriker: 1, nextBatter: 2, complete: false };
}

export function applyDelivery(previous: Score, delivery: Delivery) {
  const score = { ...previous };
  if (score.complete) throw new Error("Innings is complete");
  const over = Math.floor(score.legalBalls / 6) + 1;
  const legal = delivery.kind === "legal" || delivery.kind === "wicket";
  const batRuns = "batRuns" in delivery ? delivery.batRuns : 0;
  const extras = delivery.kind === "wide" ? delivery.extras : Number(delivery.kind === "no-ball");
  const runs = batRuns + extras;
  const batter = teams[(score.innings - 1) % 2]!.players[score.striker]!;
  score.runs += runs;
  score.legalBalls += Number(legal);

  if (delivery.kind === "wicket") {
    score.wickets++;
    if (score.wickets < 10) score.striker = score.nextBatter++;
  }
  const changeEnds = () => {
    [score.striker, score.nonStriker] = [score.nonStriker, score.striker];
  };
  const crossed = delivery.kind === "wide" ? extras - 1 : batRuns;
  if (crossed % 2 === 1) changeEnds();
  const overComplete = legal && score.legalBalls % 6 === 0;
  if (overComplete) changeEnds();
  score.complete = score.wickets === 10 || score.legalBalls === oversPerInnings * 6;

  return { score, over, overComplete, runs, batRuns, extras, legal, batter, kind: delivery.kind };
}

export function formatScore(score: Score) {
  return {
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: score.legalBalls,
    overs: `${Math.floor(score.legalBalls / 6)}.${score.legalBalls % 6}`,
    runRate: score.legalBalls ? Number((score.runs * 6 / score.legalBalls).toFixed(2)) : 0,
    complete: score.complete,
  };
}

// The first delivery, including an illegal delivery, locks an over.
export function nextPredictableOver(score: Pick<Score, "innings" | "legalBalls" | "complete">, lastDeliveryOver: number | null) {
  if (score.complete) return { innings: score.innings + 1, over: 1 };
  const currentOver = Math.floor(score.legalBalls / 6) + 1;
  return currentOver === lastDeliveryOver
    ? currentOver < oversPerInnings ? { innings: score.innings, over: currentOver + 1 } : null
    : { innings: score.innings, over: currentOver };
}

export function predictionPoints(bucket: Bucket, runs: number): number {
  const actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
  const distance = Math.abs(buckets.indexOf(bucket) - actual);
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

export function randomDelivery(random = Math.random): Delivery {
  const roll = random();
  if (roll < 0.04) return { kind: "wide", extras: 1 };
  if (roll < 0.06) return { kind: "no-ball", batRuns: 0 };
  if (roll < 0.125) return { kind: "wicket" };
  const runs = [0, 0, 0, 1, 1, 1, 2, 2, 3, 4, 4, 6];
  return { kind: "legal", batRuns: runs[Math.floor(random() * runs.length)]! };
}

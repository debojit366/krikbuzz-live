import { useEffect, useState } from "react";
import { nextPredictableOver } from "../server/scoring.js";
import { api, errorMessage, type Ball, type Chat, type LiveMessage, type Match } from "./api.js";

type Connection = "Connecting" | "Live" | "Reconnecting" | "Offline";

export function mergeChat(messages: Chat[], updates: Chat[]) {
  const byId = new Map(messages.map(message => [message.id, message]));
  for (const update of updates) byId.set(update.id, update);
  return [...byId.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).slice(-50);
}

function advance(match: Match, ball: Ball): Match {
  return {
    ...match, seq: ball.seq, innings: ball.innings, score: ball.score,
    batting: match.teams[(ball.innings - 1) % 2]!.short,
    predictionTarget: nextPredictableOver({ ...ball.score, innings: ball.innings }, ball.over),
  };
}

export function useMatch() {
  const [match, setMatch] = useState<Match | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [messages, setMessages] = useState<Chat[]>([]);
  const [commentary, setCommentary] = useState<Record<number, string>>({});
  const [connection, setConnection] = useState<Connection>("Connecting");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let seq = 0;
    setError("");
    setConnection("Connecting");

    function updateChat() {
      void api<{ messages: Chat[] }>("/matches/demo/chat", { signal })
        .then(result => { if (!signal.aborted) setMessages(previous => mergeChat(previous, result.messages)); })
        .catch(() => undefined);
    }

    function connect() {
      if (signal.aborted) return;
      const url = new URL("/ws", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("matchId", "demo");
      url.searchParams.set("since", String(seq));
      const ws = new WebSocket(url);
      socket = ws;
      ws.onopen = () => {
        updateChat();
        setConnection("Live");
      };
      ws.onmessage = event => {
        if (signal.aborted) return;
        const data = JSON.parse(event.data) as LiveMessage;
        if (data.type === "chat") {
          setMessages(previous => mergeChat(previous, [data.message]));
        } else if (data.type === "commentary") {
          setCommentary(previous => {
            const recent = Object.entries(previous).filter(([key]) => Number(key) > seq - 60);
            return { ...Object.fromEntries(recent), [data.seq]: data.text };
          });
        } else if (data.type === "ball" && data.seq > seq) {
          if (data.seq !== seq + 1) {
            ws.close(4000, "Ball sequence gap");
            return;
          }
          seq = data.seq;
          failures = 0;
          setMatch(previous => previous && advance(previous, data));
          setBalls(previous => [...previous, data].slice(-60));
        }
      };
      ws.onerror = () => ws.close();
      ws.onclose = () => {
        if (signal.aborted) return;
        setConnection(navigator.onLine ? "Reconnecting" : "Offline");
        const base = Math.min(10_000, 300 * 2 ** Math.min(failures++, 6));
        retry = setTimeout(connect, Math.round(base * (0.6 + Math.random() * 0.8)));
      };
    }

    async function load() {
      const matches = await api<Match[]>("/matches", { signal });
      const demo = matches.find(candidate => candidate.id === "demo");
      if (!demo) throw new Error("The demo match is unavailable");
      seq = demo.seq;
      if (signal.aborted) return;
      setMatch(demo);
      setBalls([]);
      connect();
      const result = await api<{ balls: Ball[] }>(`/matches/demo/balls?since=${Math.max(0, demo.seq - 35)}`, { signal });
      if (!signal.aborted) {
        setBalls(previous => [...result.balls.filter(ball => ball.seq <= demo.seq), ...previous].slice(-60));
      }
    }
    void load().catch(reason => {
      if (!signal.aborted) setError(errorMessage(reason));
    });
    return () => {
      controller.abort();
      clearTimeout(retry);
      socket?.close();
    };
  }, [attempt]);

  return {
    match, balls, messages, commentary, connection, error,
    retry: () => setAttempt(value => value + 1),
    addChat: (message: Chat) => setMessages(previous => mergeChat(previous, [message])),
  };
}

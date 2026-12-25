import WS, { WebSocketServer } from "ws";
import type { Server } from "node:http";
import { MatchStore, matchId, pageSize, type Ball } from "./db.js";

export function cursor(value: unknown): number | null {
  if (value == null) return 0;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const seq = Number(value);
  return Number.isSafeInteger(seq) ? seq : null;
}

type Peer = { socket: WS; alive: boolean; since: number; pending: Ball[] | null };
const maxBufferedBytes = 512 * 1024;
const maxPendingBalls = 2048;

export class LiveFeed {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  private readonly peers = new Set<Peer>();
  private readonly commentary = new Map<number, string>();
  private reading = false;
  private dirty = false;
  private closed = false;
  private readonly heartbeat;
  private readonly reconcile;

  private constructor(private readonly store: MatchStore, private latest: number, server: Server) {
    server.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const since = cursor(url.searchParams.get("since"));
      if (url.pathname !== "/ws" || url.searchParams.get("matchId") !== matchId || since === null) {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return;
      }
      this.wss.handleUpgrade(request, socket, head, ws => {
        void this.add(ws, since).catch(error => {
          console.error("Replay failed", error);
          ws.terminate();
        });
      });
    });
    this.heartbeat = setInterval(() => {
      for (const peer of this.peers) {
        if (!peer.alive || peer.socket.bufferedAmount > maxBufferedBytes) peer.socket.terminate();
        else {
          peer.alive = false;
          peer.socket.ping();
        }
      }
    }, 15_000);
    this.reconcile = setInterval(() => this.wake(), 300);
  }

  static async start(store: MatchStore, server: Server) {
    return new LiveFeed(store, Number((await store.current()).seq), server);
  }

  private send(peer: Peer, message: string) {
    if (peer.socket.readyState !== WS.OPEN) return false;
    if (peer.socket.bufferedAmount > maxBufferedBytes) {
      peer.socket.terminate();
      return false;
    }
    peer.socket.send(message);
    return true;
  }

  private sendBall(peer: Peer, ball: Ball, message = JSON.stringify(ball)) {
    if (ball.seq <= peer.since) return true;
    if (!this.send(peer, message)) return false;
    peer.since = ball.seq;
    const line = this.commentary.get(ball.seq);
    if (line) this.send(peer, line);
    return true;
  }

  private async add(socket: WS, since: number) {
    const peer: Peer = { socket, since, alive: true, pending: [] };
    const through = this.latest;
    this.peers.add(peer);
    socket.on("close", () => this.peers.delete(peer));
    socket.on("error", () => socket.terminate());
    socket.on("pong", () => { peer.alive = true; });
    while (peer.since < through && socket.readyState === WS.OPEN) {
      const page = await this.store.balls(peer.since, through, pageSize);
      if (!page.length) throw new Error("Missing replay page");
      for (const ball of page) if (!this.sendBall(peer, ball)) return;
    }
    for (const ball of peer.pending!) if (!this.sendBall(peer, ball)) return;
    peer.pending = null;
  }

  publish(event: { type: string; seq?: number }) {
    const message = JSON.stringify(event);
    if (event.type === "commentary" && event.seq !== undefined) {
      if (this.commentary.has(event.seq)) return;
      this.commentary.set(event.seq, message);
      if (this.commentary.size > pageSize) this.commentary.delete(this.commentary.keys().next().value!);
      for (const peer of this.peers) if (peer.since >= event.seq) this.send(peer, message);
      return;
    }
    for (const peer of this.peers) this.send(peer, message);
  }

  wake() {
    this.dirty = true;
    if (this.closed || this.reading) return;
    this.reading = true;
    void this.drain().catch(error => console.error("Feed reconciliation failed", error))
      .finally(() => { this.reading = false; });
  }

  private async drain() {
    while (this.dirty && !this.closed) {
      this.dirty = false;
      const page = await this.store.balls(this.latest, undefined, pageSize);
      for (const ball of page) {
        this.latest = ball.seq;
        const message = JSON.stringify(ball);
        for (const peer of this.peers) {
          if (peer.pending === null) this.sendBall(peer, ball, message);
          else if (peer.pending.length >= maxPendingBalls) peer.socket.terminate();
          else peer.pending.push(ball);
        }
      }
      if (page.length === pageSize) this.dirty = true;
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    clearInterval(this.reconcile);
    for (const peer of this.peers) peer.socket.terminate();
    this.wss.close();
  }
}

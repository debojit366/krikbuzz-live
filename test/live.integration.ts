import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import WebSocket from "ws";
import type { Ball } from "../server/db.js";
import { fixture } from "./fixture.js";

async function until(condition: () => boolean, timeout = 12_000) {
  const stop = Date.now() + timeout;
  while (!condition()) {
    assert(Date.now() < stop, "Timed out waiting for WebSocket delivery");
    await wait(15);
  }
}

test("50 fans across two instances receive live balls in under one second and replay every missed ball", { timeout: 35_000 }, async () => {
  const setup = await fixture(2500);
  const sockets = new Set<WebSocket>();
  try {
    const a = await setup.node();
    const b = await setup.node();
    const since = Number((await a.store.current()).seq);
    const fans = Array.from({ length: 50 }, (_, index) => ({
      port: index % 2 ? a.port : b.port,
      entries: [] as { ball: Ball; latency: number; replay: boolean }[],
      socket: undefined as WebSocket | undefined,
    }));
    async function connect(fan: typeof fans[number], through = since) {
      const last = fan.entries.at(-1)?.ball.seq ?? since;
      const socket = new WebSocket(`ws://127.0.0.1:${fan.port}/ws?matchId=demo&since=${last}`);
      sockets.add(socket);
      fan.socket = socket;
      socket.on("message", raw => {
        const ball = JSON.parse(raw.toString()) as Ball;
        if (ball.type === "ball") fan.entries.push({ ball, latency: Date.now() - Date.parse(ball.at), replay: ball.seq <= through });
      });
      await once(socket, "open");
    }

    await Promise.all(fans.map(fan => connect(fan)));
    await until(() => fans.every(fan => fan.entries.length >= 2));
    const offline = fans.slice(0, 25);
    for (const fan of offline) {
      const socket = fan.socket!;
      const closed = once(socket, "close");
      socket.close();
      await closed;
    }
    await until(() => fans.slice(25).every(fan => fan.entries.length >= 4));
    const through = Number((await a.store.current()).seq);
    await Promise.all(offline.map(fan => connect(fan, through)));
    await until(() => fans.every(fan => (fan.entries.at(-1)?.ball.seq ?? 0) >= through + 1));
    const expected = (await a.store.balls(since, through + 1)).map(ball => ball.seq);
    for (const fan of fans) {
      assert.deepEqual(fan.entries.filter(entry => entry.ball.seq <= through + 1).map(entry => entry.ball.seq), expected);
      for (const entry of fan.entries.filter(entry => !entry.replay)) {
        assert.equal(entry.ball.type, "ball");
        assert(entry.latency >= 0 && entry.latency < 1000, `Ball ${entry.ball.seq} took ${entry.latency} ms`);
      }
    }
    const latest = Number((await a.store.current()).seq);
    for (const socket of sockets) socket.terminate();
    await a.close();
    await b.close();
    const restarted = await setup.node();
    const resumed = await restarted.store.current();
    assert(Number(resumed.seq) >= latest);
    await wait(2800);
    const next = await restarted.store.balls(latest);
    assert.equal(next[0]?.seq, latest + 1);
    assert.equal(next[0]?.innings, resumed.score.innings + Number(resumed.score.complete));
  } finally {
    for (const socket of sockets) socket.terminate();
    await setup.close();
  }
});

test("a live delivery committed during replay follows the missed balls exactly once", { timeout: 10_000 }, async () => {
  const setup = await fixture(0);
  let watch: WebSocket | undefined;
  let replay: WebSocket | undefined;
  let release = () => {};
  try {
    const node = await setup.node();
    const url = `ws://127.0.0.1:${node.port}/ws?matchId=demo&since=0`;
    const delivery = { kind: "legal", batRuns: 1 } as const;
    const delivered: number[] = [];
    watch = new WebSocket(url);
    watch.on("message", raw => delivered.push(JSON.parse(raw.toString()).seq));
    await once(watch, "open");
    await node.store.append(delivery);
    await node.store.append(delivery);
    await until(() => delivered.length === 2);

    let replayStarted = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const read = node.store.balls.bind(node.store);
    node.store.balls = async (since, through, limit) => {
      if (through === 2) {
        replayStarted = true;
        await gate;
      }
      return read(since, through, limit);
    };
    const received: number[] = [];
    replay = new WebSocket(url);
    replay.on("message", raw => received.push(JSON.parse(raw.toString()).seq));
    await once(replay, "open");
    await until(() => replayStarted);
    await node.store.append(delivery);
    await until(() => delivered.length === 3);
    assert.deepEqual(received, []);
    release();
    await until(() => received.length >= 3);
    assert.deepEqual(received, [1, 2, 3]);
  } finally {
    release();
    watch?.terminate();
    replay?.terminate();
    await setup.close();
  }
});

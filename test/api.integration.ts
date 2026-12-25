import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./fixture.js";

const admin = { email: "admin@example.com", password: "example-admin-password" };
const fan = { email: "fan@example.com", password: "example-fan-password", name: "Test Fan" };

function client(port: number) {
  return async (path: string, expected: number, body?: object, token?: string) => {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, expected, `${path}: ${JSON.stringify(payload)}`);
    return payload;
  };
}

test("match, auth, replay, prediction, leaderboard, and simulation contracts", async () => {
  const setup = await fixture(0, { adminEmail: admin.email, adminPassword: admin.password });
  try {
    const node = await setup.node();
    const api = client(node.port);
    assert.deepEqual(await api("/health", 200), { status: "ok" });
    const initial = await api("/matches", 200);
    assert.equal(initial[0].id, "demo");
    assert.deepEqual(initial[0].predictionTarget, { innings: 1, over: 1 });
    assert.deepEqual(await api("/matches/demo/balls?since=0", 200), { balls: [] });
    await api("/matches/missing/balls", 404);
    await api("/matches/demo/balls?since=-1", 400);

    const signup = await api("/auth/signup", 201, { ...fan, role: "admin" });
    assert.equal(signup.user.role, "fan");
    assert.equal(signup.user.email, fan.email);
    assert(!("password" in signup.user) && !("password_hash" in signup.user));
    await api("/auth/signup", 409, fan);
    await api("/auth/login", 401, { ...fan, password: "wrong-password" });
    const login = await api("/auth/login", 200, fan);
    assert.notEqual(login.token, signup.token);
    assert.deepEqual(login.user, signup.user);
    const adminLogin = await api("/auth/login", 200, admin);
    assert.equal(adminLogin.user.role, "admin");

    const ballot = { innings: 1, over: 1, bucket: "0-5" };
    await api("/matches/demo/predictions", 401, ballot);
    await api("/matches/demo/predictions", 400, { ...ballot, bucket: "12+" }, login.token);
    const concurrent = await Promise.all([
      api("/matches/demo/predictions", 201, ballot, login.token).catch(error => error),
      api("/matches/demo/predictions", 201, ballot, signup.token).catch(error => error),
    ]);
    assert.equal(concurrent.filter(value => value.prediction).length, 1);
    const duplicate = concurrent.find(value => value instanceof assert.AssertionError);
    assert(duplicate instanceof assert.AssertionError);
    assert.equal(duplicate.actual, 409);
    assert.deepEqual(await api("/matches/demo/leaderboard", 200), { leaderboard: [] });
    await api("/matches/demo/simulate", 401, {});
    await api("/matches/demo/simulate", 403, {}, login.token);

    await node.store.append({ kind: "wide", extras: 1 });
    await api("/matches/demo/predictions", 409, ballot, login.token);
    await api("/matches/demo/predictions", 201, { ...ballot, over: 2 }, login.token);
    for (let ball = 0; ball < 6; ball++) await node.store.append({ kind: "legal", batRuns: 0 });
    const leaderboard = await api("/matches/demo/leaderboard", 200);
    assert.deepEqual(leaderboard.leaderboard, [{ id: signup.user.id, name: fan.name, points: 10, predictions: 1, rank: 1 }]);
    const simulated = await api("/matches/demo/simulate", 200, {}, adminLogin.token);
    assert.equal(simulated.ball.seq, 8);
    const { balls } = await api("/matches/demo/balls?since=5", 200);
    assert.deepEqual(balls.map((ball: { seq: number }) => ball.seq), [6, 7, 8]);
    assert.equal(balls[1].score.overs, "1.0");
  } finally {
    await setup.close();
  }
});

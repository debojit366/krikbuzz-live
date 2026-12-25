import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { RequestHandler } from "express";
import type { Pool } from "pg";

const derive = promisify(scrypt);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export type User = { id: string; email: string; name: string; role: "fan" | "admin" };
type Account = User & { password_hash: string };

function publicUser(row: Account): User {
  const { id, email, name, role } = row;
  return { id, email, name, role };
}

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const hash = await derive(password, salt, 64) as Buffer;
  return salt + ":" + hash.toString("hex");
}

async function checkPassword(password: string, stored?: string) {
  const [salt, hex] = stored?.split(":") ?? ["0".repeat(32), "0".repeat(128)];
  const hash = await derive(password, salt!, 64) as Buffer;
  return timingSafeEqual(hash, Buffer.from(hex!, "hex")) && Boolean(stored);
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function validEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && emailPattern.test(value);
}

function validPassword(value: unknown): value is string {
  return typeof value === "string" && value.length >= 8 && value.length <= 128;
}

export async function seedAdmin(pool: Pool, email?: string, password?: string) {
  if (!email && !password) return;
  if (!validEmail(email) || !validPassword(password)) {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD together. The password needs 8 to 128 characters.");
  }
  const result = await pool.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, 'Match Admin', $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash WHERE users.role = 'admin'`,
    [email.toLowerCase(), await hashPassword(password)]);
  if (!result.rowCount) throw new Error("ADMIN_EMAIL is already registered as a fan");
}

export function auth(pool: Pool) {
  const session = async (account: Account) => {
    const token = randomBytes(32).toString("base64url");
    await pool.query("INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)", [digest(token), account.id]);
    return { token, user: publicUser(account) };
  };

  const signup: RequestHandler = async (req, res) => {
    const { email, password, name } = req.body ?? {};
    if (!validEmail(email) || !validPassword(password) || typeof name !== "string" || !name.trim() || name.trim().length > 60) {
      res.status(400).json({ error: "Enter an email, a name, and a password of 8 to 128 characters" });
      return;
    }
    const result = await pool.query<Account>(
      "INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING *",
      [email.toLowerCase(), name.trim(), await hashPassword(password)]);
    const account = result.rows[0];
    if (!account) {
      res.status(409).json({ error: "Email is already registered" });
      return;
    }
    res.status(201).json(await session(account));
  };

  const login: RequestHandler = async (req, res) => {
    const { email, password } = req.body ?? {};
    if (!validEmail(email) || !validPassword(password)) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    const account = (await pool.query<Account>("SELECT * FROM users WHERE email = $1", [email.toLowerCase()])).rows[0];
    if (!await checkPassword(password, account?.password_hash) || !account) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    res.json(await session(account));
  };

  const requireUser: RequestHandler = async (req, res, next) => {
    const token = /^Bearer ([\w-]{43})$/i.exec(req.get("authorization") ?? "")?.[1];
    if (token) {
      const result = await pool.query<User>(
        `SELECT users.id, users.email, users.name, users.role FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE token_hash = $1 AND expires_at > now()`, [digest(token)]);
      if (result.rows[0]) {
        res.locals.user = result.rows[0];
        next();
        return;
      }
    }
    res.status(401).json({ error: "Sign in to continue" });
  };

  const requireAdmin: RequestHandler = (_req, res, next) => {
    if (res.locals.user.role === "admin") next();
    else res.status(403).json({ error: "Admin access required" });
  };

  return { login, signup, requireUser, requireAdmin };
}

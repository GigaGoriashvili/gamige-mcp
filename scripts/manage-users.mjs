#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Lightweight .env.local loader (no extra dependency) so CLI commands work
 * cleanly when Upstash credentials are placed in .env.local.
 */
function loadDotEnvIfPresent(filename = ".env.local") {
  const fullPath = resolve(process.cwd(), filename);
  if (!existsSync(fullPath)) return;

  const content = readFileSync(fullPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnvIfPresent(".env.local");
loadDotEnvIfPresent(".env");

const REDIS_URL = (
  process.env.UPSTASH_REDIS_REST_URL ??
  process.env.KV_REST_API_URL ??
  ""
)
  .trim()
  .replace(/\/+$/, "");

const REDIS_TOKEN = (
  process.env.UPSTASH_REDIS_REST_TOKEN ??
  process.env.KV_REST_API_TOKEN ??
  ""
).trim();

const HASH_KEY = process.env.MCP_AUTH_REDIS_KEY?.trim() || "mcp:auth:tokens";

if (!REDIS_URL || !REDIS_TOKEN) {
  console.error(
    "ERROR: UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL / KV_REST_API_TOKEN) are required.",
  );
  console.error("Set them in your environment or in .env.local.");
  process.exit(1);
}

async function redisCommand(args) {
  const response = await fetch(REDIS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Upstash Redis HTTP ${response.status}`);
  }

  const body = await response.json();
  if (body.error) {
    throw new Error(`Upstash Redis error: ${body.error}`);
  }
  return body.result;
}

function generateToken() {
  return `gmg_${randomBytes(24).toString("base64url")}`;
}

function printUsage() {
  console.log("Usage:");
  console.log("  npm run user:add -- <username> [custom-token]");
  console.log("  npm run user:remove -- <username>");
  console.log("  npm run user:list");
  console.log("  npm run user:list -- --show-tokens");
}

async function main() {
  const [, , command, ...rest] = process.argv;

  if (command === "add") {
    const username = rest[0]?.trim();
    if (!username) {
      console.error("ERROR: username is required.");
      printUsage();
      process.exit(1);
    }
    const token = rest[1]?.trim() || generateToken();
    await redisCommand(["HSET", HASH_KEY, username, token]);
    console.log(`Added/updated user '${username}' in Redis hash '${HASH_KEY}'.`);
    console.log(`Token: ${token}`);
    console.log("Note: running servers refresh cached tokens within MCP_AUTH_CACHE_TTL_MS (default 60s).");
    return;
  }

  if (command === "remove") {
    const username = rest[0]?.trim();
    if (!username) {
      console.error("ERROR: username is required.");
      printUsage();
      process.exit(1);
    }
    const removed = await redisCommand(["HDEL", HASH_KEY, username]);
    if (removed > 0) {
      console.log(`Removed user '${username}' from Redis hash '${HASH_KEY}'.`);
    } else {
      console.log(`User '${username}' was not found in Redis hash '${HASH_KEY}'.`);
    }
    return;
  }

  if (command === "list") {
    const showTokens = rest.includes("--show-tokens");
    if (showTokens) {
      const flat = await redisCommand(["HGETALL", HASH_KEY]);
      if (!Array.isArray(flat) || flat.length === 0) {
        console.log(`No users found in '${HASH_KEY}'.`);
        return;
      }
      for (let i = 0; i + 1 < flat.length; i += 2) {
        console.log(`${flat[i]}: ${flat[i + 1]}`);
      }
    } else {
      const users = await redisCommand(["HKEYS", HASH_KEY]);
      if (!Array.isArray(users) || users.length === 0) {
        console.log(`No users found in '${HASH_KEY}'.`);
        return;
      }
      console.log(`Users in '${HASH_KEY}' (${users.length}):`);
      for (const user of users) {
        console.log(`  - ${user}`);
      }
    }
    return;
  }

  printUsage();
  process.exit(1);
}

main().catch((error) => {
  console.error("ERROR:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});

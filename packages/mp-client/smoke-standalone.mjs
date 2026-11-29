// Smoke test for the standalone mode of @memdecks/mp-client (#848). Not part of the package.
// Stubs the browser (window, storage, location, history, Web Locks) and a platform that
// follows the /api/games/connect contract, then walks connect, return, renewal, reuse,
// progress and sign-out.
//
//   npm run build -w @memdecks/mp-client && node packages/mp-client/smoke-standalone.mjs
import { createHash, webcrypto } from "node:crypto";
import assert from "node:assert/strict";

// ---- browser stubs ---------------------------------------------------------------------
class MemoryStorage {
  #map = new Map();
  getItem(k) { return this.#map.has(k) ? this.#map.get(k) : null; }
  setItem(k, v) { this.#map.set(k, String(v)); }
  removeItem(k) { this.#map.delete(k); }
  keys() { return [...this.#map.keys()]; }
}

const listeners = new Set();
const location = {
  origin: "https://words-tree-builder.memdecks.com",
  pathname: "/",
  search: "",
  hash: "",
  assigned: null,
  assign(url) { this.assigned = url; },
  reload() {},
};
const win = {
  localStorage: new MemoryStorage(),
  location,
  history: {
    state: null,
    replaceState(_s, _t, url) {
      const parsed = new URL(url, location.origin);
      location.pathname = parsed.pathname;
      location.search = parsed.search;
      location.hash = parsed.hash;
    },
  },
  addEventListener: (type, fn) => type === "message" && listeners.add(fn),
  removeEventListener: (type, fn) => type === "message" && listeners.delete(fn),
  setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 50)),
  clearTimeout: (id) => clearTimeout(id),
};
win.parent = win; // top-level page, no iframe
win.postMessage = () => {};
globalThis.window = win;
globalThis.crypto ??= webcrypto;

let lockQueue = Promise.resolve();
Object.defineProperty(globalThis, "navigator", {
  value: {
    language: "en",
    locks: {
      request(_name, fn) {
        const run = lockQueue.then(() => fn());
        lockQueue = run.catch(() => {});
        return run;
      },
    },
  },
  configurable: true,
});

// ---- fake platform ---------------------------------------------------------------------
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const platform = {
  codes: new Map(), // code -> { challenge, used }
  credentials: new Map(), // credential -> { used, revoked: () => bool, chain }
  saves: new Map(),
  calls: [],
  tokenTtlMs: 15 * 60_000,
  issue(chain) {
    const credential = `cred-${Math.random().toString(36).slice(2)}`;
    this.credentials.set(credential, { used: false, chain });
    const exp = Date.now() + this.tokenTtlMs;
    const payload = b64url(JSON.stringify({ sub: "user-1", gameId: "words-tree-builder", exp }));
    return { gameToken: `h.${payload}.s${Math.random()}`, expiresAt: new Date(exp).toISOString(), refreshToken: credential, gameId: "words-tree-builder" };
  },
};

globalThis.fetch = async (url, init = {}) => {
  const { pathname, searchParams } = new URL(url);
  const body = init.body ? JSON.parse(init.body) : {};
  platform.calls.push(`${init.method ?? "GET"} ${pathname}`);
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });

  if (pathname === "/api/games/connect/token") {
    const code = platform.codes.get(body.code);
    if (!code || code.used) return reply(400, { error: "invalid_grant" });
    code.used = true;
    const challenge = createHash("sha256").update(body.code_verifier).digest("base64url");
    if (challenge !== code.challenge) return reply(400, { error: "invalid_grant" });
    return reply(200, platform.issue({ revoked: false }));
  }
  if (pathname === "/api/games/connect/refresh") {
    const entry = platform.credentials.get(body.refreshToken);
    if (!entry || entry.chain.revoked) return reply(401, { error: "invalid_grant" });
    if (entry.used) {
      entry.chain.revoked = true;
      return reply(401, { error: "invalid_grant" });
    }
    entry.used = true;
    return reply(200, platform.issue(entry.chain));
  }
  if (pathname === "/api/games/connect/revoke") {
    const entry = platform.credentials.get(body.refreshToken);
    if (entry) entry.chain.revoked = true;
    return reply(200, { revoked: true });
  }
  if (pathname.startsWith("/api/games/progress/")) {
    assert.match(init.headers.Authorization, /^Bearer h\./);
    const slot = searchParams.get("slot") ?? body.slot ?? "";
    if (init.method === "PUT") {
      const saved = { gameId: "words-tree-builder", slot, state: body.state, version: body.version, updatedAt: new Date().toISOString() };
      platform.saves.set(slot, saved);
      return reply(200, saved);
    }
    return reply(200, platform.saves.get(slot) ?? null);
  }
  if (pathname.startsWith("/api/games/stats/")) {
    return reply(200, { values: { levels: 3 }, rejected: [] });
  }
  return reply(404, { error: "not found" });
};

// ---- the test --------------------------------------------------------------------------
const { initGame, StandaloneAuth } = await import("./dist/index.js");
const standalone = { gameId: "words-tree-builder", platformUrl: "https://test.memdecks.com" };
let failures = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

await step("a first visit plays without an account", async () => {
  const bridge = await initGame({ standalone, demo: true });
  assert.equal(bridge.mode, "standalone");
  assert.equal(bridge.connected, false);
  assert.equal(bridge.connectOutcome, null);
  assert.ok(bridge.session?.demo, "demo session before connecting");
  assert.deepEqual(await bridge.loadProgress("el"), { ok: false, error: "not_connected" });
});

let pending;
await step("connect() goes to /connect with an S256 challenge", async () => {
  const bridge = await initGame({ standalone });
  await bridge.connect();
  const url = new URL(location.assigned);
  assert.equal(url.origin + url.pathname, "https://test.memdecks.com/connect");
  assert.equal(url.searchParams.get("game"), "words-tree-builder");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  pending = { state: url.searchParams.get("state"), challenge: url.searchParams.get("code_challenge") };
  assert.match(pending.challenge, /^[A-Za-z0-9_-]{43}$/);
});

await step("an answer with another state is refused without an exchange", async () => {
  const saved = win.localStorage.getItem("memdecks:words-tree-builder:pending");
  platform.codes.set("code-x", { challenge: pending.challenge, used: false });
  location.hash = "#memdecks_code=code-x&state=forged";
  const calls = platform.calls.length;
  const bridge = await initGame({ standalone });
  assert.equal(bridge.connectOutcome, "failed");
  assert.equal(bridge.connected, false);
  assert.equal(location.hash, "");
  assert.equal(platform.calls.length, calls, "no token request");
  win.localStorage.setItem("memdecks:words-tree-builder:pending", saved);
});

await step("Cancel on memdecks comes back as cancelled", async () => {
  const saved = win.localStorage.getItem("memdecks:words-tree-builder:pending");
  location.hash = `#memdecks_error=access_denied&state=${pending.state}`;
  const bridge = await initGame({ standalone });
  assert.equal(bridge.connectOutcome, "cancelled");
  assert.equal(bridge.connected, false);
  win.localStorage.setItem("memdecks:words-tree-builder:pending", saved);
});

await step("the return exchanges the code and leaves no code in the address", async () => {
  platform.codes.set("code-1", { challenge: pending.challenge, used: false });
  location.hash = `#level=4&memdecks_code=code-1&state=${pending.state}`;
  const bridge = await initGame({ standalone });
  assert.equal(bridge.connectOutcome, "connected");
  assert.equal(bridge.connected, true);
  assert.equal(location.hash, "#level=4", "the game's own fragment stays");
  assert.equal(bridge.session.apiBase, "https://test.memdecks.com");
  assert.equal(bridge.session.userId, "user-1");
  assert.match(bridge.session.gameToken, /^h\./);
  location.hash = "";
});

await step("progress and stats reach the platform with the game token", async () => {
  const bridge = await initGame({ standalone });
  assert.equal(bridge.connectOutcome, null);
  assert.equal(bridge.connected, true);
  assert.deepEqual(await bridge.loadProgress("el"), { ok: true, save: null });
  const saved = await bridge.saveProgress({ slot: "el", state: { sets: { a: 3 } }, version: 1 });
  assert.equal(saved.ok, true);
  const loaded = await bridge.loadProgress("el");
  assert.deepEqual(loaded.ok && loaded.save.state, { sets: { a: 3 } });
  assert.deepEqual(await bridge.getStats({ lang: "el" }), { ok: true, values: { levels: 3 } });
});

await step("two tabs renewing at once use the credential once", async () => {
  const key = "memdecks:words-tree-builder:token";
  const stored = JSON.parse(win.localStorage.getItem(key));
  win.localStorage.setItem(key, JSON.stringify({ ...stored, expiresAt: Date.now() + 1000 }));
  const before = platform.calls.filter((c) => c.endsWith("/refresh")).length;
  const tabA = new StandaloneAuth("words-tree-builder", "https://test.memdecks.com");
  const tabB = new StandaloneAuth("words-tree-builder", "https://test.memdecks.com");
  const [a, b] = await Promise.all([tabA.token(), tabB.token()]);
  assert.ok(a && a === b, "both tabs get the same new token");
  assert.equal(platform.calls.filter((c) => c.endsWith("/refresh")).length - before, 1);
  assert.equal(tabA.connected, true);
});

await step("a refused renewal disconnects the game", async () => {
  const auth = new StandaloneAuth("words-tree-builder", "https://test.memdecks.com");
  const credential = win.localStorage.getItem("memdecks:words-tree-builder:credential");
  platform.credentials.get(credential).chain.revoked = true;
  win.localStorage.setItem("memdecks:words-tree-builder:token", JSON.stringify({ token: "h.x.y", expiresAt: 0 }));
  assert.equal(await auth.token(), null);
  assert.equal(auth.connected, false);
});

await step("sign-out revokes the credential and keeps the game's own storage", async () => {
  platform.codes.set("code-2", { challenge: "", used: false });
  const auth = new StandaloneAuth("words-tree-builder", "https://test.memdecks.com");
  await auth.connect();
  const url = new URL(location.assigned);
  platform.codes.set("code-2", { challenge: url.searchParams.get("code_challenge"), used: false });
  location.hash = `#memdecks_code=code-2&state=${url.searchParams.get("state")}`;
  assert.equal(await auth.completeConnect(), "connected");
  win.localStorage.setItem("word-trees.progress.el", "{\"v\":1}");
  await auth.disconnect();
  assert.equal(auth.connected, false);
  assert.ok(platform.calls.at(-1).endsWith("/revoke"));
  assert.equal(win.localStorage.getItem("word-trees.progress.el"), "{\"v\":1}");
});

await step("a used code cannot be exchanged twice", async () => {
  const auth = new StandaloneAuth("words-tree-builder", "https://test.memdecks.com");
  await auth.connect();
  const url = new URL(location.assigned);
  location.hash = `#memdecks_code=code-2&state=${url.searchParams.get("state")}`;
  assert.equal(await auth.completeConnect(), "failed");
  assert.equal(auth.connected, false);
});

console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);

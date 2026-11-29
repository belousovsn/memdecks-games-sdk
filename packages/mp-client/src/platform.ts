/**
 * Game saves and stats that work the same inside the memdecks iframe and on the game's
 * own address (#848, ADR 0003).
 *
 * - In the iframe the host answers bridge messages (`game:load-progress`, `game:get-stats`
 *   and so on) and names the game and the study language itself.
 * - On the game's own address, once the player has connected, the SDK calls the platform
 *   API with the game token. Pass `lang` for language-scoped stats there: no host supplies it.
 * - Before the player connects every call answers `{ ok: false, error: "not_connected" }`.
 *   Keep the progress in your own browser storage until then and merge it on connect.
 */

/** One stored save, as the platform returns it. */
export interface GameSave {
  state: unknown;
  version: number;
  updatedAt: string;
}

export type LoadProgressResult = { ok: true; save: GameSave | null } | { ok: false; error: string };

export type SaveProgressResult =
  | { ok: true; updatedAt: string }
  | { ok: false; error: string; conflict?: "version" | "stale"; current?: GameSave | null };

export type ClearProgressResult = { ok: true; deleted: boolean } | { ok: false; error: string };

export interface StatRejection {
  key: string;
  reason: string;
}

export type StatsResult =
  | { ok: true; values: Record<string, number>; rejected?: StatRejection[] }
  | { ok: false; error: string };

export interface SaveProgressInput {
  /** `""` (default) or up to 32 lowercase letters, digits, `-` and `_`. */
  slot?: string;
  /** Your own JSON object or array, up to 256 KB. */
  state: object;
  /** The number of the save's shape. Default 1. */
  version?: number;
  /** The `updatedAt` of your last load or save; a save changed since is a conflict. */
  baseUpdatedAt?: string | null;
}

export interface StatsOptions {
  /** Study language for `scope: "language"` stats. Ignored in the iframe, where the host names it. */
  lang?: string;
}

export interface PlatformData {
  loadProgress(slot?: string): Promise<LoadProgressResult>;
  saveProgress(input: SaveProgressInput): Promise<SaveProgressResult>;
  clearProgress(slot?: string): Promise<ClearProgressResult>;
  getStats(options?: StatsOptions): Promise<StatsResult>;
  setStats(values: Record<string, number>, options?: StatsOptions): Promise<StatsResult>;
}

const NOT_CONNECTED = { ok: false as const, error: "not_connected" };

/** Answers every call with `not_connected`. */
export function offlineData(): PlatformData {
  return {
    async loadProgress() { return NOT_CONNECTED; },
    async saveProgress() { return NOT_CONNECTED; },
    async clearProgress() { return NOT_CONNECTED; },
    async getStats() { return NOT_CONNECTED; },
    async setStats() { return NOT_CONNECTED; },
  };
}

function errorOf(value: unknown, fallback: string): string {
  const error = (value as { error?: unknown } | null)?.error;
  return typeof error === "string" ? error : fallback;
}

function toSave(value: unknown): GameSave | null {
  const record = value as { state?: unknown; version?: unknown; updatedAt?: unknown } | null;
  if (!record || typeof record.version !== "number" || typeof record.updatedAt !== "string") return null;
  return { state: record.state, version: record.version, updatedAt: record.updatedAt };
}

/** Bridge messages to the host. Each request waits for its own answer, or for `timeoutMs`. */
export function hostData(
  post: (message: unknown) => void,
  timeoutMs = 8000,
): PlatformData {
  let next = 1;
  const ask = (message: Record<string, unknown>, answer: string): Promise<Record<string, unknown> | null> =>
    new Promise((resolve) => {
      const requestId = `mp-${next++}`;
      const done = (value: Record<string, unknown> | null) => {
        window.removeEventListener("message", onMessage);
        window.clearTimeout(timer);
        resolve(value);
      };
      const onMessage = (event: MessageEvent) => {
        const data = event.data as Record<string, unknown> | null;
        if (event.source !== window.parent || !data || data.type !== answer || data.requestId !== requestId) return;
        done(data);
      };
      const timer = window.setTimeout(() => done(null), timeoutMs);
      window.addEventListener("message", onMessage);
      post({ ...message, requestId });
    });

  return {
    async loadProgress(slot = "") {
      const reply = await ask({ type: "game:load-progress", slot }, "translator:progress");
      if (!reply) return { ok: false, error: "timeout" };
      if (reply.ok !== true) return { ok: false, error: errorOf(reply, "failed") };
      return { ok: true, save: reply.state == null ? null : toSave(reply) };
    },
    async saveProgress(input) {
      const reply = await ask({
        type: "game:save-progress",
        slot: input.slot ?? "",
        state: input.state,
        version: input.version ?? 1,
        ...(input.baseUpdatedAt !== undefined ? { baseUpdatedAt: input.baseUpdatedAt } : {}),
      }, "translator:progress-saved");
      if (!reply) return { ok: false, error: "timeout" };
      if (reply.ok === true && typeof reply.updatedAt === "string") return { ok: true, updatedAt: reply.updatedAt };
      const conflict = reply.conflict === "version" || reply.conflict === "stale" ? reply.conflict : undefined;
      return {
        ok: false,
        error: errorOf(reply, "failed"),
        ...(conflict ? { conflict, current: toSave(reply.current) } : {}),
      };
    },
    async clearProgress(slot = "") {
      const reply = await ask({ type: "game:clear-progress", slot }, "translator:progress-cleared");
      if (!reply) return { ok: false, error: "timeout" };
      return reply.ok === true ? { ok: true, deleted: reply.deleted === true } : { ok: false, error: errorOf(reply, "failed") };
    },
    async getStats() {
      const reply = await ask({ type: "game:get-stats" }, "translator:stats");
      if (!reply) return { ok: false, error: "timeout" };
      return reply.ok === true
        ? { ok: true, values: (reply.values ?? {}) as Record<string, number> }
        : { ok: false, error: errorOf(reply, "failed") };
    },
    async setStats(values) {
      const reply = await ask({ type: "game:set-stats", values }, "translator:stats-saved");
      if (!reply) return { ok: false, error: "timeout" };
      return reply.ok === true
        ? {
          ok: true,
          values: (reply.values ?? {}) as Record<string, number>,
          rejected: (reply.rejected ?? []) as StatRejection[],
        }
        : { ok: false, error: errorOf(reply, "failed") };
    },
  };
}

/** The platform API with the game token, for a connected game on its own address. */
export function apiData(options: {
  apiBase: string;
  gameId: string;
  token: () => Promise<string | null>;
}): PlatformData {
  const base = `${options.apiBase.replace(/\/+$/, "")}/api/games`;
  const game = encodeURIComponent(options.gameId);

  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; data: unknown } | { error: string }> {
    const token = await options.token();
    if (!token) return { error: "not_connected" };
    try {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, data: await response.json().catch(() => null) };
    } catch {
      return { error: "network" };
    }
  }

  const slotQuery = (slot: string) => (slot ? `?slot=${encodeURIComponent(slot)}` : "");
  const langQuery = (lang?: string) => (lang ? `?lang=${encodeURIComponent(lang)}` : "");

  return {
    async loadProgress(slot = "") {
      const reply = await call("GET", `/progress/${game}${slotQuery(slot)}`);
      if ("error" in reply) return { ok: false, error: reply.error };
      if (reply.status !== 200) return { ok: false, error: errorOf(reply.data, `http_${reply.status}`) };
      return { ok: true, save: toSave(reply.data) };
    },
    async saveProgress(input) {
      const reply = await call("PUT", `/progress/${game}`, {
        slot: input.slot ?? "",
        state: input.state,
        version: input.version ?? 1,
        ...(input.baseUpdatedAt !== undefined ? { baseUpdatedAt: input.baseUpdatedAt } : {}),
      });
      if ("error" in reply) return { ok: false, error: reply.error };
      const saved = toSave(reply.data);
      if (reply.status === 200 && saved) return { ok: true, updatedAt: saved.updatedAt };
      const data = reply.data as { conflict?: unknown; current?: unknown } | null;
      const conflict = data?.conflict === "version" || data?.conflict === "stale" ? data.conflict : undefined;
      return {
        ok: false,
        error: errorOf(reply.data, `http_${reply.status}`),
        ...(conflict ? { conflict, current: toSave(data?.current) } : {}),
      };
    },
    async clearProgress(slot = "") {
      const reply = await call("DELETE", `/progress/${game}${slotQuery(slot)}`);
      if ("error" in reply) return { ok: false, error: reply.error };
      return reply.status === 200
        ? { ok: true, deleted: (reply.data as { deleted?: unknown } | null)?.deleted === true }
        : { ok: false, error: errorOf(reply.data, `http_${reply.status}`) };
    },
    async getStats(stats = {}) {
      const reply = await call("GET", `/stats/${game}${langQuery(stats.lang)}`);
      if ("error" in reply) return { ok: false, error: reply.error };
      return reply.status === 200
        ? { ok: true, values: ((reply.data as { values?: unknown } | null)?.values ?? {}) as Record<string, number> }
        : { ok: false, error: errorOf(reply.data, `http_${reply.status}`) };
    },
    async setStats(values, stats = {}) {
      const reply = await call("PUT", `/stats/${game}`, { values, ...(stats.lang ? { lang: stats.lang } : {}) });
      if ("error" in reply) return { ok: false, error: reply.error };
      const data = reply.data as { values?: unknown; rejected?: unknown } | null;
      return reply.status === 200
        ? {
          ok: true,
          values: (data?.values ?? {}) as Record<string, number>,
          rejected: (data?.rejected ?? []) as StatRejection[],
        }
        : { ok: false, error: errorOf(reply.data, `http_${reply.status}`) };
    },
  };
}

/**
 * Connecting a game on its own address to memdecks (#848, ADR 0003, decision 4).
 *
 * `connect()` sends the player to `<platform>/connect` with a PKCE challenge and a random
 * `state`. memdecks signs them in and sends them back to the game's registered address with
 * `#memdecks_code=…&state=…`. `completeConnect()` checks the state, exchanges the code for a
 * 15-minute game token and a renewal credential, and removes them from the address bar.
 * `token()` hands out a valid token and renews it when it runs out.
 *
 * The credential rotates on every renewal, and the platform revokes the connection when an
 * old one is presented again. Tabs of the same game therefore renew one at a time, under a
 * Web Lock, and each re-reads what another tab may have stored.
 */

export const DEFAULT_PLATFORM_URL = "https://memdecks.com";

/** Renew this long before the token runs out. */
const RENEW_MARGIN_MS = 60_000;
/** A pending connect older than this is ignored: the code it waits for lives 60 seconds. */
const PENDING_MAX_AGE_MS = 30 * 60_000;

export type ConnectOutcome = "connected" | "cancelled" | "failed";

interface StoredToken {
  token: string;
  expiresAt: number;
}

interface TokenResponse {
  gameToken: string;
  expiresAt: string;
  refreshToken: string;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** The user id in a game token. Read only, the platform checks the signature. */
export function tokenSubject(token: string): string | undefined {
  try {
    const payload = token.split(".")[1] ?? "";
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === "string" ? sub : undefined;
  } catch {
    return undefined;
  }
}

export class StandaloneAuth {
  readonly platformUrl: string;

  constructor(
    readonly gameId: string,
    platformUrl: string = DEFAULT_PLATFORM_URL,
    private readonly store: Storage | null = StandaloneAuth.defaultStorage(),
  ) {
    this.platformUrl = platformUrl.replace(/\/+$/, "");
  }

  private static defaultStorage(): Storage | null {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }

  private key(name: string): string {
    return `memdecks:${this.gameId}:${name}`;
  }

  private read(name: string): string | null {
    try {
      return this.store?.getItem(this.key(name)) ?? null;
    } catch {
      return null;
    }
  }

  private write(name: string, value: string | null): void {
    try {
      if (value === null) this.store?.removeItem(this.key(name));
      else this.store?.setItem(this.key(name), value);
    } catch {
      // Storage refused: the connection lasts until the page closes.
    }
  }

  /** True while a renewal credential is stored. */
  get connected(): boolean {
    return this.read("credential") !== null;
  }

  /** Sends the player to memdecks to sign in. The page navigates away. */
  async connect(): Promise<void> {
    const verifier = randomString(32);
    const state = randomString(16);
    this.write("pending", JSON.stringify({ state, verifier, createdAt: Date.now() }));
    const query = new URLSearchParams({
      game: this.gameId,
      state,
      code_challenge: await challengeOf(verifier),
      code_challenge_method: "S256",
    });
    window.location.assign(`${this.platformUrl}/connect?${query.toString()}`);
  }

  /**
   * Finishes a connect when the page opens with memdecks' answer in the fragment. Returns
   * `null` when there is no answer to handle. The answer is removed from the address bar
   * either way, so a reload or a shared link does not carry the code.
   */
  async completeConnect(): Promise<ConnectOutcome | null> {
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const code = fragment.get("memdecks_code");
    const error = fragment.get("memdecks_error");
    if (code === null && error === null) return null;

    const state = fragment.get("state");
    for (const name of ["memdecks_code", "memdecks_error", "state"]) fragment.delete(name);
    const rest = fragment.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ""}`,
    );

    let pending: { state?: unknown; verifier?: unknown; createdAt?: unknown } | null = null;
    try {
      pending = JSON.parse(this.read("pending") ?? "null");
    } catch {
      pending = null;
    }
    this.write("pending", null);
    const fresh = typeof pending?.createdAt === "number" && Date.now() - pending.createdAt < PENDING_MAX_AGE_MS;
    // An answer this tab did not ask for, or with another state, is someone else's code.
    if (!pending || !fresh || typeof pending.verifier !== "string" || !state || pending.state !== state) {
      return "failed";
    }
    if (error !== null || code === null) return "cancelled";

    const tokens = await this.post("/api/games/connect/token", { code, code_verifier: pending.verifier });
    if (!tokens) return "failed";
    this.storeTokens(tokens);
    return "connected";
  }

  private storeTokens(tokens: TokenResponse): void {
    // The credential first: once the old one is used up, losing the new one disconnects.
    this.write("credential", tokens.refreshToken);
    const stored: StoredToken = { token: tokens.gameToken, expiresAt: Date.parse(tokens.expiresAt) };
    this.write("token", JSON.stringify(stored));
  }

  private storedToken(): StoredToken | null {
    try {
      const stored = JSON.parse(this.read("token") ?? "null") as StoredToken | null;
      return stored && typeof stored.token === "string" && typeof stored.expiresAt === "number" ? stored : null;
    } catch {
      return null;
    }
  }

  private async post(path: string, body: unknown): Promise<TokenResponse | null> {
    let response: Response;
    try {
      response = await fetch(`${this.platformUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      return null;
    }
    if (!response.ok) {
      // A refused renewal means the connection is gone: revoked, expired or reused.
      if (path.endsWith("/refresh") && (response.status === 401 || response.status === 404)) this.forget();
      return null;
    }
    const data = (await response.json().catch(() => null)) as Partial<TokenResponse> | null;
    return data && typeof data.gameToken === "string" && typeof data.refreshToken === "string" && typeof data.expiresAt === "string"
      ? (data as TokenResponse)
      : null;
  }

  private forget(): void {
    this.write("credential", null);
    this.write("token", null);
  }

  /** When the current token runs out, in epoch milliseconds; 0 without one. */
  get tokenExpiresAt(): number {
    return this.storedToken()?.expiresAt ?? 0;
  }

  /** A game token that is valid for at least another minute, or null when not connected. */
  async token(): Promise<string | null> {
    const usable = () => {
      const stored = this.storedToken();
      return stored && stored.expiresAt - Date.now() > RENEW_MARGIN_MS ? stored.token : null;
    };
    const current = usable();
    if (current) return current;
    if (!this.connected) return null;

    const renew = async (): Promise<string | null> => {
      // Another tab may have renewed while this one waited for the lock.
      const renewed = usable();
      if (renewed) return renewed;
      const credential = this.read("credential");
      if (!credential) return null;
      const tokens = await this.post("/api/games/connect/refresh", { refreshToken: credential });
      if (!tokens) return null;
      this.storeTokens(tokens);
      return tokens.gameToken;
    };

    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    return locks ? locks.request(this.key("renew"), renew) : renew();
  }

  /** Signs the game out of memdecks on this device. Local game progress is not touched. */
  async disconnect(): Promise<void> {
    const credential = this.read("credential");
    this.forget();
    if (!credential) return;
    try {
      await fetch(`${this.platformUrl}/api/games/connect/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: credential }),
      });
    } catch {
      // Offline: the credential is gone from this device and expires on its own.
    }
  }
}

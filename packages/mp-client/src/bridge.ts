/**
 * The Translator postMessage bridge, game side.
 *
 * Call `initGame()` on mount: it sends `game:ready`, waits for `translator:init`,
 * keeps handling `translator:token_refresh`, and exposes `close()` / `reportResult()`.
 * Works standalone too (no host): resolves with `session: null` after a short timeout.
 *
 * On the game's own address, `initGame({ standalone: { gameId } })` adds the memdecks
 * connection (#848): `connect()` signs the player in on memdecks, the session then carries a
 * game token that renews itself, and the progress and stats methods reach the platform.
 */
import {
  PROTOCOL_VERSION,
  type Card,
  type GameResult,
  type MatchHandoff,
  type ResolvedCardRef,
  type TranslatorInitMessage,
  type TranslatorTokenRefreshMessage,
} from "@memdecks/mp-types";
import { DEMO_CARDS, type DemoOptions } from "./demo";
import { mountMemdecksBar, type BarOptions } from "./bar";
import { apiData, hostData, offlineData, type PlatformData } from "./platform";
import { StandaloneAuth, tokenSubject, type ConnectOutcome } from "./standalone";

/** Resolved identity + handoff the host handed down. */
export interface GameSession {
  apiBase: string;
  userId?: string;
  /** Legacy Supabase token (also used for client-side TTS). */
  accessToken?: string | null;
  /** Scoped card token (mutated in place on token refresh). */
  gameToken?: string;
  supabaseUrl?: string;
  supabaseKey?: string;
  /** Present for multiplayer/solo: how to join the formed match. */
  match?: MatchHandoff;
  /** Optional contract-filtered card set (legacy resolver path). */
  cards?: ResolvedCardRef[];
  /** The player's study language, e.g. "hy". */
  targetLang?: string;
  /** The host's interface language, e.g. "ru". */
  uiLocale?: string;
  /** The language the player reads meanings and notes in. */
  explanationLang?: string;
  /** Set when the game runs outside the site with `initGame({ demo })`. */
  demo?: { cards: Card[] };
  /** Set on the game's own address when the player has connected to memdecks. */
  standalone?: { gameId: string };
}

export interface StandaloneOptions {
  /** The game's registry name on memdecks, e.g. `"words-tree-builder"`. */
  gameId: string;
  /** Default `https://memdecks.com`. A test build points at `https://test.memdecks.com`. */
  platformUrl?: string;
  /** Show the memdecks bar with this title. Omit to draw your own with `connect()`. */
  bar?: BarOptions;
}

export interface InitOptions {
  /**
   * Run with a sample deck when no host answers, so the game can be built and tried
   * outside the memdecks site. `true` uses `DEMO_CARDS`; pass options to change the deck
   * or the player's languages. Ignored inside the site.
   */
  demo?: boolean | DemoOptions;
  /** Override how long to wait for `translator:init` before resolving `null`. */
  timeoutMs?: number;
  /** Called whenever the host pushes refreshed tokens. */
  onTokenRefresh?: (tokens: { accessToken?: string; gameToken?: string }) => void;
  /** Origin to post messages to the parent with. Default "*". */
  parentOrigin?: string;
  /**
   * Let a player on the game's own address connect to memdecks. Ignored in the iframe.
   * Before connecting, `session` is the demo session (with `demo`) or `null`.
   */
  standalone?: StandaloneOptions;
}

export interface TranslatorBridge extends PlatformData {
  /** `host`: in the memdecks iframe. `standalone`: on the game's own address with
   *  `standalone` options. `none`: no host and no standalone options. */
  mode: "host" | "standalone" | "none";
  /** Standalone only: the player is connected to memdecks on this device. */
  connected: boolean;
  /**
   * Standalone only: what the return from memdecks brought on this page load. On
   * `"connected"`, merge the progress kept in the browser with `loadProgress()` and save the
   * result. `"cancelled"` and `"failed"` leave the game as it was.
   */
  connectOutcome: ConnectOutcome | null;
  /** Standalone only: go to memdecks to sign in. The page navigates away and comes back. */
  connect(): Promise<void>;
  /** Standalone only: sign the game out on this device. Browser progress stays. */
  disconnect(): Promise<void>;
  /** The init session, or `null` when running standalone with no host. */
  session: GameSession | null;
  /** Tell the host to close the game overlay. */
  close(): void;
  /** Send a result up to the host. */
  reportResult(result: GameResult): void;
  /** Ask the host to start another round with the same group (a "Play again"
   *  button). The host re-opens its rematch flow; a fresh match is signed and
   *  the game iframe is reloaded with the new ticket. No-op when standalone. */
  rematch(): void;
}

function toSession(init: TranslatorInitMessage): GameSession {
  const s: GameSession = { apiBase: init.apiBase };
  if (init.userId !== undefined) s.userId = init.userId;
  if (init.accessToken !== undefined) s.accessToken = init.accessToken;
  if (init.gameToken !== undefined) s.gameToken = init.gameToken;
  if (init.supabaseUrl !== undefined) s.supabaseUrl = init.supabaseUrl;
  if (init.supabaseKey !== undefined) s.supabaseKey = init.supabaseKey;
  if (init.match !== undefined) s.match = init.match;
  if (init.cards !== undefined) s.cards = init.cards;
  if (init.targetLang !== undefined) s.targetLang = init.targetLang;
  if (init.uiLocale !== undefined) s.uiLocale = init.uiLocale;
  if (init.explanationLang !== undefined) s.explanationLang = init.explanationLang;
  return s;
}

function demoSession(demo: true | DemoOptions): GameSession {
  const options = demo === true ? {} : demo;
  const cards = (options.cards ?? DEMO_CARDS).map((c) => structuredClone(c));
  return {
    apiBase: "demo:",
    userId: "demo-player",
    targetLang: options.targetLang ?? "hy",
    uiLocale: options.uiLocale ?? "en",
    explanationLang: options.uiLocale ?? "en",
    demo: { cards },
  };
}

export async function initGame(options: InitOptions = {}): Promise<TranslatorBridge> {
  const noop: TranslatorBridge = {
    ...offlineData(),
    session: null,
    mode: "none",
    connected: false,
    connectOutcome: null,
    async connect() {},
    async disconnect() {},
    close() {},
    reportResult() {},
    rematch() {},
  };
  if (typeof window === "undefined") return noop;

  const parentOrigin = options.parentOrigin ?? "*";
  const inIframe = window.parent !== window;
  const timeoutMs = options.timeoutMs ?? (inIframe ? 3000 : 100);
  const post = (msg: unknown) => window.parent.postMessage(msg, parentOrigin);

  let session: GameSession | null = null;

  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string } | null;
    if (!data || typeof data !== "object") return;
    if (data.type === "translator:init") {
      const init = data as TranslatorInitMessage;
      if (init.protocolVersion != null && init.protocolVersion !== PROTOCOL_VERSION) {
        // Host and game disagree on the wire contract's major version. We still proceed
        // (best effort), but warn loudly — see AGENTS.md "Evolving the contract".
        console.warn(
          `[mp-client] protocol mismatch: host v${init.protocolVersion}, game v${PROTOCOL_VERSION}`,
        );
      }
      session = toSession(init);
      if (!settled) {
        settled = true;
        resolveSession(session);
      }
    } else if (data.type === "translator:token_refresh") {
      const r = data as TranslatorTokenRefreshMessage;
      if (session) {
        if (r.accessToken !== undefined) session.accessToken = r.accessToken;
        if (r.gameToken !== undefined) session.gameToken = r.gameToken;
      }
      options.onTokenRefresh?.({
        ...(r.accessToken !== undefined ? { accessToken: r.accessToken } : {}),
        ...(r.gameToken !== undefined ? { gameToken: r.gameToken } : {}),
      });
    }
  };

  let settled = false;
  let resolveSession!: (s: GameSession | null) => void;
  const sessionReady = new Promise<GameSession | null>((resolve) => {
    resolveSession = resolve;
  });

  // The message listener stays attached for the lifetime of the game so
  // token_refresh keeps working after init resolves.
  window.addEventListener("message", onMessage);
  post({ type: "game:ready", protocolVersion: PROTOCOL_VERSION });
  window.setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveSession(null);
    }
  }, timeoutMs);

  session = await sessionReady;
  const fromHost = session !== null;

  let mode: TranslatorBridge["mode"] = fromHost ? "host" : "none";
  let data: PlatformData = fromHost ? hostData(post) : offlineData();
  let auth: StandaloneAuth | null = null;
  let connectOutcome: ConnectOutcome | null = null;

  if (!fromHost && !inIframe && options.standalone) {
    mode = "standalone";
    const standalone = options.standalone;
    const standaloneAuth = new StandaloneAuth(standalone.gameId, standalone.platformUrl);
    auth = standaloneAuth;
    connectOutcome = await standaloneAuth.completeConnect();
    const token = standaloneAuth.connected ? await standaloneAuth.token() : null;
    if (token) {
      const connectedSession: GameSession = {
        apiBase: standaloneAuth.platformUrl,
        gameToken: token,
        standalone: { gameId: standalone.gameId },
      };
      const userId = tokenSubject(token);
      if (userId) connectedSession.userId = userId;
      session = connectedSession;
      data = apiData({ apiBase: standaloneAuth.platformUrl, gameId: standalone.gameId, token: () => standaloneAuth.token() });
      keepTokenFresh(standaloneAuth, connectedSession, options.onTokenRefresh);
    }
  }

  if (!session && options.demo) {
    session = demoSession(options.demo);
    console.info("[mp-client] no memdecks host answered, running in demo mode with sample cards");
  }

  const connected = mode === "standalone" && session?.standalone !== undefined;
  const bridge: TranslatorBridge = {
    ...data,
    session,
    mode,
    connected,
    connectOutcome,
    async connect() {
      await auth?.connect();
    },
    async disconnect() {
      await auth?.disconnect();
    },
    close() {
      post({ type: "game:close" });
    },
    reportResult(result: GameResult) {
      post({ type: "game:result", result });
    },
    rematch() {
      post({ type: "game:rematch" });
    },
  };

  const bar = options.standalone?.bar;
  if (mode === "standalone" && auth && bar) {
    const standaloneAuth = auth;
    mountMemdecksBar(bar, {
      platformUrl: standaloneAuth.platformUrl,
      connected,
      connect: () => standaloneAuth.connect(),
      // The game restarts unconnected; what it kept in the browser stays.
      disconnect: async () => {
        await standaloneAuth.disconnect();
        window.location.reload();
      },
    });
  }
  return bridge;
}

/** Renews the token a minute before it runs out and writes it into the session, as the
 *  host's `translator:token_refresh` does in the iframe. */
function keepTokenFresh(
  auth: StandaloneAuth,
  session: GameSession,
  onTokenRefresh: InitOptions["onTokenRefresh"],
): void {
  const schedule = () => {
    const wait = Math.max(5_000, auth.tokenExpiresAt - Date.now() - 90_000);
    window.setTimeout(async () => {
      const token = await auth.token();
      if (!token) return;
      if (token !== session.gameToken) {
        session.gameToken = token;
        onTokenRefresh?.({ gameToken: token });
      }
      schedule();
    }, wait);
  };
  schedule();
}

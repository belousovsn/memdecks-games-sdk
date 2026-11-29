/**
 * The small memdecks bar for a game on its own address (#848, ADR 0003, decision 7): the
 * memdecks name, a link to the other games and the connect action. It is never shown in the
 * iframe, where the host has its own header.
 *
 * It lives in a shadow root, so the game's styles do not reach it and its styles do not
 * reach the game.
 */

export interface BarOptions {
  /** The game's name, shown as "<title> by memdecks". */
  title: string;
  /** `"bottom"` (default) or `"top"`. The bar is fixed and small; leave room for it. */
  position?: "top" | "bottom";
  /** Interface language of the bar; default from the browser. `en` and `ru` are built in. */
  locale?: string;
}

export interface BarState {
  platformUrl: string;
  connected: boolean;
  connect(): void | Promise<void>;
  disconnect(): void | Promise<void>;
}

const TEXTS = {
  en: { by: "by memdecks", games: "More games", connect: "Save progress", signOut: "Sign out", connected: "Saved to memdecks" },
  ru: { by: "от MemDecks", games: "Другие игры", connect: "Сохранить прогресс", signOut: "Выйти", connected: "Сохраняется в MemDecks" },
} as const;

function textsFor(locale: string | undefined) {
  const language = (locale ?? navigator.language ?? "en").slice(0, 2).toLowerCase();
  return language === "ru" ? TEXTS.ru : TEXTS.en;
}

const STYLE = `
:host { all: initial; }
.bar {
  position: fixed; left: 50%; transform: translateX(-50%); z-index: 2147483000;
  display: flex; align-items: center; gap: 12px; max-width: calc(100vw - 16px);
  box-sizing: border-box; padding: 6px 8px 6px 14px; border-radius: 999px;
  background: rgba(28, 25, 23, 0.86); color: #fafaf9;
  font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
}
.bar.bottom { bottom: 8px; }
.bar.top { top: 8px; }
.name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.name b { font-weight: 650; }
a, button {
  color: inherit; font: inherit; white-space: nowrap; cursor: pointer;
  background: none; border: 0; padding: 4px 6px; border-radius: 999px; text-decoration: none;
}
a:hover, button:hover { background: rgba(255, 255, 255, 0.12); }
a:focus-visible, button:focus-visible { outline: 2px solid #fafaf9; outline-offset: 1px; }
.primary { background: #fafaf9; color: #1c1917; padding: 4px 10px; }
.primary:hover { background: #e7e5e4; }
.status { opacity: 0.75; white-space: nowrap; }
@media (max-width: 420px) { .name { display: none; } }
`;

/** Shows the bar and returns a function that removes it. */
export function mountMemdecksBar(options: BarOptions, state: BarState): () => void {
  if (typeof document === "undefined" || window.parent !== window) return () => {};
  const texts = textsFor(options.locale);
  const host = document.createElement("div");
  host.setAttribute("data-memdecks-bar", "");
  const root = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = STYLE;
  const bar = document.createElement("nav");
  bar.className = `bar ${options.position ?? "bottom"}`;
  bar.setAttribute("aria-label", "memdecks");

  const name = document.createElement("span");
  name.className = "name";
  const title = document.createElement("b");
  title.textContent = options.title;
  name.append(title, ` ${texts.by}`);

  const games = document.createElement("a");
  games.href = `${state.platformUrl}/games/`;
  games.textContent = texts.games;

  bar.append(name, games);
  if (state.connected) {
    const status = document.createElement("span");
    status.className = "status";
    status.textContent = texts.connected;
    const signOut = document.createElement("button");
    signOut.type = "button";
    signOut.textContent = texts.signOut;
    signOut.addEventListener("click", () => { void state.disconnect(); });
    bar.append(status, signOut);
  } else {
    const connect = document.createElement("button");
    connect.type = "button";
    connect.className = "primary";
    connect.textContent = texts.connect;
    connect.addEventListener("click", () => { void state.connect(); });
    bar.append(connect);
  }

  root.append(style, bar);
  document.body.append(host);
  return () => host.remove();
}

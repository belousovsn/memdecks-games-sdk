/**
 * Client-side card fetch — primarily for single-player games (which have no server
 * to provision their deck). Multiplayer games don't need this: the runtime fetches
 * cards server-side from the match ticket.
 */
import { normalizeCardRows, type Card } from "@memdecks/mp-types";
import type { GameSession } from "./bridge";

/**
 * Fetch the signed-in user's cards from the Translator API using the session's token.
 * `/api/cards` answers with table rows; they are turned into Cards the same way the
 * runtime does it, with `session.explanationLang` as the player's base language.
 */
export async function fetchUserCards(session: GameSession): Promise<Card[]> {
  if (session.demo) return session.demo.cards.map((c) => structuredClone(c));
  const token = session.gameToken ?? session.accessToken;
  if (!token) throw new Error("No token in session; cannot fetch cards.");
  const base = session.apiBase.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/cards`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Card fetch failed (${res.status}).`);
  const data: unknown = await res.json();
  return normalizeCardRows(data, session.explanationLang ? { baseLanguage: session.explanationLang } : {});
}

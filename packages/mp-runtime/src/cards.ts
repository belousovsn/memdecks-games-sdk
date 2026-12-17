/**
 * Card provisioning. By default the runtime fetches a player's cards from the
 * Translator API using the scoped card token carried in their match ticket — so no
 * admin key lives in any game. Operators can inject a custom provider if needed.
 */
import { normalizeCardRows, type Card } from "@memdecks/mp-types";

export interface CardProviderArgs {
  userId: string;
  /** Scoped card token from the match ticket (Bearer for /api/cards). */
  cardToken?: string;
  /** Translator API base URL. */
  apiBase: string;
  /** The player's base language from the match ticket, when the platform sent it. */
  baseLanguage?: string;
}

export type CardProvider = (args: CardProviderArgs) => Promise<Card[]>;

/**
 * Default provider: GET {apiBase}/api/cards with the scoped token, normalized to Card.
 * Rows that are already Card-shaped pass through unchanged.
 */
export const defaultCardProvider: CardProvider = async ({ cardToken, apiBase, baseLanguage }) => {
  if (!cardToken) {
    throw new Error("No scoped card token in match ticket; cannot fetch cards.");
  }
  const base = apiBase.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/cards`, {
    headers: { Authorization: `Bearer ${cardToken}` },
  });
  if (!res.ok) {
    throw new Error(`Card fetch failed (${res.status}).`);
  }
  const data: unknown = await res.json();
  return normalizeCardRows(data, baseLanguage ? { baseLanguage } : {});
};

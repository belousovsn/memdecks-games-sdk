/**
 * `/api/cards` row → Card. The one place that turns the Translator's table rows into the
 * Card model, shared by `mp-runtime` (multiplayer, server side) and `mp-client`
 * (single-player, browser). Pure and dependency-free, like the rest of this package.
 */
import type { Card, CardTranslation, PartOfSpeech } from "./cards";

/** A Translator `Cards` row as `/api/cards` returns it (snake_case, one language pair). */
export interface ApiCardRow {
  id?: string;
  source_lang?: string;
  target_lang?: string;
  source_word?: string;
  target_word?: string;
  source_lemma?: string | null;
  source_pos?: string | null;
  part_of_speech?: string | null;
  sense_key?: string | null;
  sense_gloss?: string | null;
  transliteration?: string | null;
  img_url_small?: string | null;
  img_url_large?: string | null;
  ttsfile?: string | null;
}

export interface NormalizeCardOptions {
  /** The player's base language: the side of a pair without English the prompt is read in. */
  baseLanguage?: string;
}

const PARTS_OF_SPEECH: readonly PartOfSpeech[] = ["noun", "verb", "adjective", "adverb", "phrase"];

/** True when the value already has the Card shape (`english` and `translations`). */
export function isCard(value: unknown): value is Card {
  const card = value as Partial<Card> | null;
  return !!card && typeof card.english === "string" && typeof card.translations === "object" && card.translations !== null;
}

function toPartOfSpeech(value: unknown): PartOfSpeech | undefined {
  return typeof value === "string" && (PARTS_OF_SPEECH as readonly string[]).includes(value)
    ? (value as PartOfSpeech)
    : undefined;
}

/**
 * One `/api/cards` row → SDK Card, or null when the row has no usable pair.
 * A value that is already a Card is returned unchanged.
 * Carries the card's meaning (`senseKey`, `senseGloss`, `sourceLemma`) so a game can tell
 * two cards of one English word apart.
 *
 * A row with an English side is prompted in English. A row of a pair without English
 * (Russian → Armenian) is prompted in the player's base language and keyed by
 * `source_lemma`, the English dictionary form of its meaning; without one it is dropped,
 * because nothing would connect it to another player's cards. The base side is
 * `options.baseLanguage` when the row has it, else the side the card was saved from.
 */
export function normalizeCardRow(row: unknown, options: NormalizeCardOptions = {}): Card | null {
  if (isCard(row)) return row;
  const r = (row ?? {}) as ApiCardRow;
  if (!r.id) return null;

  const englishSide = r.source_lang === "en" ? "source" : r.target_lang === "en" ? "target" : null;
  const promptSide = englishSide ?? (options.baseLanguage && options.baseLanguage === r.target_lang ? "target" : "source");
  const prompt = promptSide === "source" ? r.source_word : r.target_word;
  const promptLanguage = promptSide === "source" ? r.source_lang : r.target_lang;
  const language = promptSide === "source" ? r.target_lang : r.source_lang;
  const word = promptSide === "source" ? r.target_word : r.source_word;
  const english = englishSide ? prompt : r.source_lemma;
  if (!english || !prompt || !promptLanguage || !language || !word) return null;

  // `transliteration` and `ttsfile` describe the row's target word. A row with an English
  // side keeps them either way, as it always has.
  const describesWord = englishSide !== null || promptSide === "source";
  const translation: CardTranslation = {
    word,
    ...(describesWord && r.transliteration ? { transliteration: r.transliteration } : {}),
    ...(describesWord && r.ttsfile ? { ttsFile: r.ttsfile } : {}),
    ...(r.sense_key ? { senseKey: r.sense_key } : {}),
    ...(r.sense_gloss ? { briefGloss: r.sense_gloss } : {}),
  };
  const partOfSpeech = toPartOfSpeech(r.source_pos) ?? toPartOfSpeech(r.part_of_speech);
  const imageUrl = r.img_url_small || r.img_url_large;

  return {
    id: r.id,
    english,
    prompt,
    promptLanguage,
    ...(partOfSpeech ? { partOfSpeech } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    translations: { [language]: translation },
    ...(r.source_lemma ? { sourceLemma: r.source_lemma } : {}),
    ...(r.sense_key ? { senseKey: r.sense_key } : {}),
    ...(r.sense_gloss ? { senseGloss: r.sense_gloss } : {}),
  };
}

/** A `/api/cards` response → Cards. Rows without a usable pair are dropped; a non-array gives `[]`. */
export function normalizeCardRows(data: unknown, options: NormalizeCardOptions = {}): Card[] {
  if (!Array.isArray(data)) return [];
  return data.map((row) => normalizeCardRow(row, options)).filter((card): card is Card => card !== null);
}

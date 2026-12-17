// fetchUserCards: `/api/cards` answers with table rows on the Translator, and with Cards
// from a host that already normalizes. Both must reach the game as Cards.
// Run after `npm run build`: `npm test -w @memdecks/mp-client`.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { fetchUserCards } = require("../dist/cards.js");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(body) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => body };
  };
  return calls;
}

const session = { apiBase: "https://test.memdecks.com/", gameToken: "tok" };

test("turns /api/cards rows into Cards", async () => {
  const calls = answer([
    {
      id: "c1",
      source_lang: "en",
      target_lang: "ja",
      source_word: "water",
      target_word: "水",
      transliteration: "mizu",
      part_of_speech: "noun",
      img_url_small: "https://img/s.webp",
      sense_key: "main",
    },
    // No usable pair: dropped.
    { id: "c2", source_lang: "en", target_lang: "ja", source_word: "fire" },
  ]);

  const cards = await fetchUserCards(session);

  assert.equal(calls[0].url, "https://test.memdecks.com/api/cards");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  assert.deepEqual(cards, [
    {
      id: "c1",
      english: "water",
      prompt: "water",
      promptLanguage: "en",
      partOfSpeech: "noun",
      imageUrl: "https://img/s.webp",
      translations: { ja: { word: "水", transliteration: "mizu", senseKey: "main" } },
      senseKey: "main",
    },
  ]);
});

test("passes Cards through unchanged", async () => {
  const card = {
    id: "c1",
    english: "water",
    prompt: "water",
    promptLanguage: "en",
    translations: { ja: { word: "水" } },
  };
  answer([card]);

  assert.deepEqual(await fetchUserCards(session), [card]);
});

test("prompts a pair without English in the session's base language", async () => {
  // A card saved from Armenian to Russian, played by a player whose base language is Russian.
  answer([
    {
      id: "c3",
      source_lang: "hy",
      target_lang: "ru",
      source_word: "ջուր",
      target_word: "вода",
      source_lemma: "water",
      transliteration: "voda",
    },
  ]);

  const [card] = await fetchUserCards({ ...session, explanationLang: "ru" });

  assert.equal(card.english, "water");
  assert.equal(card.prompt, "вода");
  assert.equal(card.promptLanguage, "ru");
  // The row's transliteration belongs to the Russian word, not the Armenian one.
  assert.deepEqual(card.translations, { hy: { word: "ջուր" } });
});

test("a non-array answer gives no cards", async () => {
  answer({ error: "nope" });
  assert.deepEqual(await fetchUserCards(session), []);
});

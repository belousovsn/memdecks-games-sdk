# Changelog — @memdecks/mp-client

All notable changes to the browser-side helper are documented here.
This project adheres to [Semantic Versioning](https://semver.org/).

## 0.8.0 — 2026-12-17

### Fixed
- `fetchUserCards` returns real `Card`s. It used to return the rows of `/api/cards` as they
  are (`source_word`, `target_word`, ...), although its type promised `Card[]`, so a game that
  read `card.translations[lang]` crashed for a signed-in player. Rows are now normalized with
  `normalizeCardRow`, the same function the runtime uses, and `session.explanationLang` is
  passed as the base language for a pair without English. A row that is already a `Card`
  passes through unchanged; a row without a usable pair is dropped.

### Changed
- Bumped `@memdecks/mp-types` to `^0.8.0`.

### Migration
- A game that read row fields (`target_word`, `source_lang`) from `fetchUserCards` reads
  `card.translations[lang].word` and `card.prompt ?? card.english` instead.

## 0.7.0 — 2026-11-29

### Added
- Standalone mode for a game played on its own address (ADR 0003 in the Translator repo,
  Translator#848). `initGame({ standalone: { gameId, platformUrl?, bar? } })`:
  - `bridge.mode` is `"host"` in the memdecks iframe, `"standalone"` on the game's own
    address, `"none"` otherwise.
  - `bridge.connect()` sends the player to `<platform>/connect` with a PKCE challenge.
    On the way back the SDK checks `state`, exchanges the one-time code for a 15-minute
    game token and a renewal credential, and removes the code from the address bar.
    `bridge.connectOutcome` is `"connected"`, `"cancelled"` or `"failed"` on that load.
  - The token renews itself a minute before it runs out and is written into
    `session.gameToken`, with `onTokenRefresh` called as in the iframe. Tabs renew one at a
    time under a Web Lock, because the platform revokes a credential that is used twice.
  - `bridge.disconnect()` signs the game out on this device.
  - `bar: { title }` shows the small memdecks bar: "<title> by memdecks", a link to the
    other games, and the connect or sign-out action. It is never shown in the iframe.
- `bridge.loadProgress / saveProgress / clearProgress / getStats / setStats` work the same
  in the iframe (bridge messages to the host) and on the game's own address once connected
  (platform API with the game token). Before connecting they answer
  `{ ok: false, error: "not_connected" }`.
- `StandaloneAuth`, `mountMemdecksBar` and `tokenSubject` are exported for games that draw
  their own UI.

## 0.6.0 — 2026-11-08

### Added
- Demo mode: `initGame({ demo: true })` gives a session with sample cards when no memdecks
  host answers, so a game can be built and tried outside the site. `fetchUserCards`
  returns the deck and card audio answers `unavailable`, with no network calls. Pass
  `{ cards, targetLang, uiLocale }` to change the deck or the player's languages.
  `DEMO_CARDS` (twelve nouns in `hy`, `gr`, `ru`, `es`) and `DemoOptions` are exported.
- `GameSession` carries `targetLang`, `uiLocale` and `explanationLang` from
  `translator:init`. A single-player game had no way to learn the player's study language.

## 0.5.0 — 2026-10-08

### Added
- `createCardAudio(session)` also takes a word: `audio.play({ text, lang })`. Use it for a
  word the player holds no card for, such as one drafted from a co-player's deck or one
  that `ctx.translate` / `ctx.translateSenses` gave the match. The platform answers card
  audio only to the card's owner, so these words were silent. `WordAudioRef` is exported.
- A word whose audio is still being synthesized resolves as `unavailable` and is asked
  again after 30 seconds. A platform without the word-audio route answers 404, which is
  also `unavailable`.

## 0.4.0 — 2026-08-14

### Added
- `createCardAudio(session)` with `resolve(card)`, `play(card)`, `stop()`, and `clear()`.
  Games pass a card or card id; the platform chooses imported audio or generated TTS,
  performs ownership checks, and returns a playable URL. Signed URLs are cached only
  until shortly before their expiry and refreshed tokens are read from the live session.

### Changed
- Bumped `@memdecks/mp-types` to `^0.5.0` for `CardAudioResponse` and optional imported
  card `wordId` support.

## 0.3.0 — 2026-06-30

Presence / opponent-left handling (Translator-app#188). Additive.

### Added
- **`MatchHandlers.onPresence`** — a `joinMatch` handler invoked on `mp:presence`
  (`MpPresencePayload`), so a game can show "opponent left" / "reconnecting" when a
  rostered player drops or returns mid-match.

### Changed
- Bumped `@memdecks/mp-types` dependency to `^0.4.0` (requires `MP_EVENTS.presence`).

### Migration
- No changes required. Existing games that don't pass `onPresence` are unaffected.

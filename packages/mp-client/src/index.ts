/**
 * @memdecks/mp-client — browser-side helper for memdecks games.
 *
 * Single-player (`demo: true` gives sample cards when run outside the site):
 *   const { session } = await initGame({ demo: true });
 *   const cards = await fetchUserCards(session!);
 *
 * On the game's own address, with the memdecks connection and bar:
 *   const bridge = await initGame({ standalone: { gameId: "my-game", bar: { title: "My Game" } } });
 *   if (bridge.connectOutcome === "connected") mergeLocalProgress(await bridge.loadProgress());
 *
 * Multiplayer:
 *   const { session } = await initGame();
 *   const conn = joinMatch(session!.match!, { onState: render, onOver: showResult });
 *   conn.sendAction("guess", { fieldId, seq });
 */
export { initGame } from "./bridge";
export type { GameSession, InitOptions, StandaloneOptions, TranslatorBridge } from "./bridge";
export { StandaloneAuth, DEFAULT_PLATFORM_URL, tokenSubject } from "./standalone";
export type { ConnectOutcome } from "./standalone";
export { mountMemdecksBar } from "./bar";
export type { BarOptions, BarState } from "./bar";
export type {
  ClearProgressResult,
  GameSave,
  LoadProgressResult,
  PlatformData,
  SaveProgressInput,
  SaveProgressResult,
  StatRejection,
  StatsOptions,
  StatsResult,
} from "./platform";
export { joinMatch } from "./match";
export type { MatchHandlers, MatchConnection } from "./match";
export { fetchUserCards } from "./cards";
export { DEMO_CARDS } from "./demo";
export type { DemoOptions } from "./demo";
export { createCardAudio } from "./audio";
export type { CardAudioClient, CardAudioRef, PlayCardAudioOptions, WordAudioRef } from "./audio";

// Re-export the contracts for convenience.
export * from "@memdecks/mp-types";

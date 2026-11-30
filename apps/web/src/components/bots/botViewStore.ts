import { useSyncExternalStore } from "react";

/**
 * The bot view's own UI state, kept in localStorage: whether a bot's thread
 * opens voice first (avatar, no chat) or with the chat, and whether voice mode
 * reads replies aloud.
 */
const VOICE_KEY = "t3code:bot-view-voice";
const SPEAK_KEY = "t3code:bot-view-speak";
const CHAT_KEY = "t3code:bot-view-character-chat";

interface BotViewState {
  readonly voiceMode: boolean;
  readonly speakReplies: boolean;
  /**
   * Whether Character Mode shows the chat column beside the character. Null is
   * the default: shown in a wide window, hidden in a narrow one.
   */
  readonly characterChat: boolean | null;
}

function readChat(): boolean | null {
  const value = localStorage.getItem(CHAT_KEY);
  return value === "1" ? true : value === "0" ? false : null;
}

function read(): BotViewState {
  if (typeof localStorage === "undefined") {
    return { voiceMode: false, speakReplies: true, characterChat: null };
  }
  return {
    voiceMode: localStorage.getItem(VOICE_KEY) === "1",
    speakReplies: localStorage.getItem(SPEAK_KEY) !== "0",
    characterChat: readChat(),
  };
}

let state: BotViewState = read();
const listeners = new Set<() => void>();

function set(next: BotViewState) {
  state = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(VOICE_KEY, next.voiceMode ? "1" : "0");
    localStorage.setItem(SPEAK_KEY, next.speakReplies ? "1" : "0");
    if (next.characterChat === null) localStorage.removeItem(CHAT_KEY);
    else localStorage.setItem(CHAT_KEY, next.characterChat ? "1" : "0");
  }
  for (const listener of listeners) listener();
}

export function setVoiceMode(voiceMode: boolean) {
  set({ ...state, voiceMode });
}

export function setSpeakReplies(speakReplies: boolean) {
  set({ ...state, speakReplies });
}

export function setCharacterChat(characterChat: boolean) {
  set({ ...state, characterChat });
}

export function useBotView(): BotViewState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

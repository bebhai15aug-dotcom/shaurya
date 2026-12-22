export interface ChatMeta {
  pinned?: boolean;
  archived?: boolean;
  title?: string;
  /** The definition of done for this chat, set with /goal. */
  goal?: string;
  /** Skill ids that are on for this chat. */
  skills?: string[];
}

const STORAGE_KEY = "shaurya.chats.v1";

export function loadChatMeta(): Record<string, ChatMeta> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return {};
    return value as Record<string, ChatMeta>;
  } catch {
    return {};
  }
}

export function saveChatMeta(meta: Record<string, ChatMeta>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // A full or blocked store only costs the pin state.
  }
}

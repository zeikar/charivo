type Key = Pick<
  KeyboardEvent,
  | "key"
  | "code"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "repeat"
  | "isComposing"
  | "target"
>;

/** What a key press asks of the broadcast view, typing in a field aside. */
export function broadcastKey(event: Key): "toggle" | "exit" | null {
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.repeat ||
    event.isComposing
  ) {
    return null;
  }
  const target = event.target as Partial<Element> | null;
  if (target?.closest?.("input, textarea, select")) return null;
  // By its code when the layout is not Latin: with a Korean input source the B
  // key's `key` is "ㅠ".
  const latin = event.key.charCodeAt(0) < 0x80;
  if (latin ? event.key.toLowerCase() === "b" : event.code === "KeyB") {
    return "toggle";
  }
  return event.key === "Escape" ? "exit" : null;
}

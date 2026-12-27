const graphemes = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : undefined;

export function avatarInitial(displayName: string, username = "") {
  const name = (displayName?.trim() || username.trim()).normalize("NFC");
  // Older browsers can still take a complete Unicode code point, including
  // precomposed accents, without splitting a surrogate pair.
  const first = graphemes?.segment(name).containing(0)?.segment ?? Array.from(name)[0];
  return first?.toUpperCase() ?? "";
}

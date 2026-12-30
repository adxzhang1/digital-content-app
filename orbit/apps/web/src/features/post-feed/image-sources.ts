// CloudFront can sign the same immutable image separately for the grid and feed.
function resource(src: string) {
  const url = new URL(src, "https://local.invalid");
  for (const key of ["Expires", "Signature", "Key-Pair-Id", "Policy"]) {
    url.searchParams.delete(key);
  }
  return url.href;
}

// The first source stays visible while a different rendition decodes.
export function imageSources(visible?: string, incoming?: string) {
  if (!visible) return incoming ? [incoming] : [];
  if (!incoming || visible === incoming || resource(visible) === resource(incoming)) {
    return [visible];
  }
  return [visible, incoming];
}

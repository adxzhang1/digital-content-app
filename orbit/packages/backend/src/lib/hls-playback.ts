const signingFields = ["Policy", "Signature", "Key-Pair-Id"] as const;

export function manifestQuery(signature: URLSearchParams) {
  const query = new URLSearchParams(signature);
  for (const name of signingFields) {
    const value = signature.get(name);
    if (!value) throw new Error(`Missing HLS signing field ${name}`);
    // CloudFront consumes the standard fields. Forward copies only on playlist requests.
    query.set(`Hls-${name}`, value);
  }
  return query;
}

export function readPlaybackSignature(query: URLSearchParams) {
  const signature = new URLSearchParams();
  for (const name of signingFields) {
    const values = query.getAll(`Hls-${name}`);
    if (values.length !== 1 || !values[0]) return undefined;
    signature.set(name, values[0]);
  }
  return signature;
}

export function rewritePlaylist(manifest: string, signature: URLSearchParams) {
  const playlistQuery = manifestQuery(signature).toString();
  const segmentQuery = signature.toString();
  function signReference(uri: string) {
    // Only attach playback credentials to references on this distribution.
    if (/^[a-z][a-z0-9+.-]*:|^\/\/|\\/i.test(uri)) return uri;
    const [reference, fragment] = uri.split(/#(.*)/s);
    const isPlaylist = reference.split("?")[0].endsWith(".m3u8");
    const query = isPlaylist ? playlistQuery : segmentQuery;
    return reference + (reference.includes("?") ? "&" : "?") + query +
      (fragment === undefined ? "" : "#" + fragment);
  }

  return manifest.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (!trimmed.startsWith("#")) return signReference(trimmed);
    if (!trimmed.startsWith("#EXT")) return line;
    return line.replace(/([:,])URI="([^"]+)"/g, (_, separator, uri: string) =>
      `${separator}URI="${signReference(uri)}"`
    );
  }).join("\n");
}

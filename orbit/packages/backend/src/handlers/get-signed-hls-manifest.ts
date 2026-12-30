import { GetObjectCommand } from "@aws-sdk/client-s3";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { requireEnv } from "../lib/env.js";
import { readPlaybackSignature, rewritePlaylist } from "../lib/hls-playback.js";
import { s3Client } from "../lib/s3.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const responseHeaders = {
  // Rewritten playlists carry temporary access to the media segments.
  "cache-control": "private, no-store",
  "access-control-allow-origin": "*"
};

const json = (
  statusCode: number,
  body: Record<string, unknown>
): APIGatewayProxyStructuredResultV2 => ({
  statusCode,
  headers: {
    ...responseHeaders,
    "content-type": "application/json"
  },
  body: JSON.stringify(body)
});

const getManifestKey = (rawPath: string) => {
  const key = decodeURIComponent(rawPath.replace(/^\/+/, ""));

  return key.endsWith(".m3u8") ? key : undefined;
};

const getS3Text = async (key: string) => {
  const result = await s3Client.send(
    new GetObjectCommand({
      Bucket: mediaBucketName,
      Key: key
    })
  );

  if (!result.Body) {
    throw new Error(`Manifest ${key} is empty.`);
  }

  return result.Body.transformToString();
};

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const manifestKey = getManifestKey(event.rawPath ?? "");

  if (!manifestKey) {
    return json(404, {
      code: "NOT_FOUND",
      message: "Manifest not found."
    });
  }

  const signature = readPlaybackSignature(new URLSearchParams(event.rawQueryString));
  if (!signature) {
    return json(403, { code: "PLAYBACK_SIGNATURE_REQUIRED", message: "Request a fresh playback URL." });
  }
  const manifest = await getS3Text(manifestKey);
  return {
    statusCode: 200,
    headers: {
      ...responseHeaders,
      "content-type": "application/vnd.apple.mpegurl"
    },
    body: rewritePlaylist(manifest, signature)
  };
}

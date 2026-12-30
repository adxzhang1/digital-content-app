import { createPrivateKey } from "node:crypto";
import {
  GetParameterCommand,
  SSMClient
} from "@aws-sdk/client-ssm";
import { getSignedUrl } from "@aws-sdk/cloudfront-signer";
import { manifestQuery } from "./hls-playback.js";

const ssmClient = new SSMClient({});

let cached: { name: string; expiresAt: number; key: Promise<string> } | undefined;

async function loadPrivateKey(name: string) {
  const result = await ssmClient.send(new GetParameterCommand({
    Name: name, WithDecryption: true
  }));
  const privateKey = result.Parameter?.Value?.replace(/\\n/g, "\n");
  if (!privateKey) throw new Error("Media signing private key parameter is empty.");
  // A malformed PEM is also a failed load, not a cacheable value.
  createPrivateKey(privateKey);
  return privateKey;
}

function getPrivateKey(name: string) {
  if (cached?.name === name && cached.expiresAt > Date.now()) return cached.key;
  // All URLs on a page share one SSM read. A rejected read must not break
  // every subsequent invocation in the same warm Lambda environment.
  const key = loadPrivateKey(name).catch(error => {
    if (cached?.key === key) cached = undefined;
    throw error;
  });
  cached = { name, expiresAt: Date.now() + 5 * 60_000, key };
  return key;
}

export type MediaSigningConfig = {
  baseUrl: string;
  keyPairId: string;
  privateKeyParameterName: string;
  expiresInSeconds: number;
};

export const getSignedCloudFrontUrl = async (
  url: string,
  config: MediaSigningConfig
) => {
  const privateKey = await getPrivateKey(config.privateKeyParameterName);

  return getSignedUrl({
    url,
    keyPairId: config.keyPairId,
    privateKey,
    dateLessThan: new Date(Date.now() + config.expiresInSeconds * 1000)
  });
};

function processedMediaUrl(config: MediaSigningConfig, key: unknown) {
  if (typeof key !== "string" || !key) return undefined;
  const path = key.split("/").map(encodeURIComponent).join("/");
  return config.baseUrl.replace(/\/$/, "") + "/" + path;
}

export async function getSignedProcessedMediaUrl(config: MediaSigningConfig, key: unknown) {
  const url = processedMediaUrl(config, key);
  return url ? getSignedCloudFrontUrl(url, config) : undefined;
}

export async function getSignedHlsManifestUrl(
  config: MediaSigningConfig,
  playlistKey: unknown,
  hlsPrefix: unknown
) {
  const url = processedMediaUrl(config, playlistKey);
  const folder = processedMediaUrl(config, hlsPrefix);
  if (!url || !folder || !url.startsWith(folder + "/")) return undefined;

  // A player needs the manifest, its playlists, and the segments in this folder.
  const privateKey = await getPrivateKey(config.privateKeyParameterName);
  const expiresAt = Math.floor(Date.now() / 1000) + config.expiresInSeconds;
  const policy = JSON.stringify({
    Statement: [
      {
        Resource: folder + "/*",
        Condition: {
          DateLessThan: {
            "AWS:EpochTime": expiresAt
          }
        }
      }
    ]
  });

  const signed = new URL(getSignedUrl({
    url,
    keyPairId: config.keyPairId,
    privateKey,
    policy
  }));
  signed.search = manifestQuery(signed.searchParams).toString();
  return signed.toString();
}

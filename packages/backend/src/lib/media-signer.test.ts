import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { SSMClient } from "@aws-sdk/client-ssm";
import { getSignedHlsManifestUrl, getSignedProcessedMediaUrl } from "./media-signer.js";

test("sign media by object path and HLS manifests only within the requested folder", async t => {
  const config = {
    baseUrl: "https://cdn.test/files/", keyPairId: "pair",
    privateKeyParameterName: "test-media", expiresInSeconds: 600
  };
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const read = t.mock.method(SSMClient.prototype, "send", async () => ({
    Parameter: { Value: privateKey.export({ type: "pkcs8", format: "pem" }) }
  }));
  const prefix = "posts/clip/hls";
  for (const invalid of ["", null, 42, undefined]) {
    assert.equal(await getSignedProcessedMediaUrl(config, invalid), undefined);
  }
  assert.equal(await getSignedHlsManifestUrl(config, prefix + "-other/master.m3u8", prefix), undefined);
  assert.equal(read.mock.callCount(), 0);

  const photo = new URL((await getSignedProcessedMediaUrl(config, "posts/photo #1.jpg"))!);
  assert.equal(photo.pathname, "/files/posts/photo%20%231.jpg");
  assert.ok(photo.searchParams.has("Signature"));

  const playlist = new URL((await getSignedHlsManifestUrl(config, prefix + "/master.m3u8", prefix))!);
  assert.equal(playlist.pathname, "/files/posts/clip/hls/master.m3u8");
  for (const field of ["Policy", "Signature", "Key-Pair-Id"]) {
    assert.ok(playlist.searchParams.has(field));
    assert.equal(playlist.searchParams.get("Hls-" + field), playlist.searchParams.get(field));
  }
  assert.equal(read.mock.callCount(), 1);
});

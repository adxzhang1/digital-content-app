import { randomUUID } from "node:crypto";
import { DeleteObjectsCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { s3Client } from "./s3.js";

type Output = {
  Key: string;
  Body: Buffer;
  ContentType: "image/jpeg" | "image/webp";
};

// Every attempt owns a fresh prefix, including concurrent SQS deliveries.
// Only the bounded, resized outputs are buffered. Nothing is written until
// all originals, including the last item in an album, have been decoded.
export function imageBatch(parent: string) {
  const prefix = `${parent}/${randomUUID()}`;
  const outputs: Output[] = [];
  return {
    add(name: string, Body: Buffer, ContentType: Output["ContentType"]) {
      const Key = `${prefix}/${name}`;
      outputs.push({ Key, Body, ContentType });
      return Key;
    },

    async save(bucket: string) {
      const attempted: { Key: string }[] = [];
      try {
        for (const output of outputs) {
          attempted.push({ Key: output.Key });
          await s3Client.send(new PutObjectCommand({ Bucket: bucket, ...output }));
        }
      } catch (error) {
        // No publication has been attempted yet. A timed-out PUT may have
        // succeeded, so include it. Never remove originals or another attempt.
        try {
          const result = await s3Client.send(new DeleteObjectsCommand({
            Bucket: bucket, Delete: { Objects: attempted, Quiet: true }
          }));
          if (result.Errors?.length) throw new Error("Incomplete cleanup.");
        } catch {
          console.warn("Check unreferenced image outputs", { prefix });
        }
        throw error;
      }
    }
  };
}

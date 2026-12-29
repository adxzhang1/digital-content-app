import { recordIdPattern } from "@digital-content/core/ids";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  GetCommand, PutCommand, TransactWriteCommand, UpdateCommand, type GetCommandOutput
} from "@aws-sdk/lib-dynamodb";
import { authErrorResponse, requireOnboardedUser, type OnboardedUser } from "../lib/auth.js";
import { deletePostMedia, legacyPublishedMedia } from "../lib/delete-post-media.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { activeOwnerCondition } from "../lib/profile-state.js";
import { getProfileByUsername } from "../lib/profiles.js";

const postsTableName = requireEnv("POSTS_TABLE_NAME");
const profilesTableName = requireEnv("PROFILES_TABLE_NAME");
const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const leaseSeconds = 60;
const receiptSeconds = 24 * 60 * 60;
type Post = NonNullable<GetCommandOutput["Item"]>;

const denied = () => json(403, {
  code: "POST_DELETE_DENIED", message: "Only the profile owner can delete posts."
});
const changed = () => json(409, {
  code: "POST_CHANGED", message: "The post changed. Refresh and try again."
});
const inProgress = () => json(409, {
  code: "PURGE_IN_PROGRESS", message: "Media removal is already in progress. Try again in a minute."
});
const validDate = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));

function validTombstone(post: Post) {
  return validDate(post.deletedAt) && Number.isSafeInteger(post.version) && post.version > 0 &&
    ["GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"].every(field => post[field] === undefined);
}

function canResume(post: Post) {
  if (post.deletedFrom === "READY" || post.deletedFrom === "HIDDEN") return true;
  if (post.deletedFrom !== undefined && post.deletedFrom !== "LEGACY_PUBLISHED") return false;
  return legacyPublishedMedia(post.media);
}

// Compare the exact revision we authorized, including media on older rows
// without a version. An expired claim can only be replaced by a new version.
function revision(post: Post) {
  return {
    ConditionExpression:
      "profileId = :profile AND postId = :post AND createdAt = :created AND #status = :status AND " +
      "#media = :media AND attribute_not_exists(purgedAt) AND attribute_not_exists(expiresAt) AND " +
      "attribute_not_exists(failedAt) AND attribute_not_exists(failureReason) AND " +
      (post.deletedFrom === undefined ? "attribute_not_exists(deletedFrom)" : "deletedFrom = :priorOrigin") + " AND " +
      (post.version === undefined ? "attribute_not_exists(#version)" : "#version = :version") +
      (post.deletedAt === undefined ? " AND attribute_not_exists(deletedAt)" : " AND deletedAt = :deletedAt"),
    ExpressionAttributeNames: { "#status": "status", "#media": "media", "#version": "version" },
    ExpressionAttributeValues: {
      ":profile": post.profileId, ":post": post.postId, ":created": post.createdAt,
      ":status": post.status, ":media": post.media,
      ...(post.deletedFrom === undefined ? {} : { ":priorOrigin": post.deletedFrom }),
      ...(post.version === undefined ? {} : { ":version": post.version }),
      ...(post.deletedAt === undefined ? {} : { ":deletedAt": post.deletedAt })
    }
  };
}

async function withdraw(post: Post, owner: OnboardedUser, force: boolean) {
  const now = new Date();
  const seconds = Math.floor(now.getTime() / 1000);
  const claim = {
    ...post, status: "DELETED", deletedAt: post.deletedAt ?? now.toISOString(),
    deletedFrom: post.status === "DELETED" ? post.deletedFrom ?? "LEGACY_PUBLISHED" : post.status,
    version: (post.version ?? 0) + 1, purgeLeaseUntil: seconds + leaseSeconds
  };
  const match = revision(post);
  await documentClient.send(new TransactWriteCommand({
    TransactItems: [
      { Update: {
        TableName: postsTableName,
        Key: { PK: "POST#" + post.postId, SK: "METADATA" },
        ConditionExpression: match.ConditionExpression +
          " AND (attribute_not_exists(purgeLeaseUntil) OR purgeLeaseUntil <= :seconds)",
        UpdateExpression:
          "SET #status = :deleted, deletedAt = :removedAt, updatedAt = :now, #version = :next, " +
          "deletedFrom = :origin" + (force ? ", purgeLeaseUntil = :lease" : "") +
          " REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK",
        ExpressionAttributeNames: match.ExpressionAttributeNames,
        ExpressionAttributeValues: {
          ...match.ExpressionAttributeValues, ":deleted": claim.status, ":removedAt": claim.deletedAt,
          ":now": now.toISOString(), ":next": claim.version, ":seconds": seconds,
          ":origin": claim.deletedFrom,
          ...(force ? { ":lease": claim.purgeLeaseUntil } : {})
        }
      } },
      { ConditionCheck: {
        TableName: profilesTableName, Key: { PK: "PROFILE#" + owner.profileId, SK: "METADATA" },
        ...activeOwnerCondition(owner)
      } }
    ]
  }));
  return claim;
}

async function purge(claim: Post) {
  const { profileId, postId, createdAt, deletedAt, version, purgeLeaseUntil } = claim;
  const key = { PK: "POST#" + postId, SK: "METADATA" };
  const match = revision(claim);
  const condition = {
    TableName: postsTableName,
    ConditionExpression: match.ConditionExpression + " AND purgeLeaseUntil = :lease",
    ExpressionAttributeNames: match.ExpressionAttributeNames,
    ExpressionAttributeValues: { ...match.ExpressionAttributeValues, ":lease": purgeLeaseUntil }
  };
  try {
    await deletePostMedia(mediaBucketName, profileId, postId, claim.media);
    // Replace the payload only after all deletes succeeded. A lost response
    // can be replayed by this owner without touching storage again.
    await documentClient.send(new PutCommand({
      ...condition,
      Item: {
        ...key, postId, profileId, createdAt, deletedAt, version, status: "DELETED",
        purgedAt: new Date().toISOString(), expiresAt: Math.floor(Date.now() / 1000) + receiptSeconds
      }
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") return changed();
    // A failed or interrupted release is recoverable after the short lease.
    try {
      await documentClient.send(new UpdateCommand({
        ...condition, Key: key, UpdateExpression: "REMOVE purgeLeaseUntil"
      }));
    } catch (releaseError) {
      if (releaseError instanceof Error && releaseError.name === "ConditionalCheckFailedException") return changed();
      console.warn("Post removal lease release deferred.");
    }
    return json(503, {
      postId, deleteMode: "force", code: "MEDIA_DELETE_INCOMPLETE",
      message: "Your post is hidden. Retry permanent deletion to finish removing its media."
    });
  }
  return json(200, { postId, deleteMode: "force" });
}

export async function handler(event: APIGatewayProxyEventV2) {
  const username = event.pathParameters?.username?.trim().toLowerCase();
  const postId = event.pathParameters?.postId;
  if (!username) return json(400, { code: "USERNAME_REQUIRED", message: "Username is required." });
  if (!postId || !recordIdPattern.test(postId)) return json(400, { code: "POST_ID_REQUIRED", message: "A valid post id is required." });

  try {
    const owner = requireOnboardedUser(event);
    const profile = await getProfileByUsername(profilesTableName, username);
    if (!profile) return json(404, { code: "PROFILE_NOT_FOUND", message: "Profile not found." });
    if (profile.profileId !== owner.profileId || profile.userId !== owner.userId || !recordIdPattern.test(owner.profileId)) {
      return denied();
    }

    const { Item: post } = await documentClient.send(new GetCommand({
      TableName: postsTableName, Key: { PK: "POST#" + postId, SK: "METADATA" }, ConsistentRead: true
    }));
    if (!post || post.profileId !== owner.profileId || post.postId !== postId) {
      return json(404, { code: "POST_NOT_FOUND", message: "Post not found." });
    }

    const force = event.queryStringParameters?.deleteMode === "force" ||
      event.queryStringParameters?.forceDelete === "true";
    const success = () => json(200, { postId, deleteMode: force ? "force" : "soft" });

    if (post.status === "UPLOADING" || post.status === "PROCESSING") {
      return json(409, { code: "POST_BUSY", message: "Wait for the upload to finish before deleting this post." });
    }
    if (post.status === "FAILED" || post.failedAt !== undefined || post.failureReason !== undefined) {
      return json(409, { code: "POST_NOT_PUBLISHED", message: "Failed uploads cannot be deleted as published posts." });
    }
    if (!validDate(post.createdAt)) return changed();
    if (post.status === "DELETED") {
      if (!validTombstone(post)) return changed();
      if (post.purgedAt !== undefined) {
        return validDate(post.purgedAt) && post.media === undefined && post.purgeLeaseUntil === undefined &&
          Number.isSafeInteger(post.expiresAt)
          ? success() : changed();
      }
      if (!canResume(post)) return changed();
      if (post.purgeLeaseUntil > Math.floor(Date.now() / 1000)) return inProgress();
    } else if (!["READY", "HIDDEN"].includes(post.status) || post.deletedAt !== undefined ||
        post.deletedFrom !== undefined || post.purgeLeaseUntil !== undefined) {
      return changed();
    }
    if (!Array.isArray(post.media) || !post.media.length || post.expiresAt !== undefined ||
        post.purgedAt !== undefined || (post.version !== undefined &&
          (!Number.isSafeInteger(post.version) || post.version < 0 || post.version >= Number.MAX_SAFE_INTEGER))) {
      return changed();
    }
    if (post.status === "DELETED" && !force) return success();

    const claim = await withdraw(post, owner, force);
    return force ? purge(claim) : success();
  } catch (error) {
    const authError = authErrorResponse(error);
    if (authError) return authError;
    if (error instanceof TransactionCanceledException) {
      if (error.CancellationReasons?.[1]?.Code === "ConditionalCheckFailed") return denied();
      if (error.CancellationReasons?.some(reason =>
        reason.Code === "ConditionalCheckFailed" || reason.Code === "TransactionConflict")) return changed();
    }
    return json(503, {
      code: "POST_DELETE_UNCONFIRMED", message: "Could not confirm deletion. Please retry."
    });
  }
}

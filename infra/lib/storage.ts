import { CfnResource, Duration, RemovalPolicy } from "aws-cdk-lib";
import {
  AttributeType,
  BillingMode,
  ProjectionType,
  Table
} from "aws-cdk-lib/aws-dynamodb";
import {
  Bucket,
  BlockPublicAccess,
  HttpMethods,
  ObjectOwnership
} from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

export function createTables(scope: Construct, production: boolean) {
  const key = (name: string) => ({ name, type: AttributeType.STRING });
  const table = (id: string, timeToLiveAttribute?: string) => new Table(scope, id, {
    partitionKey: key("PK"),
    sortKey: key("SK"),
    billingMode: BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.RETAIN,
    deletionProtection: production,
    pointInTimeRecoverySpecification: production
      ? { pointInTimeRecoveryEnabled: true }
      : undefined,
    timeToLiveAttribute
  });
  const posts = table("PostsTable", "expiresAt");
  posts.addGlobalSecondaryIndex({
    indexName: "GSI1",
    partitionKey: key("GSI1PK"),
    sortKey: key("GSI1SK"),
    projectionType: ProjectionType.ALL
  });
  posts.addGlobalSecondaryIndex({
    indexName: "GSI2",
    partitionKey: key("GSI2PK"),
    sortKey: key("GSI2SK"),
    projectionType: ProjectionType.KEYS_ONLY
  });
  const tables = {
    posts,
    users: table("UsersTable"),
    profiles: table("ProfilesTable", "uploadExpiresAt"),
    subscriptions: table("SubscriptionsTable")
  };

  // A private request must never be reachable by post or profile handlers.
  // Only open requests have index keys, and message bodies stay off the index.
  const support = table("SupportTable", "expiresAt");
  support.addGlobalSecondaryIndex({
    indexName: "OpenRequests",
    partitionKey: key("queue"),
    sortKey: key("position"),
    projectionType: ProjectionType.KEYS_ONLY
  });
  return { tables, support };
}

export function createMediaStorage(scope: Construct, production: boolean, origins: string[]) {
  const mediaBucket = new Bucket(scope, "MediaBucket", {
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    enforceSSL: true,
    cors: [{
      allowedMethods: [HttpMethods.POST],
      allowedOrigins: origins,
      allowedHeaders: ["*"],
      maxAge: 600
    }],
    // Expire temporary uploads only. Keep customer originals and processed media.
    lifecycleRules: ["posts/original-v2/", "posts/input-v2/", "profiles/original-v2/"].map(prefix => ({
      prefix,
      expiration: Duration.days(30)
    })),
    removalPolicy: production ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    autoDeleteObjects: !production
  });
  if (!production) {
    // Preserve the legacy dev custom resource as well as the bucket.
    // Removing that resource during an update could trigger a purge.
    // The L2 auto-delete construct requires DESTROY at validation. Set the
    // retention policies on the generated CloudFormation resources directly.
    const bucket = mediaBucket.node.defaultChild as CfnResource;
    bucket.addOverride("DeletionPolicy", "Retain");
    bucket.addOverride("UpdateReplacePolicy", "Retain");
    const cleanup = mediaBucket.node.findChild("AutoDeleteObjectsCustomResource");
    (cleanup.node.defaultChild as CfnResource).applyRemovalPolicy(RemovalPolicy.RETAIN);
  }

  // Keep the existing private bucket and its cleanup resource in place.
  // Previously delivered media logs age out under the seven-day rule.
  new Bucket(scope, "CloudFrontLogsBucket", {
    autoDeleteObjects: true,
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    lifecycleRules: [{ expiration: Duration.days(7) }],
    objectOwnership: ObjectOwnership.OBJECT_WRITER,
    removalPolicy: RemovalPolicy.DESTROY
  });
  return mediaBucket;
}

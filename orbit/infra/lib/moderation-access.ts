import type { ITable } from "aws-cdk-lib/aws-dynamodb";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";

type Operation = "GetItem" | "BatchGetItem" | "Query" | "ConditionCheckItem" | "UpdateItem" | "DeleteItem" | "PutItem";

export function bindModerationAccess(
  fn: NodejsFunction,
  { users, profiles, posts }: Record<"users" | "profiles" | "posts", ITable>
) {
  fn.addEnvironment("USERS_TABLE_NAME", users.tableName);
  fn.addEnvironment("PROFILES_TABLE_NAME", profiles.tableName);
  fn.addEnvironment("POSTS_TABLE_NAME", posts.tableName);

  // DynamoDB authorizes each transaction item against its own partition key.
  // Keep the grants separate so an action on one partition never authorizes
  // that action on another partition in the same decision.
  function grant(table: ITable, operation: Operation, ...keys: string[]) {
    const write = ["PutItem", "DeleteItem", "UpdateItem"].includes(operation);
    fn.addToRolePolicy(new PolicyStatement({
      resources: [table.tableArn],
      actions: [`dynamodb:${operation}`],
      conditions: {
        "ForAllValues:StringLike": { "dynamodb:LeadingKeys": keys },
        Null: { "dynamodb:LeadingKeys": "false" },
        // ConditionCheckItem is already specific to an item in a transaction.
        // IAM doesn't expose EnclosingOperation on this permission. Requiring
        // it causes an implicit deny, including for a valid moderation grant.
        ...(write && { StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" } }),
        ...((write || operation === "ConditionCheckItem") && {
          StringEqualsIfExists: { "dynamodb:ReturnValues": "NONE" }
        })
      }
    }));
  }

  grant(users, "GetItem", "FIREBASE_UID#*");
  grant(users, "ConditionCheckItem", "FIREBASE_UID#*");
  grant(profiles, "GetItem", "PROFILE#*");
  grant(profiles, "ConditionCheckItem", "PROFILE#*");

  const open = "MODERATION#OPEN";
  const closed = "MODERATION#CLOSED";
  grant(posts, "GetItem", "POST#*", open, closed);
  // Check comment authors and current restoration eligibility within a page.
  grant(posts, "BatchGetItem", "POST#*");
  grant(posts, "Query", open, closed);
  grant(posts, "ConditionCheckItem", "POST#*");
  grant(posts, "UpdateItem", "POST#*", closed);
  // A decision and the affected author's private notice commit together.
  grant(posts, "PutItem", closed, "PROFILE#*");
  // Removing a comment also removes the corresponding profile inbox entry.
  grant(posts, "DeleteItem", open, "POST#*", "PROFILE#*");
}

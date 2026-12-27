import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { cert, deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const stackName = "DigitalContentApp-dev";
const project = "digital-content-app-dev";
const id = /^[a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const metadata = PK => ({ PK, SK: "METADATA" });

// Only our own fixed diagnostics may reach the terminal. AWS exceptions,
// signed links, assertion values and Firebase responses can contain secrets.
export class CheckFailed extends Error {}
export function check(ok, message) {
  if (!ok) throw new CheckFailed(message);
}

function deployment(region, withWeb) {
  const aws = (...args) => JSON.parse(execFileSync("aws", [
    ...args, "--region", region, "--output", "json", "--no-cli-pager"
  ], { stdio: ["ignore", "pipe", "pipe"], timeout: 30000, maxBuffer: 4 * 1024 * 1024 }));
  const cfn = action => aws("cloudformation", action, "--stack-name", stackName);
  const [stack] = cfn("describe-stacks").Stacks;
  check(stack.StackName === stackName && ["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(stack.StackStatus),
    "Expected a stable DigitalContentApp-dev stack.");
  const account = stack.StackId.split(":")[4];
  check(/^\d{12}$/.test(account) && stack.StackId.split(":")[3] === region, "Unexpected AWS target.");
  const resources = cfn("list-stack-resources").StackResourceSummaries;
  function resource(type, prefix) {
    const matches = resources.filter(item => item.ResourceType === type && item.LogicalResourceId.startsWith(prefix));
    check(matches.length === 1 && matches[0].PhysicalResourceId, "Expected one dev stack resource per role.");
    return matches[0].PhysicalResourceId;
  }
  const output = name => stack.Outputs.find(item => item.OutputKey === name)?.OutputValue;
  const api = output("ApiUrl"), media = output("MediaUrl");
  const apiId = resource("AWS::ApiGatewayV2::Api", "HttpApi");
  check(api === process.env.NEXT_PUBLIC_API_URL &&
    api === `https://${apiId}.execute-api.${region}.amazonaws.com`, "Dev API output mismatch.");
  const distribution = resource("AWS::CloudFront::Distribution", "MediaDistribution");
  const domain = aws("cloudfront", "get-distribution", "--id", distribution).Distribution.DomainName;
  check(media === "https://" + domain && /^https:\/\/d[a-z0-9]+\.cloudfront\.net$/.test(media),
    "Dev media output mismatch.");
  const web = output("WebUrl");
  if (withWeb) {
    const webId = resource("AWS::CloudFront::Distribution", "WebDistribution");
    const site = aws("cloudfront", "get-distribution", "--id", webId).Distribution;
    check(site.Status === "Deployed" && site.DistributionConfig.Enabled &&
      webId === output("WebDistributionId") && web === "https://" + site.DomainName &&
      /^https:\/\/d[a-z0-9]+\.cloudfront\.net$/.test(web) && web !== media, "Dev web output mismatch.");
  }
  function table(name) {
    const physical = resource("AWS::DynamoDB::Table", name + "Table");
    check(physical.startsWith(stackName + "-" + name + "Table"), "Unexpected dev table name.");
    return `arn:aws:dynamodb:${region}:${account}:table/${physical}`;
  }
  return {
    api, media, region, web, bucket: resource("AWS::S3::Bucket", "MediaBucket"),
    users: table("Users"), profiles: table("Profiles"), posts: table("Posts"),
    subscriptions: table("Subscriptions"), support: table("Support")
  };
}

export function createContext(withWeb = false) {
  const { AWS_REGION: region, NEXT_PUBLIC_FIREBASE_API_KEY: key,
    GOOGLE_APPLICATION_CREDENTIALS: file, NEXT_PUBLIC_FIREBASE_PROJECT_ID: webProject } = process.env;
  check(file && key && region && /^[a-z]{2}-[a-z]+-\d+$/.test(region) && webProject === project &&
    !process.env.FIREBASE_AUTH_EMULATOR_HOST && !process.env.AWS_ENDPOINT_URL &&
    !process.env.AWS_ENDPOINT_URL_CLOUDFORMATION && !process.env.AWS_ENDPOINT_URL_CLOUDFRONT,
    "Check AWS_REGION, GOOGLE_APPLICATION_CREDENTIALS and dev web environment.");
  const service = JSON.parse(readFileSync(file, "utf8"));
  check(service.project_id === project && service.client_email.endsWith("@" + project + ".iam.gserviceaccount.com"),
    "Expected the dev Firebase Admin identity.");
  const stack = deployment(region, withWeb);
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region, ignoreConfiguredEndpointUrls: true }));
  const app = initializeApp({ credential: cert(service), projectId: project });
  const auth = getAuth(app);
  const run = {
    requestId: randomUUID(), helpRequestId: randomUUID(), preview: "A disposable studio preview",
    title: "QA " + randomBytes(8).toString("hex"), people: [], days: new Set()
  };

  async function api(user, path, method = "GET", body, expected = 200) {
    const response = await fetch(stack.api + path, {
      method, redirect: "error", signal: AbortSignal.timeout(20000),
      headers: {
        ...(user && { authorization: "Bearer " + user.token }),
        ...(body && { "content-type": "application/json" })
      },
      body: body && JSON.stringify(body)
    });
    check(response.status === expected,
      `${method} ${path.split("?")[0]} returned ${response.status}, expected ${expected}.`);
    return response.json();
  }

  async function account(verified) {
    const username = "orbit-qa-" + randomBytes(9).toString("hex");
    const email = username + "@example.invalid";
    const password = randomBytes(30).toString("base64url") + "1!Az";
    const { uid } = await auth.createUser({ email, password, emailVerified: verified });
    const person = { uid, username, email };
    if (withWeb && !verified) {
      person.checkWeb = async (path, photoKey, video) => {
        const { checkHostedViewer } = await import("./dev-hosted-viewer.mjs");
        await checkHostedViewer(stack, { email, password }, path, run.title, run.preview, photoKey, video);
      };
    }
    run.people.push(person);
    console.log("Created disposable dev account", username);
    async function signIn() {
      const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" +
        encodeURIComponent(key), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true })
      });
      const result = await response.json();
      check(response.ok && result.localId === uid, "Dev password sign-in failed.");
      const claims = await auth.verifyIdToken(result.idToken);
      check(claims.aud === project && claims.uid === uid && claims.email_verified === verified,
        "Unexpected Firebase project or user.");
      person.token = result.idToken;
    }
    await signIn();
    check((await api(person, "/me")).status === "needs_onboarding", "Expected fresh identity.");
    const { user } = await api(person, "/me/onboarding", "POST", { username, displayName: "Orbit QA" }, 201);
    check(user.username === username && user.email === email && id.test(user.userId) && id.test(user.profileId),
      "Unexpected onboarding result.");
    Object.assign(person, { userId: user.userId, profileId: user.profileId });
    await pause(1100); // A new ID token avoids the authorizer's pre-onboarding cache.
    await signIn();
    const ready = await api(person, "/me");
    check(ready.status === "ready" && ready.user.profileId === person.profileId &&
      ready.user.firebaseUid === uid, "Session failed to resolve the new profile.");
    // A fresh token tests a real authorizer cache miss. Only the disposable
    // viewer is disabled. The creator must remain able to remove the photo.
    person.disableViewer = async () => {
      check(run.people[1] === person && !verified && (await auth.getUser(uid)).email === email,
        "Refusing to change an unknown identity.");
      const previous = person.token;
      await pause(1100);
      await signIn();
      check(person.token !== previous, "Expected an uncached identity token.");
      check((await auth.updateUser(uid, { disabled: true })).disabled, "Test viewer still enabled.");
    };
    return person;
  }

  async function cleanup() {
    let failed = false;
    const attempt = async (label, operation) => {
      try { await operation(); }
      catch { failed = true; console.error("Cleanup incomplete for", label); }
    };
    try {
      // Recover a committed onboarding whose network response was lost.
      for (const p of run.people) {
        await attempt(p.username, async () => {
          const { Item } = await db.send(new GetCommand({
            TableName: stack.users, Key: metadata("FIREBASE_UID#" + p.uid), ConsistentRead: true
          }));
          if (!Item && !p.userId) return;
          check(Item && id.test(Item.userId) && id.test(Item.profileId) &&
            (!p.userId || (p.userId === Item.userId && p.profileId === Item.profileId)), "Identity mismatch.");
          p.userId = Item.userId;
          p.profileId = Item.profileId;
          p.verifiedOwner = true;
        });
      }
      const [creator, viewer] = run.people;
      let purged = false;
      if (creator?.verifiedOwner && run.postId) {
        await attempt("disposable media", async () => {
          const path = "/profiles/" + creator.username + "/posts/" + run.postId + "?deleteMode=force";
          // A crash or timeout can interrupt the upload check before READY.
          // Only retry against this run's authenticated, disposable post.
          for (let attempt = 0; ; attempt++) {
            try {
              const removed = await api(creator, path, "DELETE");
              check(removed.postId === run.postId && removed.deleteMode === "force", "Unexpected purge response.");
              purged = true;
              break;
            } catch (error) {
              if (attempt === 3) throw error;
              await pause(1500 * (attempt + 1));
            }
          }
          const receipt = await api(creator, path, "DELETE");
          check(receipt.postId === run.postId && receipt.deleteMode === "force", "Purge retry failed.");
        });
      }
      await attempt("disposable DynamoDB records", async () => {
        const deletes = [];
        function remove(TableName, Key, field, value) {
          deletes.push({ Delete: {
            TableName, Key,
            ...(field && {
              ConditionExpression: "attribute_not_exists(PK) OR #owner = :owner",
              ExpressionAttributeNames: { "#owner": field }, ExpressionAttributeValues: { ":owner": value }
            })
          } });
        }
        if (purged) {
          // The endpoint keeps a short-lived acknowledgement for lost replies.
          // Never remove unpublished, hidden or incomplete media records here.
          deletes.push({ Delete: {
            TableName: stack.posts, Key: metadata("POST#" + run.postId),
            ConditionExpression: "attribute_not_exists(PK) OR (profileId = :owner AND postId = :post AND " +
              "#state = :deleted AND attribute_exists(purgedAt) AND attribute_not_exists(#media))",
            ExpressionAttributeNames: { "#state": "status", "#media": "media" },
            ExpressionAttributeValues: { ":owner": creator.profileId, ":post": run.postId, ":deleted": "DELETED" }
          } });
        }
        for (const p of run.people.filter(person => person.verifiedOwner)) {
          remove(stack.users, metadata("FIREBASE_UID#" + p.uid), "userId", p.userId);
          remove(stack.users, metadata("USER#" + p.userId), "firebaseUid", p.uid);
          remove(stack.profiles, metadata("USERNAME#" + p.username), "profileId", p.profileId);
          remove(stack.profiles, metadata("PROFILE#" + p.profileId), "username", p.username);
          remove(stack.profiles, {
            PK: "SEARCH#" + p.username.slice(0, 2), SK: "USERNAME#" + p.username
          }, "profileId", p.profileId);
          for (const day of run.days) {
            remove(stack.posts, { PK: "UPLOAD_QUOTA#" + p.profileId, SK: day + "#POST" }, "used", 1);
            if (run.video && p === creator) {
              remove(stack.posts, { PK: "UPLOAD_QUOTA#" + p.profileId, SK: day + "#VIDEO" }, "used", 1);
            }
          }
        }
        if (creator?.verifiedOwner && viewer?.verifiedOwner) {
          const user = "USER#" + viewer.userId;
          const help = { PK: user, SK: "CASE#ACCOUNT" };
          const { Item: ticket } = await db.send(new GetCommand({
            TableName: stack.support, Key: help, ConsistentRead: true
          }));
          if (ticket) {
            // Withdrawing clears receipts. If the original POST response was
            // lost, its per-run receipt must still identify the test thread.
            check(ticket.id && (run.helpCaseId ? ticket.id === run.helpCaseId :
              ticket.messages?.[0]?.requestId === run.helpRequestId), "Support ownership mismatch.");
            remove(stack.support, help, "id", ticket.id);
          }
          const PK = "PROFILE#" + creator.profileId;
          const sub = { PK: user, SK: "SUBSCRIPTION#" + creator.profileId };
          remove(stack.subscriptions, sub, "subscriberUserId", viewer.userId);
          remove(stack.users, { PK: "ORBITS#" + viewer.userId, SK: "ORBIT#1" }, "title", run.title);
          remove(stack.posts, { PK, SK: "ACTIVITY_READ" });
          const { Items = [] } = await db.send(new QueryCommand({
            TableName: stack.posts, KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
            ExpressionAttributeValues: { ":pk": PK, ":prefix": "ACTIVITY#" }, Limit: 24, ConsistentRead: true
          }));
          for (const item of Items.filter(row => row.actorUserId === viewer.userId)) {
            remove(stack.posts, { PK, SK: item.SK }, "actorUserId", viewer.userId);
          }
          if (run.postId) {
            const post = "POST#" + run.postId;
            remove(stack.posts, {
              PK: "MODERATION#OPEN", SK: post + "#USER#" + viewer.userId
            }, "reporterId", viewer.userId);
            const receipt = { PK: user, SK: "COMMENT_REQUEST#" + run.requestId };
            const { Item } = await db.send(new GetCommand({
              TableName: stack.posts, Key: receipt, ConsistentRead: true
            }));
            const comment = Item?.commentId ?? run.commentId;
            if (comment) {
              remove(stack.posts, { PK: post, SK: "COMMENT#" + comment }, "profileId", viewer.profileId);
              remove(stack.posts, {
                PK: "MODERATION#OPEN", SK: post + "#COMMENT#" + comment + "#USER#" + creator.userId
              }, "reporterId", creator.userId);
            }
            remove(stack.posts, receipt, "postId", run.postId);
            remove(stack.posts, { PK: user, SK: "LAST_COMMENT" });
            remove(stack.posts, { PK: user, SK: "SAVED#" + run.postId }, "postId", run.postId);
            remove(stack.posts, { PK: post, SK: "LIKE#" + viewer.userId });
          }
        }
        if (deletes.length) await db.send(new TransactWriteCommand({ TransactItems: deletes }));
      });
      for (const p of run.people) {
        await attempt(p.username, async () => {
          check((await auth.getUser(p.uid)).email === p.email, "Unknown Firebase identity.");
          await auth.deleteUser(p.uid);
        });
      }
    } finally {
      db.destroy();
      await deleteApp(app);
    }
    check(!failed, "Verify the disposable records in the dev stack.");
    console.log("Removed temporary dev accounts and test records.");
  }
  return { stack, run, api, account, cleanup };
}

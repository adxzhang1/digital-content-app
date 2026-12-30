import assert from "node:assert/strict";
import test from "node:test";
import { verifyModerationRole } from "../scripts/check-moderation-role.mjs";

const region = "us-west-2";
const stack = "DigitalContentApp-dev-";

test("the role checker requires a deployment stage and AWS region before contacting AWS", () => {
  const read = () => assert.fail("unexpected AWS call");
  assert.throws(() => verifyModerationRole("other", region, read), /stage/);
  assert.throws(() => verifyModerationRole("dev", undefined, read), /AWS_REGION/);
});

test("the role checker runs read-only simulations and rejects missing or overly broad permissions", () => {
  const calls = [];
  function read(service, operation, ...args) {
    calls.push(service + ":" + operation);
    const arg = name => args[args.indexOf(name) + 1];
    if (service === "cloudformation" && operation === "list-stack-resources") {
      assert.equal(arg("--stack-name"), "DigitalContentApp-dev");
      return { StackResourceSummaries: [
        "ModerationHandlerServiceRole", "UsersTable", "ProfilesTable", "PostsTable"
      ].map(id => ({
        ResourceType: id.endsWith("Table") ? "AWS::DynamoDB::Table" : "AWS::IAM::Role",
        LogicalResourceId: id + "ABCDEF01", PhysicalResourceId: stack + id
      })) };
    }
    if (service === "iam" && operation === "get-role") {
      assert.equal(arg("--role-name"), stack + "ModerationHandlerServiceRole");
      return "arn:aws:iam::123456789012:role/" + arg("--role-name");
    }
    assert.equal(service + ":" + operation, "iam:simulate-principal-policy");
    assert.match(arg("--resource-arns"), /^arn:aws:dynamodb:us-west-2:123456789012:table\/DigitalContentApp-dev-/);
    const context = JSON.parse(arg("--context-entries"));
    const leading = context.find(row => row.ContextKeyName === "dynamodb:LeadingKeys");
    assert.equal(leading.ContextKeyType, "stringList");
    assert.equal(leading.ContextKeyValues.length, 1);
    // A missing simulation result must also fail even for an expected denial.
    return { EvaluationResults: [
      { EvalActionName: "dynamodb:Scan", EvalDecision: "allowed" },
      { EvalActionName: "dynamodb:ConditionCheckItem", EvalDecision: "implicitDeny" }
    ] };
  }
  assert.throws(() => verifyModerationRole("dev", region, read), error => {
    assert.match(error.message, /Users FIREBASE_UID#fixture ConditionCheckItem expected allow/);
    assert.match(error.message, /Posts MODERATION#OPEN Scan expected deny/);
    assert.match(error.message, /Posts USER#fixture Query expected deny/);
    return true;
  });
  assert.equal(calls.filter(call => call === "iam:simulate-principal-policy").length, 12);
});

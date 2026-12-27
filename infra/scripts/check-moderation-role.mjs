import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const checks = [
  // Table, synthetic leading key, operations that should be allowed in
  // TransactWriteItems context. All other actions in this list must be denied.
  ["Users", "FIREBASE_UID#fixture", ["GetItem", "ConditionCheckItem"]],
  ["Users", "USER#fixture", []],
  ["Profiles", "PROFILE#fixture", ["GetItem", "ConditionCheckItem"]],
  ["Profiles", "USERNAME#fixture", []],
  ["Posts", "MODERATION#OPEN", ["GetItem", "Query", "DeleteItem"]],
  ["Posts", "MODERATION#CLOSED", ["GetItem", "Query", "PutItem", "UpdateItem"]],
  ["Posts", "POST#fixture", ["GetItem", "BatchGetItem", "ConditionCheckItem", "UpdateItem", "DeleteItem"]],
  ["Posts", "PROFILE#fixture", ["PutItem", "DeleteItem"]],
  ["Posts", "USER#fixture", []]
];
const writes = ["UpdateItem", "PutItem", "DeleteItem"];
const actions = ["GetItem", "Query", "BatchGetItem", "ConditionCheckItem", "Scan", ...writes];

// Operator-initiated policy simulation only. No table API calls, test grants,
// credentials for the service role or access to actual reports are needed.
export function verifyModerationRole(stage, region, read) {
  if (!["dev", "prod"].includes(stage) || !/^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/.test(region)) {
    throw new Error("Specify AWS_REGION and one stage, dev or prod.");
  }
  const name = "DigitalContentApp-" + stage;
  const { StackResourceSummaries: resources } = read(
    "cloudformation", "list-stack-resources", "--stack-name", name, "--max-items", "500"
  );
  const physical = (type, logicalName) => {
    const id = new RegExp("^" + logicalName + "[A-F0-9]{8}$");
    const matches = resources.filter(row => row.ResourceType === type && id.test(row.LogicalResourceId));
    if (matches.length !== 1 || !matches[0].PhysicalResourceId?.startsWith(name + "-")) {
      throw new Error("Could not locate the deployed " + logicalName);
    }
    return matches[0].PhysicalResourceId;
  };
  const roleName = physical("AWS::IAM::Role", "ModerationHandlerServiceRole");
  const arn = read("iam", "get-role", "--role-name", roleName, "--query", "Role.Arn");
  const account = /^arn:aws:iam::([0-9]{12}):role\//.exec(arn)?.[1];
  if (!account || !arn.endsWith("/" + roleName)) throw new Error("Unexpected moderation role.");
  let checked = 0;
  const failures = [];

  function simulate(table, key, options, allowed) {
    const target = physical("AWS::DynamoDB::Table", table + "Table");
    const context = [
      { ContextKeyName: "dynamodb:LeadingKeys", ContextKeyValues: [key], ContextKeyType: "stringList" }
    ];
    if (options.transaction) {
      context.push({ ContextKeyName: "dynamodb:EnclosingOperation",
        ContextKeyValues: ["TransactWriteItems"], ContextKeyType: "string" });
    }
    if (options.returnValues) {
      context.push({ ContextKeyName: "dynamodb:ReturnValues",
        ContextKeyValues: [options.returnValues], ContextKeyType: "string" });
    }
    const operations = options.actions ?? actions;
    const names = operations.map(op => "dynamodb:" + op);
    const result = read("iam", "simulate-principal-policy", "--policy-source-arn", arn,
      "--resource-arns", "arn:aws:dynamodb:" + region + ":" + account + ":table/" + target,
      "--action-names", ...names, "--context-entries", JSON.stringify(context));
    for (const op of operations) {
      const evaluation = result.EvaluationResults.find(row => row.EvalActionName === "dynamodb:" + op);
      const expected = allowed.includes(op);
      const decision = evaluation?.EvalDecision;
      const ok = expected ? decision === "allowed" : ["implicitDeny", "explicitDeny"].includes(decision);
      if (!ok) failures.push([table, key, op, expected ? "expected allow" : "expected deny"].join(" "));
      checked++;
    }
  }
  for (const [table, key, allowed] of checks) {
    simulate(table, key, { transaction: true }, allowed);
  }
  simulate("Posts", "POST#fixture", { actions: writes }, []);
  simulate("Posts", "MODERATION#CLOSED", { actions: writes }, []);
  simulate("Posts", "POST#fixture", {
    actions: ["ConditionCheckItem", "UpdateItem", "DeleteItem"], transaction: true, returnValues: "ALL_OLD"
  }, []);
  if (failures.length) throw new Error("Unexpected IAM results\n" + failures.join("\n"));
  return checked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  function aws(...args) {
    try {
      return JSON.parse(execFileSync("aws", [...args, "--region", process.env.AWS_REGION,
        "--output", "json", "--no-cli-pager"], { encoding: "utf8", timeout: 30_000, stdio: "pipe" }));
    } catch {
      throw new Error("Could not run " + args.slice(0, 2).join(" ") + ". Check region and read permissions.");
    }
  }
  try {
    const stage = process.argv.length === 3 && process.argv[2];
    const count = verifyModerationRole(stage, process.env.AWS_REGION, aws);
    console.log("Matched", count, "IAM simulation results for", stage + ". No table operations performed.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

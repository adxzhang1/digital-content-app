import ts from "typescript";

const fields = ["apiKey", "authDomain", "projectId", "appId"];

function productionSettings() {
  let expected;
  try {
    expected = JSON.parse(process.env.ORBIT_PROD_FIREBASE_CONFIG ?? "null");
  } catch {
    // Do not include the operator's configuration in logs.
  }
  if (!fields.every(key => typeof expected?.[key] === "string" && expected[key].trim())) {
    throw new Error("Set ORBIT_PROD_FIREBASE_CONFIG to the approved production Firebase web app JSON.");
  }
  return expected;
}

function property(object, name) {
  const matches = object.properties.filter(item => item.name?.text === name);
  if (matches.length === 1 && ts.isPropertyAssignment(matches[0])) return matches[0].initializer;
}

// Read the literals emitted from orbit/apps/web/src/lib/config.ts without executing
// the bundle. The minifier may inline requireConfigValue or keep the call.
// Require every copy of the API + Firebase pair to agree, including stale chunks.
export function checkProductionExport(scripts, api) {
  const expected = productionSettings();
  let found = false;
  function inspect(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const base = property(node, "apiBaseUrl");
      const firebase = property(node, "firebase");
      if (base && firebase) {
        const url = ts.isCallExpression(base) ? base.arguments[0] : base;
        if (!url || !ts.isStringLiteral(url) || url.text !== api) {
          throw new Error("Unexpected production NEXT_PUBLIC_API_URL. Clean and rebuild the export.");
        }
        if (!ts.isObjectLiteralExpression(firebase) || firebase.properties.length !== fields.length ||
            !fields.every(key => {
              const value = property(firebase, key);
              return value && ts.isStringLiteral(value) && value.text === expected[key];
            })) {
          throw new Error("Exported Firebase settings differ from ORBIT_PROD_FIREBASE_CONFIG. Clean and rebuild the export.");
        }
        found = true;
      }
    }
    ts.forEachChild(node, inspect);
  }

  for (const source of scripts) {
    if (!source.includes("apiBaseUrl") || !source.includes("firebase")) continue;
    const tree = ts.createSourceFile("bundle.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    if (tree.parseDiagnostics.length) throw new Error("Could not parse the production web bundle.");
    inspect(tree);
  }
  if (!found) throw new Error("Could not verify the exported production API and Firebase settings.");
}

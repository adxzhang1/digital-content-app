import { requireEnv } from "../src/lib/env.js";
import { indexCreators } from "../src/ops/index-creators.js";

const table = requireEnv("PROFILES_TABLE_NAME");
const region = requireEnv("AWS_REGION");
const args = process.argv.slice(2);
console.log(args[0] === "--apply" ? "Apply" : "Dry run", region, table);
console.table(await indexCreators(table, args));

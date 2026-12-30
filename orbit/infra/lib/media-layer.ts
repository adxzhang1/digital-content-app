import { execFileSync } from "node:child_process";
import { accessSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Architecture, Code, LayerVersion, Runtime } from "aws-cdk-lib/aws-lambda";
import type { Construct } from "constructs";

// Lambda's Node resolver includes /opt/nodejs/node_modules. Build once for
// all three media workers, pinning the platform independently of the host.
export function createMediaLayer(scope: Construct) {
  const source = fileURLToPath(new URL("../layers/sharp/nodejs", import.meta.url));
  return new LayerVersion(scope, "MediaLayer", {
    compatibleArchitectures: [Architecture.X86_64],
    compatibleRuntimes: [Runtime.NODEJS_26_X],
    code: Code.fromAsset(source, {
      exclude: ["node_modules"],
      bundling: {
        image: Runtime.NODEJS_26_X.bundlingImage,
        local: {
          tryBundle(outputDir) {
            const dest = join(outputDir, "nodejs");
            mkdirSync(dest, { recursive: true });
            for (const file of ["package.json", "package-lock.json"]) {
              copyFileSync(join(source, file), join(dest, file));
            }
            execFileSync("npm", [
              "ci", "--prefix", dest, "--os=linux", "--cpu=x64", "--libc=glibc",
              "--include=optional", "--prefer-offline", "--ignore-scripts",
              "--no-audit", "--no-fund"
            ], { stdio: "inherit" });
            // Optional native packages can fail silently during npm ci.
            for (const binary of ["sharp-linux-x64", "sharp-libvips-linux-x64"]) {
              accessSync(join(dest, "node_modules", "@img", binary, "package.json"));
            }
            return true;
          }
        }
      }
    })
  });
}

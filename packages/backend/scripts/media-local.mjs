// Launch the already-installed DynamoDB Local in memory, bound to loopback
// before Jetty starts. The standalone Java CLI also listens on LAN interfaces.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

assert.equal(process.argv.length, 3, "Usage: node packages/backend/scripts/media-local.mjs <DynamoDB Local directory>");
const root = realpathSync(process.argv[2]);
const jar = realpathSync(join(root, "DynamoDBLocal.jar"));
const lib = realpathSync(join(root, "DynamoDBLocal_lib"));
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const tmp = mkdtempSync(join(tmpdir(), "media-local-"));
const service = `
import software.amazon.dynamodb.services.local.main.ServerRunner;
import org.eclipse.jetty.server.Server;
import org.eclipse.jetty.server.ServerConnector;
class MediaLocal {
  public static void main(String[] args) throws Exception {
    var proxy = ServerRunner.createServerFromCommandLineArgs(new String[]{
      "-port", "18128", "-inMemory", "-sharedDb", "-disableTelemetry", "-cors", "http://127.0.0.1:18128"
    });
    var field = proxy.getClass().getDeclaredField("server");
    field.setAccessible(true);
    var server = (Server) field.get(proxy);
    if (server.isStarted() || server.getConnectors().length != 1) throw new AssertionError();
    var connector = (ServerConnector) server.getConnectors()[0];
    connector.setHost("127.0.0.1");
    proxy.start();
    System.out.println("READY " + connector.getHost() + ":" + connector.getLocalPort());
    proxy.join();
  }
}`;

try {
  writeFileSync(join(tmp, "MediaLocal.java"), service);
  const env = { HOME: tmp, PATH: process.env.PATH, AWS_EC2_METADATA_DISABLED: "true" };
  const server = spawn(java, [
    "-Xmx224m", "-Duser.home=.", "-Djava.io.tmpdir=.", "-Djava.library.path=" + lib,
    "-cp", jar + delimiter + join(lib, "*"), "MediaLocal.java"
  ], { cwd: tmp, env, stdio: ["ignore", "pipe", "inherit"] });
  const stopped = once(server, "close");
  const stop = () => server.kill("SIGTERM");
  const timeout = setTimeout(stop, 30_000);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const lines = createInterface({ input: server.stdout });
    await new Promise((ready, reject) => {
      lines.on("line", line => {
        if (line === "READY 127.0.0.1:18128") ready();
        else console.log(line);
      });
      stopped.then(() => reject(new Error("DynamoDB Local failed to start on loopback.")), reject);
    });
    clearTimeout(timeout);
    const script = fileURLToPath(new URL("./media-local.ts", import.meta.url));
    const result = spawnSync(process.execPath, ["--import", "tsx", script], {
      env, stdio: "inherit", timeout: 90_000
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    clearTimeout(timeout);
    stop();
    await stopped;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

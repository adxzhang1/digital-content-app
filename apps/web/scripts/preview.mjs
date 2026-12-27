import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import sirv from "sirv";

const output = new URL("../out/", import.meta.url);
if (!existsSync(new URL("index.html", output))) {
  throw new Error("Run npm run build -w web before previewing the static export.");
}

// Evaluate the same CloudFront Function as the live site. In particular,
// both profile HTML and Next router requests must resolve to static shells.
const router = new URL("../../../infra/lib/web-router.js", import.meta.url);
const rewrite = runInNewContext(readFileSync(router, "utf8") + "\nhandler");
const notFound = readFileSync(new URL("404.html", output));
const serve = sirv(fileURLToPath(output), { maxAge: 0, extensions: [] });
const port = Number(process.env.PORT || 3000);

createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const [uri] = request.url.split("?", 1);
  request.url = rewrite({ request: { uri } }).uri;
  serve(request, response, () => {
    response.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end(notFound);
  });
}).listen(port, "127.0.0.1", () => console.log(`Previewing Orbit at http://127.0.0.1:${port}`));

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import sirv from "sirv";

// Run the deployed CloudFront function against the same paths in the local
// preview and the iOS fixture, including Next's profile and post payloads.
const router = new URL("../infra/lib/web-router.js", import.meta.url);
const rewrite = runInNewContext(readFileSync(router, "utf8") + "\nhandler");

export function serveExport(directory) {
  const serve = sirv(directory, { maxAge: 0, extensions: [] });
  return (request, response, notFound) => {
    const [uri] = request.url.split("?", 1);
    request.url = rewrite({ request: { uri } }).uri;
    serve(request, response, notFound);
  };
}

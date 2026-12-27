// CloudFront viewer-request function. Keep the browser URL (and query string)
// intact. Both the HTML and Next's router payloads use the exported shells.
function handler(event) {
  var request = event.request;
  var path = request.uri;

  path = path.replace(
    /^\/profiles\/[a-zA-Z0-9_-]{1,64}(?=\/|$)/,
    "/profiles/view"
  );
  path = path.replace(
    /^\/profiles\/view\/posts\/[a-zA-Z0-9_-]{1,100}(?=\/|$)/,
    "/profiles/view/posts/view"
  );

  if (path.endsWith("/")) {
    path += "index.html";
  } else if (!path.slice(path.lastIndexOf("/") + 1).includes(".")) {
    path += "/index.html";
  }

  request.uri = path;
  return request;
}

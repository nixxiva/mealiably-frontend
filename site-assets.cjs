const publicAssets = Object.freeze({
  "index.html": "text/html",
  "app.js": "text/javascript",
  "account.js": "text/javascript",
  "pantry.js": "text/javascript",
  "recipe-details.js": "text/javascript",
  "styles.css": "text/css",
});

function parseApiOrigin(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use an HTTP or HTTPS origin without credentials, a path, a query, or a fragment.");
  }
  return url;
}

function configureEntry(html, origin) {
  const apiMeta = /(<meta name="meal-planner-api" content=")[^"]*(">)/g;
  if ([...html.matchAll(apiMeta)].length !== 1) {
    throw new Error("Expected one meal-planner-api meta tag in index.html.");
  }
  return html.replace(apiMeta, (_match, start, end) => start + origin + end);
}

module.exports = { publicAssets, parseApiOrigin, configureEntry };

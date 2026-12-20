const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { publicAssets, parseApiOrigin, configureEntry } = require("./site-assets.cjs");

const port = Number(process.env.DAYPLATE_PORT || 3000);
const api = parseApiOrigin(process.env.DAYPLATE_API_ORIGIN || "http://127.0.0.1:3031");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Set DAYPLATE_PORT to a valid local port.");
}

createServer(async (request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  let pathname;
  try {
    pathname = new URL(request.url, "http://localhost").pathname;
  } catch {
    response.writeHead(400).end();
    return;
  }
  const file = pathname === "/" ? "index.html" : pathname.slice(1);
  if (!Object.hasOwn(publicAssets, file)) {
    response.writeHead(404).end();
    return;
  }
  const type = publicAssets[file];
  try {
    let body = await readFile(path.join(__dirname, file), "utf8");
    if (file === "index.html") {
      body = configureEntry(body, api.origin);
    }
    response.writeHead(200, { "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log("Mealiably is at http://localhost:" + port));

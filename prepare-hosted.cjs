const { lstat, mkdir, readFile, readdir, writeFile } = require("node:fs/promises");
const { isIP } = require("node:net");
const path = require("node:path");
const { publicAssets, parseApiOrigin, configureEntry } = require("./site-assets.cjs");

function hostedApiOrigin(value) {
  try {
    const url = parseApiOrigin(value);
    const hostname = url.hostname.replace(/\.$/, "");
    const localSuffix = /(?:^|\.)(?:localhost|local|internal|lan|test|example|invalid|onion)$|(?:^|\.)home\.arpa$/;
    const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    if (url.protocol === "https:" && hostname.includes(".") && !isIP(hostname) &&
        !localSuffix.test(hostname) && hostname.split(".").every((label) => dnsLabel.test(label))) {
      return url.origin;
    }
  } catch {
    // Keep invalid configuration values out of terminal output.
  }
  throw new Error("Set DAYPLATE_API_ORIGIN to the public HTTPS address of the Rails backend.");
}

async function prepareHostedFiles() {
  const apiOrigin = hostedApiOrigin(process.env.DAYPLATE_API_ORIGIN);
  const output = path.join(__dirname, "dist");
  const assets = await Promise.all(Object.keys(publicAssets).map(async (file) => {
    const input = path.join(__dirname, file);
    if (!(await lstat(input)).isFile()) throw new Error(`Expected a regular frontend file at ${file}.`);
    const contents = await readFile(input);
    return [file, file === "index.html" ? configureEntry(contents.toString("utf8"), apiOrigin) : contents];
  }));

  await mkdir(output, { recursive: true });
  if (!(await lstat(output)).isDirectory()) throw new Error("dist must be a normal directory.");
  for (const entry of await readdir(output, { withFileTypes: true })) {
    if (!entry.isFile() || !Object.hasOwn(publicAssets, entry.name)) {
      throw new Error("dist contains files outside the Mealiably asset list. Use an empty dist directory.");
    }
  }
  await Promise.all(assets.map(([file, contents]) => writeFile(path.join(output, file), contents)));
  console.log(`Prepared ${assets.length} Mealiably files in dist for ${apiOrigin}.`);
}

prepareHostedFiles().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

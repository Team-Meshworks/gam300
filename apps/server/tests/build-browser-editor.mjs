import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export async function buildBrowserEditor(directory) {
  const { build } = await import("../../web/node_modules/vite/dist/node/index.js");
  const built = await build({
    configFile: fileURLToPath(new URL("../../web/vite.config.ts", import.meta.url)),
    logLevel: "silent",
    build: { write: true, outDir: directory, emptyOutDir: false },
  });
  const output = (Array.isArray(built) ? built[0] : built).output;
  const largest = output
    .filter((file) => file.type === "asset" && file.fileName.endsWith(".glb"))
    .sort((a, b) => Buffer.byteLength(b.source) - Buffer.byteLength(a.source))[0];
  assert.ok(largest, "The actual catalogue must be present in the editor build");
  return {
    path: "/" + largest.fileName,
    bytes: Buffer.byteLength(largest.source),
    sha256: createHash("sha256").update(largest.source).digest("hex"),
  };
}

if (import.meta.main) {
  console.log(JSON.stringify(await buildBrowserEditor(process.argv[2])));
}

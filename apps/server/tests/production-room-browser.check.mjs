import assert from "node:assert/strict";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../../web/tests/browser-security.mjs";
import { placeAtRoomCenter } from "../../web/tests/placement-fixture.mjs";

const [
  origin,
  userName,
  projectId,
  environmentId,
  modelId,
  editorDirectory,
  artifactDirectory,
  authoringJson,
  scenario = "all",
] = process.argv.slice(2);
const authoring = JSON.parse(authoringJson);
const target = new URL(origin);
assert.equal(target.protocol, "https:");
assert.equal(target.hostname, "127.0.0.1");
assert.ok(
  userName && projectId && environmentId && modelId && editorDirectory && artifactDirectory,
);
assert.ok(["rooms", "authoring", "all"].includes(scenario));
await mkdir(artifactDirectory, { recursive: true });
// Both scenarios exercise the same production build in the fixture's private directory.
if (scenario !== "authoring") {
  console.time("Production editor build");
  const webRoot = fileURLToPath(new URL("../../web/", import.meta.url)).replaceAll("\\", "/");
  const { build } = await import("../../web/node_modules/vite/dist/node/index.js");
  await build({
    configFile: webRoot + "vite.config.ts",
    logLevel: "silent",
    build: { write: true, outDir: editorDirectory, emptyOutDir: false },
  });
  console.timeEnd("Production editor build");
}
console.time(`${scenario} Chrome startup`);
const browser = await launchBrowser({
  target: origin,
  args: ["--enable-unsafe-swiftshader"],
  verificationOutput: "stdout",
});
console.timeEnd(`${scenario} Chrome startup`);
const contexts = [];
let page;
const errors = [];
const failedResponses = [];
const consoleErrors = [];

async function openEditor(id = projectId) {
  console.time("Fresh context and login");
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1024 },
  });
  contexts.push(context);
  await context.addInitScript(() => {
    const connect = MediaElementAudioSourceNode.prototype.connect;
    MediaElementAudioSourceNode.prototype.connect = function (destination, ...args) {
      const result = connect.call(this, destination, ...args);
      if (
        destination instanceof PannerNode &&
        this.mediaElement.matches("audio[data-spatial-owner]")
      )
        window.spatialSource = this;
      return result;
    };
  });
  const next = await context.newPage();
  page = next;
  next.setDefaultTimeout(15000);
  next.on("pageerror", (error) => errors.push(error.message));
  next.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  next.on("response", (response) => {
    if (response.status() >= 400)
      failedResponses.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  const loginPage = await next.goto(origin + "/login");
  console.log(`Login page HTTP status: ${loginPage?.status()}`);
  assert.equal(loginPage?.status(), 200);
  await next.getByLabel("Username", { exact: true }).fill(userName);
  await next.getByLabel("Password", { exact: true }).fill("Synthetic-long-password1!");
  await next.getByRole("button", { name: "Log in", exact: true }).click();
  await next.waitForURL(origin + "/home");
  const session = await next.evaluate(async () => {
    const response = await fetch("/api/v1/auth/session", { cache: "no-store" });
    return { status: response.status, value: await response.json() };
  });
  assert.equal(session.status, 200);
  assert.equal(session.value.developmentAssetsAllowed, false);
  console.timeEnd("Fresh context and login");
  console.time("Load editor and scene");
  await next.goto(`${origin}/?projectId=${encodeURIComponent(id)}`);
  await next.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
  const chooser = next.getByRole("button", { name: "Close base model chooser", exact: true });
  if (await chooser.isVisible()) await chooser.click();
  console.timeEnd("Load editor and scene");
  return next;
}

async function readProject(current) {
  const response = await current.evaluate(async (id) => {
    const result = await fetch(`/api/v1/projects/${encodeURIComponent(id)}`, { cache: "no-store" });
    return { status: result.status, value: await result.json() };
  }, new URL(current.url()).searchParams.get("projectId"));
  assert.equal(response.status, 200);
  return response.value;
}

function waitForSave(current) {
  const projectPath = `/api/v1/projects/${new URL(current.url()).searchParams.get("projectId")}`;
  return current.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname === projectPath,
  );
}

async function checkRooms() {
  page = await openEditor();
  const thirdPerson = page.getByRole("button", { name: "Third person", exact: true });
  if ((await thirdPerson.getAttribute("aria-pressed")) !== "true") await thirdPerson.click();
  await page.getByRole("button", { name: "Rooms", exact: true }).click();
  const rooms = page.getByRole("group", { name: "Rooms options", exact: true });
  assert.equal(await rooms.getByRole("button", { name: "Starter room", exact: true }).count(), 0);
  await rooms.getByRole("button", { name: "Approved Starter room", exact: true }).click();
  let saved = waitForSave(page);
  await page.locator(".viewport-stage").click({ position: { x: 600, y: 350 } });
  assert.equal((await saved).status(), 200);
  await page.locator('.save-state[data-state="saved"]').waitFor();
  let project = await readProject(page);
  assert.equal(
    project.document.scenes[0].environmentAssetId.toLowerCase(),
    environmentId.toLowerCase(),
  );
  assert.equal(project.document.scenes[0].objects.length, 1);
  let room = project.document.scenes[0].objects[0];
  assert.equal(room.assetId.toLowerCase(), modelId.toLowerCase());
  assert.notEqual(room.assetId, "test-room-module-v1");
  const roomId = room.id;
  const initialPosition = [...room.transform.position];
  // Room transforms snap to adjoining slots, so request the opposite side.
  const requestedX = initialPosition[0] > 5 ? -15 : 15;

  await page.locator(".scene-tree .object-row").first().click();
  await page.getByRole("button", { name: "Position", exact: true }).click();
  const position = page.getByRole("textbox", { name: `${room.name} transform X (m)`, exact: true });
  await position.fill(String(requestedX));
  saved = waitForSave(page);
  await position.press("Enter");
  assert.equal((await saved).status(), 200);
  await page.locator('.save-state[data-state="saved"]').waitFor();
  project = await readProject(page);
  room = project.document.scenes[0].objects.find((object) => object.id === roomId);
  assert.ok(room);
  const movedPosition = [...room.transform.position];
  assert.ok(Math.hypot(...movedPosition.map((value, axis) => value - initialPosition[axis])) > 1);

  const rotation = page.getByRole("textbox", { name: `${room.name} rotation Y (°)`, exact: true });
  await rotation.fill("90");
  saved = waitForSave(page);
  await rotation.press("Enter");
  assert.equal((await saved).status(), 200);
  await page.locator('.save-state[data-state="saved"]').waitFor();
  project = await readProject(page);
  room = project.document.scenes[0].objects.find((object) => object.id === roomId);
  assert.ok(room);
  assert.ok(Math.abs(Math.abs(room.transform.rotation[1]) - Math.sin(Math.PI / 4)) < 1e-5);
  assert.equal(room.assetId.toLowerCase(), modelId.toLowerCase());
  assert.equal(JSON.stringify(project.document).includes("test-room-module-v1"), false);
  await page.screenshot({
    path: path.join(artifactDirectory, "01-transformed.png"),
    animations: "disabled",
  });
  await page.context().close();

  page = await openEditor();
  await page.locator(".scene-tree .object-row").first().click();
  await page.getByRole("button", { name: "Position", exact: true }).click();
  assert.ok(
    Math.abs(
      Number(
        await page
          .getByRole("textbox", {
            name: `${room.name} transform X (m)`,
            exact: true,
          })
          .inputValue(),
      ) - movedPosition[0],
    ) < 0.01,
  );
  assert.ok(
    Math.abs(
      Number(
        await page
          .getByRole("textbox", {
            name: `${room.name} rotation Y (°)`,
            exact: true,
          })
          .inputValue(),
      ) - 90,
    ) < 0.01,
  );
  const reopened = await readProject(page);
  const reopenedRoom = reopened.document.scenes[0].objects.find((object) => object.id === roomId);
  assert.ok(reopenedRoom);
  assert.equal(reopenedRoom.assetId.toLowerCase(), modelId.toLowerCase());
  reopenedRoom.transform.position.forEach((value, axis) =>
    assert.ok(Math.abs(value - movedPosition[axis]) < 1e-6),
  );
  assert.ok(Math.abs(Math.abs(reopenedRoom.transform.rotation[1]) - Math.sin(Math.PI / 4)) < 1e-5);
  assert.equal(JSON.stringify(reopened.document).includes("test-room-module-v1"), false);
  await page.screenshot({
    path: path.join(artifactDirectory, "02-reopened.png"),
    animations: "disabled",
  });
  await page.context().close();
  console.log(
    "production adjoining room saved and reopened with approved UUID, position and rotation",
  );
}

async function checkAssetAuthoring() {
  // A new real project must keep normal asset placement working after reopening
  page = await openEditor(authoring.projectId);
  await page.getByRole("button", { name: "Asset library", exact: true }).click();
  await page
    .locator(".asset-picker")
    .getByRole("button", { name: "Approved sample crate", exact: true })
    .click();
  await page.locator(".asset-picker").getByRole("button", { name: "Add", exact: true }).click();
  let saved = waitForSave(page);
  await placeAtRoomCenter(page);
  assert.equal((await saved).status(), 200);
  await page.locator('.save-state[data-state="saved"]').waitFor();
  let authored = await readProject(page);
  assert.equal(
    authored.document.scenes[0].objects.filter((object) => object.assetId === authoring.crateId)
      .length,
    1,
  );
  await page.context().close();
  page = await openEditor(authoring.projectId);
  await page.getByRole("button", { name: "Asset library", exact: true }).click();
  const stage = page.locator(".viewport-stage");
  const bounds = await stage.boundingBox();
  const card = await page
    .locator(".asset-picker")
    .getByRole("button", { name: "Approved sample crate", exact: true })
    .boundingBox();
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.mouse.move(card.x + card.width / 2 + 8, card.y + card.height / 2 + 8, { steps: 3 });
  const [dropped] = await Promise.all([
    waitForSave(page),
    (async () => {
      await page.mouse.move(bounds.x + bounds.width / 2 + 80, bounds.y + bounds.height / 2 + 30, {
        steps: 12,
      });
      await page.mouse.up();
    })(),
  ]);
  assert.equal(dropped.status(), 200);
  await page.locator('.save-state[data-state="saved"]').waitFor();
  authored = await readProject(page);
  const crates = authored.document.scenes[0].objects.filter(
    (object) => object.assetId === authoring.crateId,
  );
  assert.equal(crates.length, 2);
  console.log("Production asset placement saved through both Add and drag");

  // Approved production audio must survive saving and use its retained bytes after reopening
  await page.locator(`.object-row[data-object-id="${crates[0].id}"]`).click();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  await page
    .getByRole("group", { name: "Audio options", exact: true })
    .getByRole("button", { name: "Spatial Audio", exact: true })
    .click();
  const library = page.getByRole("dialog", { name: "Audio", exact: true });
  await library.getByRole("button", { name: "Approved spatial track", exact: true }).click();
  saved = waitForSave(page);
  await library.getByRole("button", { name: "Add", exact: true }).click();
  assert.equal((await saved).status(), 200);
  await page.locator('.save-state[data-state="saved"]').waitFor();
  await page.context().close();
  page = await openEditor(authoring.projectId);
  authored = await readProject(page);
  assert.equal(
    authored.document.scenes[0].objects.filter((object) => object.assetId === authoring.crateId)
      .length,
    2,
  );
  assert.ok(
    authored.document.scenes[0].objects.some((object) =>
      object.components?.some(
        (component) =>
          component.type === "audio" &&
          component.mode === "spatial" &&
          component.assetId === authoring.audioId,
      ),
    ),
  );
  const audioPath = `/api/v1/projects/${authoring.projectId}/assets/${authoring.audioId}/bytes`;
  // The player retries temporary 429/503 responses. Check the result of that same playback request.
  const audioBytes = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === audioPath && ![429, 503].includes(response.status()),
  );
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const playing = await audioBytes;
  assert.equal(playing.status(), 200);
  assert.equal(playing.headers()["content-type"], "audio/mp4");
  await page.getByLabel("Exhibition view", { exact: true }).waitFor({ state: "visible" });
  await page.getByLabel("Exhibition view", { exact: true }).click({ position: { x: 20, y: 20 } });
  await page.waitForFunction((ownerId) => {
    const source = window.spatialSource;
    const audio = source?.mediaElement;
    return (
      source?.context.state === "running" &&
      audio.dataset.spatialOwner === ownerId &&
      !audio.paused &&
      audio.currentTime > 0
    );
  }, crates[0].id);
  await page.screenshot({
    path: path.join(artifactDirectory, "03-production-spatial-audio.png"),
    animations: "disabled",
  });
  console.log(
    "production new project Add, reopen, drag and retained spatial audio playback passed",
  );
}

try {
  console.time(`${scenario} browser interactions`);
  if (scenario !== "authoring") await checkRooms();
  if (scenario !== "rooms") await checkAssetAuthoring();
  assert.deepEqual(errors, []);
  console.timeEnd(`${scenario} browser interactions`);
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(
      "Browser diagnostics:",
      JSON.stringify({
        url: page.url(),
        title: await page.title().catch(() => ""),
        body: (
          await page
            .locator("body")
            .innerText()
            .catch(() => "")
        ).slice(0, 1200),
        errors,
        consoleErrors,
        failedResponses,
      }),
    );
    await page
      .screenshot({ path: path.join(artifactDirectory, "failure.png"), animations: "disabled" })
      .catch(() => {});
  }
  throw error;
} finally {
  await Promise.all(contexts.map((context) => context.close().catch(() => {})));
  await browser.close();
}

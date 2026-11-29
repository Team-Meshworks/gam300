import { sceneNameInput } from "./authoring-project-fixture.mjs";
import { launchBrowser } from "./browser-security.mjs";
import { creationRecoveryFixture } from "./creation-recovery-fixture.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:5173").origin;
const fixture = JSON.parse(
  readFileSync(new URL("../shared/project/fixtures/m1-project.json", import.meta.url), "utf8"),
);
const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const browser = await launchBrowser({ target: base, args: ["--enable-unsafe-swiftshader"] });
const context = await browser.newContext();
const mainAuth = { account: alice };
let document = structuredClone(fixture),
  revision = 7,
  mode = "saved";
const delayedSave = Promise.withResolvers();
let catalogueUnavailable = true;
const writes = [],
  errors = [];
const api = (route) => serveApi(route, mainAuth);
async function serveApi(route, auth) {
  const request = route.request(),
    path = new URL(request.url()).pathname;
  const account = auth.account;
  if (await recovery.handle(route, account)) return;
  const json = (status, body) => route.fulfill({ status, json: body });
  if (path === "/api/v1/auth/session")
    return account
      ? json(200, {
          userId: account,
          displayName: "Student",
          role: "Creator",
          orgId: bob,
          mustChangePassword: false,
          developmentAssetsAllowed: true,
        })
      : json(401, {});
  if (request.headers()["x-spatia-account"] && request.headers()["x-spatia-account"] !== account)
    return json(403, {});
  if (path === "/api/v1/auth/csrf") return json(200, { requestToken: "test-token" });
  if (path === "/api/v1/assets") return catalogueUnavailable ? json(503, {}) : json(200, []);
  if (path === `/api/v1/projects/${fixture.projectId}/assets`) return json(200, []);
  if (path === `/api/v1/projects/${fixture.projectId}/publication-readiness`)
    return json(200, {
      projectId: fixture.projectId,
      revision,
      state: "Ready",
      approved: null,
      completionConfirmed: null,
    });
  if (path === "/api/v1/auth/logout") {
    auth.account = null;
    return route.fulfill({ status: 204 });
  }
  if (path === `/api/v1/projects/${fixture.projectId}`) {
    if (request.method() === "GET")
      return json(200, {
        projectId: fixture.projectId,
        revision,
        document,
        permissions: { canEdit: true },
      });
    const body = request.postDataJSON();
    writes.push(body);
    if (mode === "delayed") await delayedSave.promise;
    if (mode === "failed") return json(503, {});
    if (mode === "invalid") return json(422, { code: "invalid_document" });
    if (mode === "conflict" || body.expectedRevision !== revision) return json(409, {});
    assert.equal(request.headers()["x-csrf-token"], "test-token");
    document = body.document;
    revision++;
    return json(200, {
      projectId: fixture.projectId,
      clientMutationId: body.clientMutationId,
      revision,
    });
  }
  return json(404, {});
}
const recovery = creationRecoveryFixture();
await context.route("**/api/v1/**", api);
const page = await context.newPage();
await page.addInitScript(() => {
  window.editorCues = [];
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    const cue = new URL(this.src, location.href).pathname.match(/\/(save|warning)\.wav$/)?.[1];
    if (cue) window.editorCues.push(cue);
    return play.call(this);
  };
});
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", (dialog) => dialog.accept());
const url = `${base}/?projectId=${fixture.projectId}`;
const status = page.locator(".save-state");
async function projectOption(name) {
  await page.getByLabel("Project options", { exact: true }).click();
  await page.getByRole("button", { name, exact: true }).click();
}
async function ready() {
  await page.getByRole("button", { name: "Scenes", exact: true }).click();
  await (await sceneNameInput(page)).waitFor();
}
async function edit(name) {
  await (await sceneNameInput(page)).fill(name);
  await (await sceneNameInput(page)).press("Enter");
}
async function saved() {
  await page.waitForFunction(
    () => document.querySelector(".save-state")?.dataset.state === "saved",
  );
}

// On a touch layout the conflict notice stays out of the way of authoring controls, but its
// action must still be tappable above the scene canvas
async function touchConflictScenario() {
  const touch = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await touch.route("**/api/v1/**", api);
    const editor = await touch.newPage();
    editor.on("pageerror", (error) => errors.push(error.message));
    await editor.goto(url);
    await (await sceneNameInput(editor)).fill("Touch conflict edit");
    await (await sceneNameInput(editor)).press("Enter");
    const notice = editor.locator(".server-session-error");
    const action = notice.getByRole("button", { name: "Load saved version", exact: true });
    await action.waitFor();
    if (
      (await editor
        .getByRole("button", { name: "Scenes", exact: true })
        .getAttribute("aria-pressed")) === "true"
    )
      await editor.getByRole("button", { name: "Scenes", exact: true }).click();
    const centre = (box) => [box.x + box.width / 2, box.y + box.height / 2];
    const hit = (point) =>
      editor.evaluate(([x, y]) => {
        const element = document.elementFromPoint(x, y);
        return {
          action: element?.closest(".server-session-error button")?.textContent ?? null,
          notice: Boolean(element?.closest(".server-session-error")),
        };
      }, point);
    const [x, y] = centre(await action.boundingBox());
    assert.deepEqual(await hit([x, y]), { action: "Load saved version", notice: true });
    // The notice text still lets taps through to whatever lies under it
    assert.equal((await hit(centre(await notice.getByRole("alert").boundingBox()))).notice, false);
    await editor.touchscreen.tap(x, y);
    await editor.getByRole("dialog", { name: "Load the saved version?" }).waitFor();
  } finally {
    await touch.close();
  }
}

async function invalidateRecoveryRevision() {
  const key = ["account", alice, fixture.projectId];
  const update = (restored) =>
    page.evaluate(
      async ({ key, restored }) => {
        const database = await new Promise((resolve, reject) => {
          const request = indexedDB.open("vthere-local-drafts", 2);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise((resolve, reject) => {
            const transaction = database.transaction("session", "readwrite");
            const store = transaction.objectStore("session");
            const request = store.get(key);
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(transaction.error);
            request.onsuccess = () => {
              if (!request.result) {
                reject(new Error("Expected an existing recovery record"));
                transaction.abort();
                return;
              }
              store.put(restored ?? { ...request.result, revision: "invalid" }, key);
            };
          });
        } finally {
          database.close();
        }
      },
      { key, restored },
    );
  const original = await update(null);
  return () => update(original);
}

async function catalogueScenario(capability, revokeDuringRead = false, companion = "none") {
  const approvedId = "22222222-2222-4222-8222-222222222222";
  const retainedId = "33333333-3333-4333-8333-333333333333";
  const modelId = "44444444-4444-4444-8444-444444444444";
  const manifest = JSON.parse(
    readFileSync(new URL("../../../assets/manifest.json", import.meta.url), "utf8"),
  );
  const hash = manifest.assets.find((asset) => asset.assetId === "test-room-module-v1").sha256;
  const approved = {
    id: approvedId,
    name: "Approved Starter room",
    kind: "environment",
    url: `/api/v1/assets/${approvedId}/bytes`,
    sha256: hash,
    thumbnail: null,
    category: null,
  };
  const retained = {
    id: retainedId,
    name: "Retained object",
    kind: "model",
    url: `/api/v1/projects/${fixture.projectId}/assets/${retainedId}/bytes`,
    sha256: "b".repeat(64),
    thumbnail: null,
    category: null,
  };
  const approvedModel = {
    ...retained,
    id: modelId,
    name: "Approved Starter model",
    url: `/api/v1/assets/${modelId}/bytes`,
    sha256: hash,
  };
  let serverDocument = structuredClone(fixture);
  serverDocument.scenes[0].environmentAssetId = approvedId;
  serverDocument.scenes[0].objects = [
    { ...serverDocument.scenes[0].objects[0], assetId: retainedId },
  ];
  let currentCapability = capability,
    serverRevision = 1;
  const isolated = await browser.newContext();
  try {
    await isolated.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const json = (status, body) => route.fulfill({ status, json: body });
      if (path === "/api/v1/auth/session")
        return json(200, {
          userId: alice,
          displayName: "Student",
          role: "Creator",
          orgId: bob,
          mustChangePassword: false,
          ...(currentCapability === undefined
            ? {}
            : { developmentAssetsAllowed: currentCapability }),
        });
      if (path === "/api/v1/auth/csrf") return json(200, { requestToken: "test-token" });
      if (path === "/api/v1/assets") {
        if (revokeDuringRead) currentCapability = false;
        return json(200, [approved, ...(companion === "approved" ? [approvedModel] : [])]);
      }
      if (path === `/api/v1/projects/${fixture.projectId}/assets`)
        return json(200, [
          retained,
          ...(companion === "retained"
            ? [
                {
                  ...approvedModel,
                  url: `/api/v1/projects/${fixture.projectId}/assets/${modelId}/bytes`,
                },
              ]
            : []),
        ]);
      if (path === `/api/v1/projects/${fixture.projectId}`) {
        if (request.method() === "GET")
          return json(200, {
            projectId: fixture.projectId,
            revision: serverRevision,
            document: serverDocument,
            permissions: { canEdit: true },
          });
        const body = request.postDataJSON();
        serverDocument = body.document;
        return json(200, {
          projectId: fixture.projectId,
          clientMutationId: body.clientMutationId,
          revision: ++serverRevision,
        });
      }
      return json(404, {});
    });
    const scenario = await isolated.newPage();
    scenario.setDefaultTimeout(15000);
    const scenarioErrors = [];
    scenario.on("pageerror", (error) => scenarioErrors.push(error.message));
    await scenario.route("**/viewport/Viewport.tsx*", async (route) => {
      const original = await (await route.fetch()).text();
      const react = original.match(/import __vite__cjsImport\d+_react from "([^"]+)"/)[1];
      await route.fulfill({
        contentType: "text/javascript",
        body: `import React from ${JSON.stringify(react)};
          export function Viewport(props) {
            React.useEffect(() => {
              props.onCamera({
                prepareAsset: async (id) => { (window.preparedAssets ??= []).push(id); return true; },
                capture: () => ({position: [0, 1, 0], rotation: [0, 0, 0, 1], fovDegrees: 40}),
                show() {}, locate() {}, toggleDisplayMedia() {}, hotspotAnchor() {}, bounds() { return null; },
              });
              props.onStatus("ready");
              return () => props.onCamera(null);
            }, []);
            return React.createElement("div", null, React.createElement("button", {
              className: "viewport-stage",
              "data-placing-asset": props.placingAssetId ?? "",
              onClick: () => props.onPlace(props.placingAssetId, [7.46, 0, -5.35]),
            }, "Place"), props.children);
          }`,
      });
    });
    await scenario.goto(url);
    if (revokeDuringRead) {
      await scenario
        .getByRole("alert")
        .getByText(/account changed/i)
        .waitFor();
      assert.equal(await scenario.locator(".editor-shell").count(), 0);
      return;
    }
    await scenario
      .getByRole("button", { name: "Rooms", exact: true })
      .waitFor()
      .catch(async (error) => {
        console.error(scenarioErrors, await scenario.locator("body").innerText());
        throw error;
      });
    await scenario.getByRole("button", { name: "Asset library", exact: true }).click();
    assert.equal(
      await scenario
        .locator(".asset-picker")
        .getByRole("button", { name: "Retained object", exact: true })
        .count(),
      0,
      "Retained references can open the project without becoming new choices",
    );
    assert.equal(
      await scenario
        .locator(".asset-picker")
        .getByRole("button", { name: "Approved Starter model", exact: true })
        .count(),
      0,
      "Room companions are offered through Rooms, not as ordinary objects",
    );
    await scenario.getByRole("button", { name: "Close asset library" }).click();
    await scenario.getByRole("button", { name: "Rooms", exact: true }).click();
    const rooms = scenario.getByRole("group", { name: "Rooms options", exact: true });
    assert.equal(
      await rooms.getByRole("button", { name: "Starter room", exact: true }).count(),
      capability === true ? 1 : 0,
      "Bundled Starter room requires explicit development capability",
    );
    assert.equal(
      await rooms.getByRole("button", { name: "All 4 Doors", exact: true }).count(),
      capability === true ? 1 : 0,
      "Bundled room layouts require explicit development capability",
    );
    assert.equal(
      await rooms.locator(".room-picker-hint").innerText(),
      "Choose a room to add it to your scene. Adding another room requires an approved room model.",
    );
    await rooms.getByRole("button", { name: "Approved Starter room", exact: true }).click();
    if (capability === true || companion === "approved") {
      await scenario.waitForFunction(
        (id) =>
          document.querySelector(".viewport-stage")?.getAttribute("data-placing-asset") === id,
        approvedId,
      );
      assert.equal(
        await scenario.locator(".viewport-stage").getAttribute("data-placing-asset"),
        approvedId,
      );
      assert.deepEqual(await scenario.evaluate(() => window.preparedAssets), [
        capability === true ? "test-room-module-v1" : modelId,
      ]);
      await scenario.locator(".viewport-stage").click();
    } else {
      await scenario
        .getByRole("alert")
        .filter({ hasText: /approved.*room.*model/i })
        .waitFor();
      assert.deepEqual(await scenario.evaluate(() => window.preparedAssets ?? []), []);
    }
    const name = `Catalogue capability ${String(capability)}`;
    await scenario.getByRole("button", { name: "Scenes", exact: true }).click();
    await (await sceneNameInput(scenario)).fill(name);
    const savedCapability = scenario.waitForResponse((response) => {
      const request = response.request();
      return (
        response.ok() &&
        request.method() === "PUT" &&
        new URL(request.url()).pathname === "/api/v1/projects/" + fixture.projectId &&
        request.postDataJSON().document.scenes[0].name === name
      );
    });
    await (await sceneNameInput(scenario)).press("Enter");
    const written = (await savedCapability).request().postDataJSON().document;
    assert.equal(written.scenes[0].environmentAssetId, approvedId);
    assert.deepEqual(
      written.scenes[0].objects.map((object) => object.assetId),
      capability === true
        ? [retainedId, "test-room-module-v1"]
        : companion === "approved"
          ? [retainedId, modelId]
          : [retainedId],
      "Production uses the active approved model UUID and never inserts a bundled module",
    );
  } finally {
    await isolated.close();
  }
}
async function committedImportRecoveryScenario() {
  const isolated = await browser.newContext();
  const importAuth = { account: alice };
  const receipts = creationRecoveryFixture();
  const incoming = { ...structuredClone(fixture), title: "Committed import with lost response" };
  const importedId = "65555555-5555-4555-8555-555555555555";
  const imports = [],
    acknowledgements = [];
  const ackStarted = Promise.withResolvers();
  const ackGate = Promise.withResolvers();
  await isolated.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path.startsWith("/api/v1/creation-operations/")) {
      if (request.method() === "POST") {
        acknowledgements.push(path);
        ackStarted.resolve();
        await ackGate.promise;
      }
      if (await receipts.handle(route, importAuth.account)) return;
    }
    if (path === "/api/v1/projects" && request.method() === "POST") {
      imports.push(request.postDataJSON());
      receipts.commit(request, {
        projectId: importedId,
        revision: 0,
        archived: false,
        updatedAt: "2026-11-28T00:00:00Z",
      });
      return route.abort("failed");
    }
    if (path === `/api/v1/projects/${importedId}`)
      return route.fulfill({
        json: {
          projectId: importedId,
          revision: 0,
          document: { ...incoming, projectId: importedId },
          permissions: { canEdit: true },
        },
      });
    return serveApi(route, importAuth);
  });
  try {
    const editor = await isolated.newPage();
    await editor.clock.install();
    await editor.goto(url);
    await editor.locator('.save-state[data-state="saved"]').waitFor();
    const original = JSON.stringify(document);
    await editor.locator("#project-import").setInputFiles({
      name: "project.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(incoming)),
    });
    const dialog = editor.getByRole("dialog", { name: "Recover earlier import", exact: true });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
    await editor.reload();
    const backup = editor.getByRole("dialog", { name: "Recover your changes?", exact: true });
    await Promise.race([
      backup.waitFor(),
      editor.locator('.save-state[data-state="saved"]').waitFor(),
    ]);
    if (await backup.isVisible())
      await backup.getByRole("button", { name: "Use saved version", exact: true }).click();
    await editor.locator('.save-state[data-state="saved"]').waitFor();
    await editor.getByLabel("Project options", { exact: true }).click();
    await editor.getByRole("button", { name: "Recover Earlier Import", exact: true }).click();
    await dialog.waitFor();
    assert.equal(imports.length, 1);
    const operationKey = "spatia.create:" + alice + ":import";
    const pending = await editor.evaluate((key) => localStorage.getItem(key), operationKey);
    if (process.env.SPATIA_IMPORT_RECOVERY_SCREENSHOT)
      await editor.screenshot({ path: process.env.SPATIA_IMPORT_RECOVERY_SCREENSHOT });
    await dialog
      .getByText("An earlier import completed. Review it before opening it.", { exact: true })
      .waitFor();
    const review = dialog.getByRole("button", { name: "Review import", exact: true });
    // Pause background session polling only after the recovery dialog has loaded.
    const pausedAt = new Date();
    await editor.clock.setFixedTime(pausedAt);
    await editor.clock.pauseAt(pausedAt);
    const isSession = (message) => new URL(message.url()).pathname === "/api/v1/auth/session";
    const isolatedSession = await editor.evaluate(async () => {
      const response = await fetch("/api/v1/auth/session", { cache: "no-store" });
      return response.json();
    });
    assert.equal(isolatedSession.userId, alice);

    importAuth.account = bob;
    await review.click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: /account changed/i })
      .waitFor();
    assert.equal(acknowledgements.length, 0);
    assert.equal(await editor.evaluate((key) => localStorage.getItem(key), operationKey), pending);
    // The original editor revalidates while the isolated editor is signed in as Bob.
    const [sessionRequest] = await Promise.all([
      page.waitForRequest(isSession),
      page.evaluate(() => window.dispatchEvent(new Event("online"))),
    ]);
    const sessionResponse = await sessionRequest.response();
    assert.equal(
      (await sessionResponse.json()).userId,
      alice,
      "The original tab stays signed in as Alice",
    );
    importAuth.account = alice;
    await editor.clock.setSystemTime(new Date());
    await editor.clock.resume();
    await review.click();
    await dialog.getByText(/Committed import with lost response/).waitFor();
    if (process.env.SPATIA_IMPORT_RECOVERY_SCREENSHOT)
      await editor.screenshot({
        path: process.env.SPATIA_IMPORT_RECOVERY_SCREENSHOT.replace(".png", "-reviewed.png"),
      });
    await dialog.getByRole("button", { name: "Open imported project", exact: true }).click();
    await ackStarted.promise;
    assert.equal(
      await dialog.getByRole("button", { name: "Close dialog", exact: true }).isDisabled(),
      true,
    );
    await editor.keyboard.press("Escape");
    assert.equal(await dialog.isVisible(), true);
    ackGate.resolve();
    await editor.waitForURL("**/?projectId=" + importedId);
    assert.deepEqual(acknowledgements, [
      `/api/v1/creation-operations/import/${imports[0].operationId}/acknowledge`,
    ]);
    assert.equal(
      imports.length,
      1,
      "Receipt recovery must not send another create request or need the file again",
    );
    assert.equal(await editor.evaluate((key) => localStorage.getItem(key), operationKey), null);
    assert.equal(
      JSON.stringify(document),
      original,
      "Recovery must preserve the current server project",
    );
  } finally {
    ackGate.resolve();
    await isolated.close();
  }
}

async function importScenario() {
  const isolated = await browser.newContext();
  const incoming = { ...structuredClone(fixture), title: "Imported copy" };
  const importedId = "55555555-5555-4555-8555-555555555555";
  let lostReceipt = true;
  const imports = [];
  await isolated.route("**/api/v1/**", async (route) => {
    if (
      new URL(route.request().url()).pathname === "/api/v1/projects" &&
      route.request().method() === "POST"
    ) {
      assert.equal(route.request().headers()["x-spatia-account"], alice);
      imports.push(route.request().postDataJSON());
      assert.match(imports.at(-1).operationId, /^[0-9a-f-]{36}$/);
      assert.deepEqual(imports.at(-1).creationGuard, {
        purpose: "import",
        previousOperationId: null,
      });
      return route.fulfill(
        lostReceipt
          ? { status: 503, json: {} }
          : {
              status: 200,
              json: recovery.commit(route.request(), {
                projectId: importedId,
                revision: 0,
                archived: false,
                updatedAt: new Date().toISOString(),
              }),
            },
      );
    }
    return api(route);
  });
  try {
    const editor = await isolated.newPage();
    await editor.goto(url);
    await editor.locator('.save-state[data-state="saved"]').waitFor();
    await editor.getByLabel("Project options", { exact: true }).click();
    assert.equal(await editor.getByRole("button", { name: "Retry Save", exact: true }).count(), 0);
    await editor.getByRole("button", { name: "Import", exact: true }).waitFor();
    await editor.getByRole("button", { name: "Export", exact: true }).waitFor();
    const upload = async (text) =>
      editor.locator("#project-import").setInputFiles({
        name: "project.json",
        mimeType: "application/json",
        buffer: Buffer.from(text),
      });
    await upload("{}");
    await editor.locator(".server-session-error, .creator-import-error").waitFor();
    assert.equal(imports.length, 0, "Malformed imports never reach project creation");
    const original = JSON.stringify(document);
    await upload(JSON.stringify(incoming));
    await editor.getByRole("alert").filter({ hasText: "Import could not be confirmed" }).waitFor();
    assert.equal(imports.length, 1);
    const operationKey = "spatia.create:" + alice + ":import";
    const pending = await editor.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)),
      operationKey,
    );
    assert.equal(pending.body.operationId, imports[0].operationId);
    assert.match(pending.payloadDigest, /^[a-f0-9]{64}$/);
    assert.equal(pending.body.document, undefined);
    await upload(JSON.stringify(incoming));
    await editor.getByRole("alert").filter({ hasText: "Import could not be confirmed" }).waitFor();
    assert.equal(imports.length, 2);
    assert.deepEqual(
      imports[1],
      imports[0],
      "An uncertain import replays the original operation and input",
    );
    await upload(JSON.stringify({ ...incoming, title: "Different import" }));
    await editor.getByRole("alert").filter({ hasText: "Retry the earlier creation" }).waitFor();
    assert.equal(imports.length, 2, "Changed input cannot reuse the pending import operation");
    await editor.reload();
    await editor
      .getByRole("dialog", { name: "Recover your changes?" })
      .getByRole("button", { name: "Use saved version", exact: true })
      .click();
    await editor.locator('.save-state[data-state="saved"]').waitFor();
    lostReceipt = false;
    await upload(JSON.stringify(incoming));
    await editor.waitForURL("**/?projectId=" + importedId);
    assert.equal(imports.length, 3);
    assert.deepEqual(
      imports[2],
      imports[0],
      "Reload recovery keeps the import's original operation ID",
    );
    assert.equal(imports[2].title, incoming.title);
    assert.equal(imports[2].document.projectId, incoming.projectId);
    assert.equal(imports[2].orgId, bob);
    assert.equal(
      JSON.stringify(document),
      original,
      "Import creates a new project and preserves the current server draft",
    );
  } finally {
    await isolated.close();
  }
}

try {
  // Real IndexedDB must not reuse a cleared revision while another tab holds it.
  const recoveryContext = await browser.newContext();
  try {
    const recoveryPage = await recoveryContext.newPage();
    await recoveryPage.goto(base);
    const result = await recoveryPage.evaluate(
      async ({ project, accountId }) => {
        const { applySaveRecoverySession, clearConfirmedServerRecovery, getRecoverySession } =
          await import("/persistence/recovery-session.ts");
        const { IndexedDBDraftDatabase } = await import("/persistence/draft-db.ts");
        const database = new IndexedDBDraftDatabase();
        const assets = new Map([
          ["test-room-v1", "environment"],
          ["test-crate-v1", "model"],
        ]);
        const scope = { accountId, projectId: project.projectId };
        const backup = { document: project };
        const first = await applySaveRecoverySession(backup, 0, assets, database, scope);
        const connection = await database.getIndexedDB();
        const encoded = await new Promise((resolve, reject) => {
          const tx = connection.transaction("session", "readonly");
          const read = tx.objectStore("session").get(["account", accountId, project.projectId]);
          tx.oncomplete = () => {
            connection.close();
            resolve(read.result.document);
          };
          tx.onabort = () => {
            connection.close();
            reject(tx.error);
          };
        });
        const confirmed = {
          ...backup,
          serverSave: { revision: 7, confirmedJson: encoded, pending: null },
        };
        const second = await applySaveRecoverySession(confirmed, 1, assets, database, scope);
        const cleared = await clearConfirmedServerRecovery(scope);
        const reopened = await getRecoverySession(assets, database, scope);
        if (!reopened.ok || !reopened.value) throw new Error("Cleared revision was not retained");
        const newer = { ...confirmed, document: { ...project, title: "New tab's offline work" } };
        const next = await applySaveRecoverySession(
          newer,
          reopened.value.revision,
          assets,
          database,
          scope,
        );
        const stale = await applySaveRecoverySession(
          { ...confirmed, document: { ...project, title: "Stale tab" } },
          2,
          assets,
          database,
          scope,
        );
        const retained = await getRecoverySession(assets, database, scope);
        return { first, second, cleared, reopened, next, stale, retained };
      },
      {
        project: fixture,
        accountId: alice,
      },
    );
    assert.deepEqual(result.first, { ok: true, value: 1 });
    assert.deepEqual(result.second, { ok: true, value: 2 });
    assert.deepEqual(result.cleared, { ok: true, value: true });
    assert.equal(result.reopened.value.revision, 2);
    assert.equal(result.reopened.value.document, null);
    assert.deepEqual(result.next, { ok: true, value: 3 });
    assert.equal(result.stale.ok, false);
    assert.equal(result.retained.value.document.title, "New tab's offline work");
  } finally {
    await recoveryContext.close();
  }
  // A second editor must not commit while the first file writer is open.
  const fileContext = await browser.newContext();
  try {
    const filePage = await fileContext.newPage();
    await filePage.goto(base);
    const overlap = await filePage.evaluate(async () => {
      const { writeProjectFile } = await import("/persistence/project-files.ts");
      const handle = await (
        await navigator.storage.getDirectory()
      ).getFileHandle("overlap.json", { create: true });
      const initial = await handle.createWritable();
      await initial.write("original");
      await initial.close();
      let release;
      let created;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      const opened = new Promise((resolve) => {
        created = resolve;
      });
      let writerMode;
      const delayed = {
        kind: handle.kind,
        name: handle.name,
        getFile: () => handle.getFile(),
        createWritable: async (...args) => {
          const stream = await handle.createWritable(...args);
          writerMode = stream.mode ?? null;
          created();
          return {
            write: (text) => stream.write(text),
            close: async () => {
              await held;
              await stream.close();
            },
            abort: () => stream.abort(),
          };
        },
      };
      const first = writeProjectFile(delayed, "first", "original");
      await opened;
      let secondSucceeded = true;
      try {
        await writeProjectFile(handle, "second", "original");
      } catch {
        secondSucceeded = false;
      } finally {
        release();
      }
      await first;
      const afterFirst = await (await handle.getFile()).text();
      let staleSucceeded = true;
      try {
        await writeProjectFile(handle, "stale", "original");
      } catch {
        staleSucceeded = false;
      }
      await writeProjectFile(handle, "follow-up", "first");
      return {
        secondSucceeded,
        staleSucceeded,
        afterFirst,
        finalText: await (await handle.getFile()).text(),
        writerMode,
      };
    });
    assert.equal(
      overlap.secondSucceeded,
      false,
      `The overlapping writer must be rejected: ${JSON.stringify(overlap)}`,
    );
    assert.equal(overlap.afterFirst, "first");
    assert.equal(overlap.staleSucceeded, false);
    assert.equal(overlap.finalText, "follow-up");
  } finally {
    await fileContext.close();
  }
  await catalogueScenario(false, false, "approved");
  for (const capability of [false, undefined, true]) await catalogueScenario(capability);
  await catalogueScenario(false, false, "retained");
  await catalogueScenario(true, true);
  await page.goto(url);
  await page.getByRole("button", { name: "Retry opening" }).waitFor();
  assert.equal(await page.locator(".editor-shell").count(), 0);
  catalogueUnavailable = false;
  await page.getByRole("button", { name: "Retry opening" }).click();
  await saved();
  await importScenario();
  await committedImportRecoveryScenario();
  await page.getByRole("button", { name: "Leave editor" }).focus();
  await page.keyboard.press("Enter");
  // An unchanged server draft leaves directly without a redundant confirmation
  await page.waitForURL(`${base}/home`, { timeout: 5000 });
  await page.goto(url);
  await saved();
  await ready();
  await page.screenshot({ path: ".artifacts/scrum67-editor.png" });
  await edit("Autosaved in the real editor");
  await page.keyboard.press("Control+s");
  await saved();
  const manualSaveCues = await page.evaluate(() => window.editorCues);
  assert.equal(document.scenes[0].name, "Autosaved in the real editor");
  assert.equal(writes.length, 1);
  // A definite validation rejection survives reload without replaying stale bytes.
  mode = "invalid";
  const beforeInvalid = writes.length;
  await edit("Rejected draft retained for correction");
  await page
    .getByRole("alert")
    .filter({
      hasText:
        "Save needs changes. Check your document and assets, then try again. Your edits are still here.",
    })
    .waitFor();
  const rejected = writes.at(-1);
  assert.equal(rejected.document.scenes[0].name, "Rejected draft retained for correction");
  assert.notEqual(document.scenes[0].name, rejected.document.scenes[0].name);
  await page.reload();
  await page.getByRole("dialog", { name: "Recover your changes?" }).waitFor();
  await page.getByRole("button", { name: "Recover changes", exact: true }).click();
  await ready();
  assert.equal(
    await (await sceneNameInput(page)).inputValue(),
    "Rejected draft retained for correction",
  );
  mode = "saved";
  await edit("Corrected draft retained after rejection");
  await saved();
  assert.equal(writes.length, beforeInvalid + 2);
  const corrected = writes.at(-1);
  assert.notEqual(corrected.clientMutationId, rejected.clientMutationId);
  assert.equal(corrected.expectedRevision, rejected.expectedRevision);
  assert.equal(corrected.document.scenes[0].name, "Corrected draft retained after rejection");
  assert.equal(document.scenes[0].name, "Corrected draft retained after rejection");
  // Leaving keeps changed work behind the same preservation choices
  mode = "failed";
  await edit("Draft before publishing");
  await page.locator('.save-state[data-state="failed"]').waitFor();
  await page.getByRole("alert").filter({ hasText: "Save failed" }).waitFor();
  await page.getByRole("button", { name: "Leave editor", exact: true }).click();
  await page.getByRole("button", { name: /^(Cancel|Keep editing)$/ }).waitFor();
  assert.deepEqual(
    { manualSaveCues, dirtyDepartureCues: await page.evaluate(() => window.editorCues) },
    { manualSaveCues: ["save"], dirtyDepartureCues: ["warning"] },
    "Confirm a user-requested save and warn when departure opens over a dirty project",
  );
  await page.getByRole("button", { name: /^(Cancel|Keep editing)$/ }).click();
  assert.equal(await (await sceneNameInput(page)).inputValue(), "Draft before publishing");
  assert.notEqual(document.scenes[0].name, "Draft before publishing");
  mode = "saved";
  await page.getByRole("button", { name: "Leave editor", exact: true }).click();
  await page.getByRole("button", { name: "Exit", exact: true }).click();
  await page.waitForURL(`${base}/home`);
  assert.equal(document.scenes[0].name, "Draft before publishing");
  await page.goto(url);
  await saved();
  await ready();
  // A fresh browser opens the confirmed server content without local recovery.
  const freshContext = await browser.newContext();
  await freshContext.route("**/api/v1/**", api);
  const fresh = await freshContext.newPage();
  await fresh.goto(url);
  await fresh.getByRole("button", { name: "Scenes", exact: true }).click();
  assert.equal(await (await sceneNameInput(fresh)).inputValue(), document.scenes[0].name);
  await freshContext.close();
  mode = "failed";
  await edit("Offline edit");
  await page.locator('.save-state[data-state="failed"]').waitFor();
  await page.getByRole("button", { name: "Leave editor", exact: true }).click();
  await page.getByRole("button", { name: "Exit", exact: true }).click();
  await page.getByRole("dialog").getByRole("alert").waitFor();
  assert.equal(mainAuth.account, alice);
  assert.equal(new URL(page.url()).searchParams.get("projectId"), fixture.projectId);
  await page.getByRole("button", { name: /^(Cancel|Keep editing)$/ }).click();
  const failedMutation = writes.at(-1).clientMutationId;
  mode = "saved";
  await projectOption("Retry Save");
  await saved();
  assert.equal(writes.at(-1).clientMutationId, failedMutation);
  assert.equal(document.scenes[0].name, "Offline edit");
  mode = "conflict";
  await edit("Conflicting local edit");
  await page.getByRole("alert").filter({ hasText: "Another revision" }).waitFor();
  await touchConflictScenario();
  const attempts = writes.length;
  // Native export cancellation must not permit logout.
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => {
      throw new DOMException("Cancelled", "AbortError");
    };
  });
  // A paused conflict goes straight to the backup and export choices instead of a failing save
  await page.getByRole("button", { name: "Leave editor", exact: true }).click();
  await page.getByRole("dialog", { name: "Leave without saving?" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Exit", exact: true }).count(), 0);
  assert.equal(writes.length, attempts);
  await page.getByRole("button", { name: "Export and exit", exact: true }).click();
  await page.getByRole("dialog").getByRole("alert").waitFor();
  assert.equal(mainAuth.account, alice);
  await page.getByRole("button", { name: /^(Cancel|Keep editing)$/ }).click();
  // A conflict offers the saved version from its alert rather than the project menu
  await page.getByRole("button", { name: "Load saved version", exact: true }).click();
  const keepRecovery = page.getByRole("button", { name: "Load with backup", exact: true });
  await keepRecovery.click();
  await page.getByRole("dialog", { name: "Recover your changes?" }).waitFor();
  assert.equal(writes.length, attempts);
  await page.getByRole("button", { name: "Recover changes", exact: true }).click();
  await ready();
  assert.equal(await (await sceneNameInput(page)).inputValue(), "Conflicting local edit");
  await page.getByRole("alert").filter({ hasText: "Another revision" }).waitFor();
  // Autosave is paused by the conflict, so loading offers the backup choices at once, never a save
  const beforeLoad = writes.length;
  await page.getByRole("button", { name: "Load saved version", exact: true }).click();
  const loadDialog = page.getByRole("dialog", { name: "Load the saved version?" });
  await loadDialog.waitFor();
  assert.equal(await loadDialog.getByRole("button", { name: "Exit", exact: true }).count(), 0);
  for (const name of ["Keep editing", "Export and load", "Load with backup"])
    await loadDialog.getByRole("button", { name, exact: true }).waitFor();
  await loadDialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await loadDialog.waitFor({ state: "hidden" });
  assert.equal(writes.length, beforeLoad);
  await page.getByRole("button", { name: "Load saved version", exact: true }).click();
  await keepRecovery.click();
  mode = "saved";
  await page.getByRole("button", { name: "Use saved version", exact: true }).click();
  await saved();
  await ready();
  assert.equal(await (await sceneNameInput(page)).inputValue(), "Offline edit");
  // An acknowledgement for an older edit must not mark newer work saved.
  mode = "delayed";
  const firstSave = page.waitForRequest(
    (request) =>
      request.method() === "PUT" &&
      new URL(request.url()).pathname === `/api/v1/projects/${fixture.projectId}`,
  );
  void firstSave.catch(() => {});
  await edit("First edit while saving");
  await page.locator('.save-state[data-state="saving"]').waitFor();
  assert.equal((await firstSave).postDataJSON().document.scenes[0].name, "First edit while saving");
  await edit("Newer edit while saving");
  assert.notEqual(await status.getAttribute("data-state"), "saved");
  mode = "saved";
  delayedSave.resolve();
  await saved();
  assert.equal(document.scenes[0].name, "Newer edit while saving");

  // Expiry redirects only after preserving unsynced edits for the original account.
  mode = "failed";
  await edit("Draft retained after sign-out");
  await page.locator('.save-state[data-state="failed"]').waitFor();
  mainAuth.account = null;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForURL(
    `${base}/login?returnTo=${encodeURIComponent(`/?projectId=${fixture.projectId}`)}`,
  );
  await page.getByRole("heading", { name: "Welcome back.", exact: true }).waitFor();
  mainAuth.account = alice;
  mode = "saved";
  await page.goto(url);
  await page.getByRole("button", { name: "Recover changes", exact: true }).click();
  await ready();
  assert.equal(await (await sceneNameInput(page)).inputValue(), "Draft retained after sign-out");
  await saved();
  assert.equal(document.scenes[0].name, "Draft retained after sign-out");

  // A failed local checkpoint blocks both saving and recovery-based departure.
  const restoreForRetry = await invalidateRecoveryRevision();
  const beforeStorageFailure = writes.length;
  await edit("Storage failure edit");
  await page.locator('.save-state[data-state="failed"]').waitFor();
  assert.equal(writes.length, beforeStorageFailure);
  await page.getByRole("button", { name: "Leave editor", exact: true }).click();
  await page.getByRole("button", { name: "Exit", exact: true }).click();
  await page.getByRole("button", { name: "Leave with backup", exact: true }).click();
  await page.getByRole("dialog").getByRole("alert").waitFor();
  assert.equal(mainAuth.account, alice);
  await page.getByRole("button", { name: /^(Cancel|Keep editing)$/ }).click();
  await restoreForRetry();
  await projectOption("Retry Save");
  await saved();
  assert.equal(document.scenes[0].name, "Storage failure edit");

  // Expiry plus a failed final backup must retain the only live draft behind its owner.
  const restoreAfterExpiry = await invalidateRecoveryRevision();
  await edit("Only live draft after expiry");
  await page.locator('.save-state[data-state="failed"]').waitFor();
  mainAuth.account = null;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("alert").filter({ hasText: "recovery storage failed" }).waitFor();
  assert.equal(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }),
    true,
  );

  assert.equal(await page.locator(".editor-shell").count(), 0);
  await page.getByRole("button", { name: "Retry opening" }).click();
  await page.getByRole("alert").filter({ hasText: "Sign in before opening" }).waitFor();
  assert.equal(page.url(), url, "A failed recovery write must keep the only draft in this tab");
  assert.equal(await page.locator(".editor-shell").count(), 0);
  mainAuth.account = alice;
  await restoreAfterExpiry();
  await page.getByRole("button", { name: "Retry opening" }).click();
  await ready();
  assert.equal(await (await sceneNameInput(page)).inputValue(), "Only live draft after expiry");
  await saved();
  assert.equal(document.scenes[0].name, "Only live draft after expiry");

  // Download fallback produces the current portable file, without treating it as a receipt.
  await page.evaluate(() => {
    window.showSaveFilePicker = undefined;
  });
  const [download] = await Promise.all([page.waitForEvent("download"), projectOption("Export")]);
  assert.equal(
    JSON.parse(readFileSync(await download.path(), "utf8")).scenes[0].name,
    "Only live draft after expiry",
  );
  // Changing cookies must hide the old editor and keep recovery in its original account.
  mode = "failed";
  await edit("Alice private edit");
  await page.locator('.save-state[data-state="failed"]').waitFor();
  mainAuth.account = bob;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("alert").filter({ hasText: "account changed or expired" }).waitFor();
  assert.equal(await page.locator(".editor-shell").count(), 0);
  await page.reload();
  await saved();
  await ready();
  assert.equal(await (await sceneNameInput(page)).inputValue(), "Only live draft after expiry");
  assert.equal(await page.getByRole("dialog").count(), 0);
  const departureName = await (await sceneNameInput(page)).elementHandle();
  // Hold the final backup completion after preservation, while App is still mounted.
  mode = "saved";
  await edit("Preserved departure edit");
  await saved();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let writes = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "session" && ++writes === 2) {
        const transaction = this.transaction;
        const complete = transaction.oncomplete;
        transaction.oncomplete = (event) => {
          window.releaseDeparture = () => complete.call(transaction, event);
        };
      }
      return put.apply(this, args);
    };
  });
  // Confirmed autosave permits departure while final backup still holds the editor locked
  await page.getByRole("button", { name: "Leave editor", exact: true }).click();
  await page.waitForFunction(() => typeof window.releaseDeparture === "function");
  await page.keyboard.press("Control+z");
  assert.equal(await departureName.evaluate((input) => input.value), "Preserved departure edit");
  await page.evaluate(() => window.releaseDeparture());
  await page.waitForURL("**/home");
  assert.equal(mainAuth.account, bob);
  assert.deepEqual(errors, []);
  console.log(
    "Actual editor autosave, fresh open, retry identity, conflict/recovery choices, cancelled export/departure, delayed acknowledgements, expiry redirects with draft recovery, storage failure, successful departure and account isolation passed.",
  );
} finally {
  delayedSave.resolve();
  await browser.close();
}

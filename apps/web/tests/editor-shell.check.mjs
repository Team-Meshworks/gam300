import { sceneNameInput } from "./authoring-project-fixture.mjs";
import { launchBrowser } from "./browser-security.mjs";
import { placeAtRoomCenter } from "./placement-fixture.mjs";
import { blankProject, serveProject, openSavedProject } from "./authoring-project-fixture.mjs";
import { checkDisplayPlacementCancellation } from "./display-placement-cancellation.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import * as THREE from "three";

// No more move buttons, so nudge through the Position panel then go back to the tree
async function nudge(page, name, axis, metres) {
  await page.getByRole("button", { name: "Position", exact: true }).click();
  const field = page.getByRole("textbox", { name: `${name} transform ${axis} (m)`, exact: true });
  await field.fill(String(Number(await field.inputValue()) + metres));
  await field.press("Enter");
  await page.getByRole("button", { name: "Scene tree", exact: true }).click();
}

// Asset library is a pop up now. Only open it when closed, since the button toggles it
async function openLibrary(page) {
  if ((await page.locator(".asset-picker").count()) === 0) {
    await page.getByRole("button", { name: "Asset library", exact: true }).click();
  }
}

// Clicking a card only picks it, Add is what places it
async function addAsset(page, name, position) {
  if (name === "Starter room") {
    if (await page.locator(".asset-picker").count()) await page.keyboard.press("Escape");
    const overview = page.getByRole("button", { name: "Third person", exact: true });
    if ((await overview.getAttribute("aria-pressed")) !== "true") await overview.click();
    await page.getByRole("button", { name: "Rooms", exact: true }).click();
    await page
      .getByRole("group", { name: "Rooms options", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
  } else {
    await openLibrary(page);
    await page.locator(".asset-picker").getByRole("button", { name, exact: true }).click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
  }
  // Wait for React to arm placement before clicking
  const stage = page.locator(".viewport-stage[data-placing-asset]");
  if (position) {
    await stage.waitFor();
    await page.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
    await stage.click({ position });
  } else {
    await placeAtRoomCenter(page);
  }
  await stage.waitFor({ state: "hidden" });
}

async function doubleTap(page, button) {
  // The new row can occupy the previous Add button's position. Let that gesture end
  // so Chrome does not count the first tap on the row as the third tap on the controls.
  await page.waitForTimeout(600);
  await button.tap({ trial: true });
  const box = await button.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
}

async function checkMobileEditorControls(browser, origin, viewports) {
  for (const viewport of viewports) {
    const page = await browser.newPage({
      viewport,
      hasTouch: true,
      isMobile: true,
      userAgent:
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36",
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", (dialog) => dialog.accept());
    try {
      const fixture = JSON.parse(
        readFileSync(
          new URL("../shared/project/fixtures/m2-project.json", import.meta.url),
          "utf8",
        ),
      );
      const project = await serveProject(page, origin, {
        ...blankProject,
        scenes: [
          {
            ...blankProject.scenes[0],
            viewpoints: fixture.scenes[0].viewpoints,
            objects: [{ ...fixture.scenes[0].objects[0], parentId: null, components: [] }],
          },
        ],
      });
      await page.addInitScript(() => {
        window.__THREE_DEVTOOLS__ = new EventTarget();
        window.__THREE_DEVTOOLS__.addEventListener("observe", (event) => {
          const renderer = event.detail;
          if (!renderer.isWebGLRenderer) return;
          const render = renderer.render;
          renderer.render = function (scene, camera) {
            if (this.domElement.getAttribute("aria-label") === "3D scene")
              window.mobileCamera = camera;
            return render.call(this, scene, camera);
          };
        });
      });
      await page.goto(project.url);
      await page.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
      assert.match(await page.locator(".walk-hint").innerText(), /Move and Look/);
      assert.doesNotMatch(await page.locator(".walk-hint").innerText(), /WASD|Space to jump/);
      const balance = await page.evaluate(() => {
        const left = document.querySelector(".mobile-joystick--left").getBoundingClientRect();
        const right = document.querySelector(".mobile-joystick--right").getBoundingClientRect();
        const dock = document.querySelector(".bottom-dock").getBoundingClientRect();
        return {
          left: left.left,
          right: innerWidth - right.right,
          size: left.width,
          otherSize: right.width,
          dockCenter: dock.x + dock.width / 2,
          center: innerWidth / 2,
        };
      });
      assert.ok(Math.abs(balance.left - balance.right) < 1, "Joystick side insets must match");
      assert.equal(balance.size, balance.otherSize, "Joystick sizes must match");
      assert.ok(
        Math.abs(balance.dockCenter - balance.center) < 1,
        "Bottom toolbar must stay centered",
      );
      // Real taps must reach every rail action without scrolling it out of the viewport.
      for (const name of ["Scene tree", "Position", "Scenes", "Saved views", "Interaction"]) {
        const button = page.getByRole("button", { name, exact: true });
        if ((await button.getAttribute("aria-pressed")) === "true") await button.tap();
        const box = await button.boundingBox();
        assert.ok(
          box && box.y >= 0 && box.y + box.height <= viewport.height,
          `${name} is offscreen`,
        );
        await button.tap();
        assert.equal(
          await button.getAttribute("aria-pressed"),
          "true",
          `${name} tap is intercepted`,
        );
        const blocked = await page
          .locator(".mobile-joystick, .mobile-jump-button, .scene-toolbar button, .mode-bar button")
          .evaluateAll((elements) =>
            elements
              .filter((el) => {
                const r = el.getBoundingClientRect();
                const x = r.x + r.width / 2,
                  y = r.y + r.height / 2;
                const clip = el.closest(".scene-toolbar")?.getBoundingClientRect();
                if (clip && (x < clip.left || x > clip.right)) return false;
                const target = document.elementFromPoint(x, y);
                return !target || !el.contains(target);
              })
              .map((el) => el.getAttribute("aria-label")),
          );
        assert.deepEqual(blocked, [], `${name} panel intercepts controls`);
        if (name === "Saved views") {
          const entrance = page.getByRole("button", { name: "1. Entrance", exact: true });
          await entrance.tap();
          await page.getByRole("button", { name: "Go to view", exact: true }).waitFor();
        }
        await button.tap();
      }
      if (viewport.width > viewport.height) {
        for (const edge of ["Top", "Left", "Right", "Bottom"]) {
          await page.getByRole("button", { name: "Move toolbar", exact: true }).tap();
          await page
            .getByRole("group", { name: "Dock toolbar", exact: true })
            .getByRole("button", { name: edge, exact: true })
            .tap();
          assert.equal(
            await page.locator(".bottom-dock").getAttribute("data-edge"),
            edge.toLowerCase(),
          );
          for (const name of ["Move", "Look", "Jump. Press twice quickly to toggle flying."]) {
            await page.getByRole("button", { name, exact: true }).tap();
          }
        }
      }
      const settings = page.getByRole("button", { name: "Settings", exact: true });
      await settings.tap();
      const settingsDialog = page.getByRole("dialog", { name: "Settings", exact: true });
      await settingsDialog.getByRole("switch", { name: "Dark mode", exact: true }).tap();
      await settingsDialog.getByRole("slider", { name: "Sound Effects", exact: true }).tap();
      assert.ok(
        Number(
          await settingsDialog
            .getByRole("slider", { name: "Sound Effects", exact: true })
            .inputValue(),
        ) < 100,
      );
      await settingsDialog.getByRole("button", { name: "Cancel", exact: true }).tap();
      await settings.tap();
      await settingsDialog.getByRole("button", { name: "Save Changes", exact: true }).tap();
      await page.locator('summary[aria-label="Project options"]').tap();
      // Android Chrome uses the download fallback rather than the desktop-only file picker.
      await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
      });
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export", exact: true }).tap();
      const exported = await download;
      assert.ok(exported.suggestedFilename().endsWith(".json"));
      assert.equal(
        JSON.parse(readFileSync(await exported.path(), "utf8")).projectId,
        project.document().projectId,
      );
      await page.locator('summary[aria-label="Project options"]').tap();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Import", exact: true }).tap();
      await (await chooser).setFiles([]);
      await page.getByRole("button", { name: "Scenes", exact: true }).tap();
      await page.getByRole("button", { name: "+ Add Scene", exact: true }).tap();
      await project.waitForDocument((doc) => doc.scenes.length === 2);
      const sceneName = page.getByRole("textbox", { name: "Scene name", exact: true });
      await doubleTap(page, page.getByRole("button", { name: "2. Scene 2", exact: true }));
      await sceneName.fill("Mobile room");
      await sceneName.press("Enter");
      await page.getByRole("button", { name: "Delete scene Mobile room", exact: true }).tap();
      await page.getByRole("button", { name: "Confirm delete scene", exact: true }).tap();
      await project.waitForDocument((doc) => doc.scenes.length === 1);
      await page.getByRole("button", { name: "Undo", exact: true }).tap();
      await project.waitForDocument((doc) => doc.scenes.length === 2);
      await page.getByRole("button", { name: "Redo", exact: true }).tap();
      await project.waitForDocument((doc) => doc.scenes.length === 1);
      await page.getByRole("button", { name: "Scenes", exact: true }).tap();
      await page.getByRole("button", { name: "Saved views", exact: true }).tap();
      await page.getByRole("button", { name: "+ Add View", exact: true }).tap();
      const addedView = page.locator(".saved-view-name").last();
      const viewName = page.getByRole("textbox", { name: "View name", exact: true });
      await doubleTap(page, addedView);
      await viewName.fill("Mobile view");
      await viewName.press("Enter");
      await page
        .getByRole("button", { name: /Mobile view$/, exact: false })
        .first()
        .tap();
      await page.getByRole("button", { name: "Go to view", exact: true }).tap();
      const starting = page.getByRole("button", { name: "Set as starting view", exact: true });
      if (await starting.isEnabled()) await starting.tap();
      await page.getByRole("button", { name: "Delete view Mobile view", exact: true }).tap();
      await page.getByRole("button", { name: "Confirm delete view", exact: true }).tap();
      await page.getByRole("button", { name: "Saved views", exact: true }).tap();
      // The movement targets must not cover the authoring toolbar or side-rail buttons.
      const overlaps = await page.evaluate(() => {
        const sticks = [...document.querySelectorAll(".mobile-joystick, .mobile-jump-button")].map(
          (el) => el.getBoundingClientRect(),
        );
        return [
          ...document.querySelectorAll(".scene-toolbar button, .mode-bar button, .rail-button"),
        ]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return sticks.some(
              (s) =>
                Math.min(r.right, s.right) > Math.max(r.left, s.left) &&
                Math.min(r.bottom, s.bottom) > Math.max(r.top, s.top),
            );
          })
          .map((el) => el.getAttribute("aria-label"));
      });
      assert.deepEqual(overlaps, [], "Touch controls cover editor actions");
      await page.getByRole("button", { name: "Move", exact: true }).tap();
      const movement = await page.getByRole("button", { name: "Move", exact: true }).boundingBox();
      const start = await page.evaluate(() => window.mobileCamera.position.toArray());
      const touch = await page.context().newCDPSession(page);
      const x = movement.x + movement.width / 2;
      const y = movement.y + movement.height / 2;
      try {
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y, id: 1 }],
        });
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y - 30, id: 1 }],
        });
        await page.waitForFunction(
          (before) =>
            window.mobileCamera.position.toArray().some((n, i) => Math.abs(n - before[i]) > 0.1),
          start,
        );
      } finally {
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await touch.detach();
      }
      await page.getByRole("button", { name: "Look", exact: true }).tap();
      await page
        .getByRole("button", { name: "Jump. Press twice quickly to toggle flying.", exact: true })
        .tap();
      await page.getByRole("button", { name: "Asset library", exact: true }).tap();
      await page.locator(".asset-picker").waitFor();
      await page.getByRole("button", { name: "Close asset library", exact: true }).tap();
      for (const name of ["Display cases", "Audio"]) {
        const button = page.getByRole("button", { name, exact: true });
        await button.tap();
        await page.getByRole("group", { name: `${name} options`, exact: true }).waitFor();
        await button.tap();
      }
      await page.getByRole("button", { name: "Scene tree", exact: true }).tap();
      await page.locator(".scene-tree .object-row").filter({ hasText: "First crate" }).tap();
      await page.getByRole("button", { name: "Scene tree", exact: true }).tap();
      const countHotspots = (doc) =>
        (doc.scenes[0].hotspots?.length ?? 0) +
        doc.scenes[0].objects
          .flatMap((object) => object.components ?? [])
          .filter((component) => component.type === "hotspot").length;
      const hotspots = countHotspots(project.document());
      await page.getByRole("button", { name: "Add Hotspot", exact: true }).tap();
      await project.waitForDocument((doc) => countHotspots(doc) === hotspots + 1);
      await page.getByRole("button", { name: "Interaction", exact: true }).tap();
      await page.getByRole("button", { name: "+ Add Interaction", exact: true }).tap();
      await page.getByLabel("Interaction 1 when", { exact: true }).selectOption("scene-starts");
      await page.getByLabel("Interaction 1 do", { exact: true }).selectOption("print-hi");
      await page.getByRole("button", { name: "Delete Interaction 1", exact: true }).tap();
      await page.getByRole("button", { name: "Interaction", exact: true }).tap();
      await page.getByRole("button", { name: "Audio", exact: true }).tap();
      await page
        .getByRole("group", { name: "Audio options", exact: true })
        .getByRole("button", { name: "BGM", exact: true })
        .tap();
      const audio = page.getByRole("dialog", { name: "Audio", exact: true });
      await audio.getByRole("button", { name: "Ethereal Calm", exact: true }).tap();
      await audio.getByRole("button", { name: "Add", exact: true }).tap();
      await audio.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Third person", exact: true }).tap();
      for (const category of ["Rooms", "Furniture", "Asset library"]) {
        await page.getByRole("button", { name: category, exact: true }).tap();
        await page.locator(".asset-picker").waitFor();
        const search = page.locator(".asset-picker input[type=search]");
        await search.tap();
        await search.fill("no matching asset");
        await page.locator(".asset-picker .asset-picker-reset").tap();
        await page.locator(".asset-picker .asset-picker-close").tap();
      }
      await page.getByRole("button", { name: "Asset library", exact: true }).tap();
      await page
        .locator(".asset-picker")
        .getByRole("button", { name: "Sample crate", exact: true })
        .tap();
      await page.getByRole("button", { name: "Add", exact: true }).tap();
      let stage = page.locator(".viewport-stage[data-placing-asset]");
      await stage.waitFor();
      let bounds = await stage.boundingBox();
      await stage.tap({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
      await project.waitForDocument((doc) => doc.scenes[0].objects.length === 2);
      await page.getByRole("button", { name: "Display panels", exact: true }).tap();
      await page
        .getByRole("group", { name: "Display panels options", exact: true })
        .getByRole("button", { name: "Landscape media stand", exact: true })
        .tap();
      await stage.waitFor();
      bounds = await stage.boundingBox();
      await stage.tap({ position: { x: bounds.width / 2 + 40, y: bounds.height / 2 } });
      await project.waitForDocument((doc) => doc.scenes[0].objects.length === 3);
      const displayId = project
        .document()
        .scenes[0].objects.find((object) => object.assetId === "display-rectangle-stand-v1").id;
      await page.getByRole("button", { name: "Scene tree", exact: true }).tap();
      await page.locator(`.object-row[data-object-id="${displayId}"]`).tap();
      await page.getByRole("button", { name: "Scene tree", exact: true }).tap();
      await page.getByRole("button", { name: "Display colour", exact: true }).tap();
      await page
        .getByRole("dialog", { name: "Display colour", exact: true })
        .getByRole("button")
        .first()
        .tap();
      await page.getByRole("button", { name: "Display colour", exact: true }).tap();
      await page.getByRole("button", { name: "Display texture", exact: true }).tap();
      await page
        .getByRole("dialog", { name: "Display texture", exact: true })
        .getByRole("button")
        .first()
        .tap();
      await page.getByRole("button", { name: "Display texture", exact: true }).tap();
      await page.getByRole("button", { name: "Edit text", exact: true }).tap();
      const content = page.locator("dialog.content-dialog");
      const text = content.getByRole("textbox", { name: "Text", exact: true });
      await text.tap();
      await text.fill("Mobile display text");
      await content.getByRole("combobox", { name: "Font size", exact: true }).tap();
      await page
        .getByRole("listbox", { name: "Font size", exact: true })
        .getByRole("option", { name: "20", exact: true })
        .tap();
      for (const [button, palette] of [
        ["Text color", "Text colors"],
        ["Text background", "Text background colors"],
      ]) {
        await content.getByRole("button", { name: button, exact: true }).tap();
        const colors = content.getByRole("group", { name: palette, exact: true });
        const box = await colors.boundingBox();
        assert.ok(
          box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= viewport.width &&
            box.y + box.height <= viewport.height,
          `${palette} is clipped on mobile`,
        );
        await colors.getByRole("button").first().tap();
        await content.getByRole("button", { name: button, exact: true }).tap();
      }
      for (const name of ["bold", "italic", "underline", "Clear text formatting"])
        await content.getByRole("button", { name, exact: true }).tap();
      await content.getByRole("button", { name: "Add", exact: true }).tap();
      await page.getByRole("button", { name: "Edit image", exact: true }).tap();
      await content.getByRole("button", { name: "Sample landscape", exact: true }).tap();
      await content.getByRole("button", { name: "Add", exact: true }).tap();
      await page.getByRole("button", { name: "Edit video", exact: true }).tap();
      await content
        .getByRole("button", { name: "Sample coast motion (3 seconds)", exact: true })
        .tap();
      await content.getByRole("button", { name: "Add", exact: true }).tap();
      await project.waitForDocument((doc) =>
        doc.scenes[0].objects
          .find((object) => object.id === displayId)
          .components.some((component) => component.type === "video"),
      );
      await page.getByRole("button", { name: "Preview", exact: true }).tap();
      await page.getByRole("button", { name: "Exit preview", exact: true }).waitFor();
      await page.getByRole("status").getByText("Exhibition ready", { exact: true }).waitFor();
      assert.equal(
        await page.locator('.server-session-error[data-export-notice="true"]').isVisible(),
        false,
        "Export confirmation must not cover preview controls",
      );
      const visitorStick = page.getByRole("button", { name: "Move", exact: true });
      const visitorBounds = await visitorStick.boundingBox();
      const expectedWidth = balance.size;
      assert.ok(
        Math.abs(visitorBounds.width - expectedWidth) < 1,
        "Creator preview must match the editor joystick size",
      );
      await visitorStick.tap();
      await page.getByRole("button", { name: "Look", exact: true }).tap();
      const information = page.locator(".visitor-information > summary");
      await information.tap();
      const informationBounds = await information.boundingBox();
      assert.ok(informationBounds.y >= 0, "Open preview information must remain on screen");
      await visitorStick.tap();
      await page.getByRole("button", { name: "Look", exact: true }).tap();
      await information.tap();
      await page.getByRole("button", { name: "Restart preview", exact: true }).tap();
      await page.getByRole("status").getByText("Exhibition ready", { exact: true }).waitFor();
      const joystickStyle = await page
        .getByRole("button", { name: "Move", exact: true })
        .evaluate((el) => ({
          padding: getComputedStyle(el).padding,
          border: getComputedStyle(el).borderWidth,
          background: getComputedStyle(el).backgroundColor,
        }));
      assert.deepEqual(
        joystickStyle,
        { padding: "0px", border: "0px", background: "rgba(0, 0, 0, 0)" },
        "Preview action buttons must not restyle joysticks",
      );
      await page.getByRole("button", { name: "Exit preview", exact: true }).tap();
      await page.getByRole("button", { name: "Publish", exact: true }).tap();
      await page.getByRole("button", { name: "Close publish project", exact: true }).tap();
      await page.locator('.save-state[data-state="saved"]').waitFor();
      const expected = project.document();
      await page.reload();
      await openSavedProject(page);
      await page.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
      assert.deepEqual(
        project.document(),
        expected,
        "Phone authoring survives a fresh editor load",
      );
      assert.deepEqual(errors, []);
      console.log(
        `PASS Android editor actual taps, movement, non-overlapping controls and matching Creator preview controls at ${viewport.width}x${viewport.height}`,
      );
    } finally {
      await page.close();
    }
  }
}

async function checkDesktopEditorControls(browser, editorUrl) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true });
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.stack ?? error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(`${message.text()} (${message.location().url})`);
    }
  });
  page.on("dialog", (dialog) => {
    dialog.accept().catch((error) => pageErrors.push(error.message));
  });

  const project = await serveProject(page, editorUrl);
  async function openDocument(document) {
    project.setDocument(document);
    await page.goto(project.url);
    const recovery = page.getByRole("dialog", { name: "Recover your changes?" });
    await Promise.race([
      recovery.waitFor(),
      page.getByRole("status").filter({ hasText: "Scene ready" }).waitFor(),
    ]);
    if (await recovery.isVisible())
      await recovery.getByRole("button", { name: "Use saved version" }).click();
    await page.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
  }
  await page.goto(project.url);
  const ready = page.getByRole("status").filter({ hasText: "Scene ready" });
  const picker = page.locator(".asset-picker");
  const asset = picker.getByRole("button", { name: "Sample crate", exact: true });
  const add = page.getByRole("button", { name: "Add", exact: true });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const redo = page.getByRole("button", { name: "Redo", exact: true });
  const rows = page.locator(".object-row");
  const stage = page.locator(".viewport-stage");
  // Library covers the middle of the scene, so drop halfway between it and the right edge
  async function dropPointBesideLibrary() {
    await openLibrary(page);
    const stageBox = await stage.boundingBox();
    const pickerBox = await picker.boundingBox();
    assert.ok(stageBox && pickerBox);
    return {
      x: (pickerBox.x + pickerBox.width + stageBox.x + stageBox.width) / 2 - stageBox.x,
      y: stageBox.height / 2,
    };
  }
  await ready.waitFor();
  assert.equal(await page.title(), "Untitled - Spatia");
  assert.equal(await page.getByRole("heading", { name: "Spatia", exact: true }).count(), 1);
  assert.equal(await picker.count(), 0, "Asset library starts closed");
  assert.equal(await rows.count(), 0);
  assert.equal(await undo.isDisabled(), true);
  assert.equal(await redo.isDisabled(), true);

  await page.keyboard.press("Tab");
  assert.equal(
    await page.getByRole("link", { name: "Skip to scene" }).evaluate((link) => {
      return link === document.activeElement && link.getBoundingClientRect().top >= 0;
    }),
    true,
  );
  await page.keyboard.press("Enter");
  assert.equal(
    await page.locator("#viewport").evaluate((view) => view === document.activeElement),
    true,
  );
  await openLibrary(page);
  assert.equal(await asset.isEnabled(), true);
  assert.equal(await add.isDisabled(), true, "Add waits until a card is picked");
  // The thumbnail sits on the card beside the name button, not inside it
  assert.ok(
    await picker
      .locator(".asset-card")
      .filter({ has: page.getByRole("button", { name: "Sample crate", exact: true }) })
      .locator("img")
      .evaluate((image) => image.complete && image.naturalWidth > 0),
  );
  await asset.focus();
  await page.keyboard.press("Enter");
  assert.equal(await asset.getAttribute("aria-pressed"), "true", "Enter picks the card");
  assert.equal(await rows.count(), 0, "Picking a card alone places nothing");

  // A short result set fits; the delivered catalogue may legitimately be taller.
  // Exercise growth independently of how many production assets have been registered.
  await picker.getByRole("searchbox", { name: "Search assets", exact: true }).fill("Sample crate");
  assert.equal(await picker.locator(".asset-card").count(), 1);
  const scrollLayout = await picker.locator(".asset-grid-scroll").evaluate((viewport) => {
    const grid = viewport.querySelector(".asset-grid");
    const shortListScrolls = viewport.scrollHeight > viewport.clientHeight;
    const extraCards = Array.from({ length: 45 }, () => grid.firstElementChild.cloneNode(true));
    grid.append(...extraCards);
    const result = {
      shortListScrolls,
      longListScrolls: viewport.scrollHeight > viewport.clientHeight,
      horizontalOverflow: viewport.scrollWidth > viewport.clientWidth,
    };
    extraCards.forEach((card) => card.remove());
    return result;
  });
  assert.deepEqual(scrollLayout, {
    shortListScrolls: false,
    longListScrolls: true,
    horizontalOverflow: false,
  });
  await picker.getByRole("searchbox", { name: "Search assets", exact: true }).fill("");

  // Filtering keeps the pick, and says so when the current results hide it
  const filter = picker.getByRole("combobox", { name: "Filter assets", exact: true });
  // Modal browsing leaves the asset hotbar available while hotspot controls stay inactive.
  assert.equal(await page.locator(".mode-bar").count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "Add Hotspot", exact: true }).isDisabled(),
    true,
  );
  await filter.click();
  const filterMenu = page.getByRole("listbox", { name: "Filter assets" });
  const availableCategories = await page.evaluate(async () => {
    const { assets } = await import("/@id/__x00__virtual:asset-catalogue");
    const { furnitureTools } = await import("/ui/furniture-tools.ts");
    return [
      ...new Set(
        assets
          .filter(
            (item) =>
              item.displayRole === undefined &&
              item.kind === "model" &&
              !furnitureTools.some((tool) => tool.assetId === item.id) &&
              item.id !== "test-room-module-v1" &&
              item.id !== "test-room-v1",
          )
          .map((item) => item.category)
          .filter(Boolean),
      ),
    ];
  });
  let lastEnabledCategory;
  for (const option of await filterMenu.getByRole("option").all()) {
    const label = (await option.textContent()).trim();
    const available = ["Filters", "Favourites", ...availableCategories].includes(label);
    assert.equal(await option.isDisabled(), !available, `${label} reflects catalogue availability`);
    if (available) lastEnabledCategory = label;
  }
  await page.keyboard.press("Escape");
  assert.equal(await filterMenu.isVisible(), false);
  assert.equal(await picker.isVisible(), true, "First Escape closes only the filter menu");
  // Fast keyboard navigation must use the open menu immediately rather than waiting for its toggle event
  await filter.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.equal(await filter.textContent(), lastEnabledCategory);
  await picker.getByRole("button", { name: "Reset asset filters", exact: true }).click();
  // Announce selection without adding a visible footer or changing the library layout
  const selection = picker.locator("#asset-picker-selection");
  assert.equal(await selection.getAttribute("class"), "sr-only");
  assert.equal(await selection.textContent(), "Selected: Sample crate");
  // Search and category filtering keep the selected ID and popup dimensions without editing the draft
  const search = picker.getByRole("searchbox", { name: "Search assets", exact: true });
  const resetFilters = picker.getByRole("button", { name: "Reset asset filters", exact: true });
  const pickerBeforeSearch = await picker.boundingBox();
  await search.fill("  CRATE  ");
  assert.equal(await picker.locator(".asset-card-pick").count(), 2);
  await filter.click();
  await page
    .getByRole("listbox", { name: "Filter assets" })
    .getByRole("option", { name: "Favourites", exact: true })
    .click();
  assert.equal(await picker.locator(".asset-card-pick").count(), 0);
  await picker.getByText("No assets match this search and filter.", { exact: true }).waitFor();
  assert.match(await selection.textContent(), /Sample crate \(not shown/);
  assert.ok(
    Math.abs((await picker.boundingBox()).height - pickerBeforeSearch.height) < 1,
    "Empty results keep the library height stable",
  );
  await search.fill("<script>");
  assert.equal(await picker.locator("script").count(), 0);
  await resetFilters.click();
  assert.equal(await search.inputValue(), "");
  assert.equal(await filter.textContent(), "Filters");
  assert.equal(await asset.getAttribute("aria-pressed"), "true");
  assert.equal(await rows.count(), 0);
  assert.equal(await undo.isDisabled(), true);
  await filter.click();
  await page
    .getByRole("listbox", { name: "Filter assets" })
    .getByRole("option", { name: "Favourites", exact: true })
    .click();
  assert.equal(await asset.count(), 0, "No favourites saved, so the crate is filtered out");
  assert.equal(
    await selection.textContent(),
    "Selected: Sample crate (not shown in the current results)",
  );
  await filter.click();
  await page
    .getByRole("listbox", { name: "Filter assets" })
    .getByRole("option", { name: "Filters", exact: true })
    .click();
  assert.equal(await asset.getAttribute("aria-pressed"), "true", "The pick survives filtering");
  await addAsset(page, "Starter room");
  await ready.waitFor();
  // Load a known camera pose so pointer checks do not depend on the editor startup view
  const fixture = JSON.parse(
    readFileSync(new URL("../shared/project/fixtures/m1-project.json", import.meta.url), "utf8"),
  );
  const emptyFixture = structuredClone(fixture);
  emptyFixture.scenes[0].objects = [];
  await page.clock.install();
  await openDocument(emptyFixture);
  // Reopening the same document must discard uncommitted scene-form drafts.
  await page.getByRole("button", { name: "Scenes", exact: true }).click();
  await (await sceneNameInput(page)).fill("Uncommitted scene draft");
  await openDocument(emptyFixture);
  await page.getByRole("button", { name: "Scenes", exact: true }).click();
  assert.equal(await (await sceneNameInput(page)).inputValue(), emptyFixture.scenes[0].name);
  await page.getByRole("button", { name: "Saved views", exact: true }).click();
  await page.getByText("No saved views yet.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "+ Add View", exact: true }).click();
  await page.getByRole("button", { name: "1. View 1", exact: true }).dblclick();
  await page.getByLabel("View name").fill("Uncommitted view draft");
  await openDocument(emptyFixture);
  await page.getByRole("button", { name: "Saved views", exact: true }).click();
  assert.equal(await page.getByLabel("View name").count(), 0);
  await page.getByText("No saved views yet.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "Scene tree", exact: true }).click();
  const placementBox = await stage.boundingBox();
  const placementPose = fixture.scenes[0].startCamera;
  const placementCamera = new THREE.PerspectiveCamera(
    placementPose.fovDegrees,
    placementBox.width / placementBox.height,
    0.1,
    100,
  );
  placementCamera.position.fromArray(placementPose.position);
  placementCamera.quaternion.fromArray(placementPose.rotation);
  placementCamera.updateMatrixWorld();
  const placementPoint = new THREE.Vector3(0, 0, 0).project(placementCamera);
  await addAsset(page, "Sample crate", {
    x: ((placementPoint.x + 1) / 2) * placementBox.width,
    y: ((1 - placementPoint.y) / 2) * placementBox.height,
  });
  assert.equal(await rows.count(), 1);
  assert.equal(await picker.count(), 0, "Add closes the library");
  const firstId = await rows.first().getAttribute("data-object-id");
  const disclosure = page.locator(".environment-row").locator("..").locator(".scene-disclosure");
  await disclosure.focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
  assert.equal(await rows.first().isVisible(), false);
  assert.equal(await rows.first().getAttribute("aria-pressed"), "true");
  await page.keyboard.press("ArrowRight");
  assert.equal(await rows.first().isVisible(), true);
  assert.equal(await rows.first().getAttribute("data-object-id"), firstId);
  await page.keyboard.press("Space");
  assert.equal(await rows.first().isVisible(), false);
  await page.keyboard.press("Enter");
  assert.equal(await rows.first().isVisible(), true);
  const viewToggle = page.getByRole("button", { name: "Third person", exact: true });
  const cameraTools = page.getByRole("group", { name: "Camera tools" });
  const locked = () => page.evaluate(() => document.pointerLockElement?.tagName ?? null);
  if ((await viewToggle.getAttribute("aria-pressed")) === "true") await viewToggle.click();
  assert.equal(await viewToggle.getAttribute("aria-pressed"), "false");
  assert.equal(await cameraTools.isVisible(), false);
  assert.match(await page.locator(".walk-hint").textContent(), /Click the scene to look around/);
  await viewToggle.click();
  assert.equal(await viewToggle.getAttribute("aria-pressed"), "true");
  assert.equal(await cameraTools.count(), 1);
  await openLibrary(page);
  assert.equal(await page.locator(".mode-bar").evaluate((bar) => bar.inert), true);
  await page.getByRole("button", { name: "Asset library", exact: true }).click();
  assert.equal(await picker.count(), 0);
  assert.equal(await page.locator(".mode-bar").evaluate((bar) => bar.inert), false);
  assert.equal(await page.locator(".walk-hint").count(), 0);
  const stageBox = await stage.boundingBox();
  assert.ok(stageBox);
  await openLibrary(page);
  const dropPoint = { x: stageBox.width / 2 + 100, y: stageBox.height / 2 };
  // Dragging hides the library that initially covers this valid room position
  await asset.dragTo(stage, {
    targetPosition: dropPoint,
    force: true,
  });
  assert.equal(await rows.count(), 2, "One completed drop creates one object");
  assert.equal(await picker.count(), 0, "A finished drop closes the library");
  const secondId = await rows.nth(1).getAttribute("data-object-id");
  assert.notEqual(firstId, secondId);
  assert.equal(await rows.nth(1).getAttribute("aria-pressed"), "true");

  // Read the authored spawn position before projecting it through the fixture camera
  await rows.first().click();
  await page.getByRole("button", { name: "Position", exact: true }).click();
  const spawn = await Promise.all(
    ["X", "Y", "Z"].map(async (axis) =>
      Number(
        await page
          .getByRole("textbox", { name: `Sample crate transform ${axis} (m)`, exact: true })
          .inputValue(),
      ),
    ),
  );
  await page.getByRole("button", { name: "Scene tree", exact: true }).click();
  const pose = fixture.scenes[0].startCamera;
  const camera = new THREE.PerspectiveCamera(
    pose.fovDegrees,
    stageBox.width / stageBox.height,
    0.1,
    100,
  );
  camera.position.fromArray(pose.position);
  camera.quaternion.fromArray(pose.rotation);
  camera.updateMatrixWorld(true);
  const center = new THREE.Vector3(spawn[0], spawn[1] + 0.5, spawn[2]).project(camera);
  await stage.click({
    position: {
      x: ((center.x + 1) * stageBox.width) / 2,
      y: ((1 - center.y) * stageBox.height) / 2,
    },
  });
  assert.equal(
    await rows.first().getAttribute("aria-pressed"),
    "true",
    "Viewport and list share selection",
  );
  const position = page.locator('output[aria-label="Selected position"]');
  const readPosition = async () => (await position.textContent()).replaceAll("-0.00", "0.00");
  const coordinates = (text) => [...text.matchAll(/-?\d+\.\d+/g)].map(([value]) => Number(value));
  const readCoordinates = async () => coordinates(await position.textContent());
  const initialPosition = await readPosition();
  await nudge(page, "Sample crate", "X", 0.25);
  assert.notEqual(await readPosition(), initialPosition);
  await undo.click();
  assert.equal(await readPosition(), initialPosition);

  const origin = new THREE.Vector3(...spawn).project(camera);
  const xAxis = new THREE.Vector3(spawn[0] + 1, spawn[1], spawn[2]).project(camera);
  const axisDirection = new THREE.Vector2(
    (xAxis.x - origin.x) * stageBox.width,
    -(xAxis.y - origin.y) * stageBox.height,
  ).normalize();
  const pivot = {
    x: stageBox.x + ((origin.x + 1) * stageBox.width) / 2,
    y: stageBox.y + ((1 - origin.y) * stageBox.height) / 2,
  };
  const alongAxis = (pixels) => ({
    x: pivot.x + axisDirection.x * pixels,
    y: pivot.y + axisDirection.y * pixels,
  });
  await page.mouse.move(alongAxis(40).x, alongAxis(40).y);
  await page.mouse.down();
  await page.mouse.move(alongAxis(75).x, alongAxis(75).y, { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await readPosition(), initialPosition, "Escape cancels preview movement");
  await page.mouse.move(alongAxis(40).x, alongAxis(40).y);
  await page.mouse.down();
  await page.mouse.move(alongAxis(75).x, alongAxis(75).y, { steps: 4 });
  await page.locator("canvas").evaluate((canvas) => canvas.releasePointerCapture(1));
  await page.mouse.up();
  assert.equal(await readPosition(), initialPosition, "Lost capture cancels movement");
  await page.mouse.move(alongAxis(40).x, alongAxis(40).y);
  await page.mouse.down();
  await page.mouse.move(alongAxis(75).x, alongAxis(75).y, { steps: 4 });
  await page.mouse.up();
  const movedPosition = await readPosition();
  assert.notEqual(movedPosition, initialPosition, "Pointer drag commits movement");
  await undo.click();
  assert.equal(await readPosition(), initialPosition, "One Undo reverses the whole drag");

  // First person stand where the orbit camera looked, so back off the crate then aim at it
  await rows.nth(1).click();
  await viewToggle.click();
  assert.equal(await cameraTools.isVisible(), false);
  await stage.click({ position: { x: stageBox.width / 2, y: stageBox.height / 2 } });
  assert.equal(await locked(), "CANVAS", "A click on the scene grabs the mouse");
  await page.locator(".crosshair").waitFor();
  assert.equal(await page.locator(".crosshair").count(), 1);
  assert.equal(await rows.nth(1).getAttribute("aria-pressed"), "true", "Grabbing picks nothing");
  // The camera only turns on the next frame, so wait for it before aiming or letting go
  const look = (movementY) =>
    page.evaluate((y) => {
      for (let step = 0; step < 20; step += 1) {
        document.dispatchEvent(new MouseEvent("mousemove", { movementY: y }));
      }
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, movementY);
  await look(12);
  const walkBackward = async (milliseconds) => {
    await page.keyboard.down("s");
    await page.clock.runFor(milliseconds);
    await page.keyboard.up("s");
  };
  // A stationary click immediately after walking must not carry residual velocity.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  try {
    await walkBackward(600);
    await page.mouse.down();
    await page.clock.runFor(100);
    await page.mouse.up();
  } finally {
    await page.clock.resume();
  }
  assert.equal(await rows.first().getAttribute("aria-pressed"), "true", "Crosshair picks");
  assert.equal(await readPosition(), initialPosition, "A plain click carries nothing");
  // Holding the click carries it while walking. Backing up keeps it under the crosshair
  await page.mouse.down();
  await walkBackward(300);
  await page.mouse.up();
  assert.notEqual(await readPosition(), initialPosition, "Holding the click carries it");
  await page.keyboard.press("Control+z");
  assert.equal(await readPosition(), initialPosition, "One Undo puts the carry back");
  // Looking up while carrying lifts it off the floor, then look back down at it
  const centre = { x: stageBox.x + stageBox.width / 2, y: stageBox.y + stageBox.height / 2 };
  await page.mouse.down();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await look(-8);
  await page.mouse.up();
  await page.waitForFunction(
    () => {
      const text = document.querySelector('output[aria-label="Selected position"]')?.textContent;
      const match = text?.match(/Y (-?[\d.]+)/);
      return match && Number(match[1]) > 0.1;
    },
    undefined,
    { timeout: 2000 },
  );
  await page.keyboard.press("Control+z");
  await look(8);
  assert.equal(await readPosition(), initialPosition);
  // Scrolling while carrying pushes it away
  await page.mouse.down();
  await page.mouse.wheel(0, -400);
  await page.mouse.up();
  assert.notEqual(await readPosition(), initialPosition, "Scrolling pushes it away");
  await page.keyboard.press("Control+z");
  assert.equal(await readPosition(), initialPosition);
  // Holding right click turns it in place, a new edit clears Redo
  assert.ok(await redo.isEnabled());
  await page.mouse.down({ button: "right" });
  await page.mouse.move(centre.x + 120, centre.y, { steps: 4 });
  await page.mouse.up({ button: "right" });
  assert.equal(await readPosition(), initialPosition, "Turning leaves it in place");
  assert.ok(await redo.isDisabled(), "Holding right click turns it");
  await page.keyboard.press("Control+z");
  assert.ok(await redo.isEnabled(), "One Undo puts the turn back");
  // Freeing the mouse mid-carry puts the object back where it was
  await page.mouse.down();
  await walkBackward(300);
  await page.keyboard.down("Alt");
  await page.waitForFunction(() => document.pointerLockElement === null);
  assert.equal(await locked(), null, "Holding Alt gives the mouse back");
  await page.mouse.up();
  assert.equal(await readPosition(), initialPosition, "Alt cancels the carry");
  await page.keyboard.up("Alt");
  await page.waitForFunction(() => document.pointerLockElement?.tagName === "CANVAS");
  assert.equal(await locked(), "CANVAS", "Letting go of Alt takes it again");
  // Alt clicking a button moves focus to it, so the mouse stays free for the UI
  await page.keyboard.down("Alt");
  await viewToggle.click();
  await page.keyboard.up("Alt");
  assert.equal(await locked(), null);
  assert.equal(await cameraTools.count(), 1, "Back to third person");

  // A second finger must neither replace nor cancel the first finger's transaction
  const touchSession = await page.context().newCDPSession(page);
  const touchPoint = (pixels, id) => ({ ...alongAxis(pixels), id });
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [touchPoint(40, 1)],
  });
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [touchPoint(75, 1)],
  });
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [touchPoint(75, 1), touchPoint(100, 2)],
  });
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [touchPoint(75, 1), touchPoint(115, 2)],
  });
  // Check foreign capture loss without inventing a cancellation for a nonexistent browser pointer
  // CDP owns the real touch sequence and its final cancellation/release events
  await stage.locator("canvas").dispatchEvent("lostpointercapture", { pointerId: 999 });
  await touchSession.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touchSession.detach();
  const touchPosition = await readCoordinates();
  const dragPosition = coordinates(movedPosition);
  assert.ok(
    touchPosition.every((value, axis) => Math.abs(value - dragPosition[axis]) <= 0.02),
    `Only the initiating touch moves: ${touchPosition.join(", ")} vs ${dragPosition.join(", ")}`,
  );
  await undo.click();
  assert.equal(await readPosition(), initialPosition, "Touch drag is one undo step");
  await rows.nth(1).click();
  assert.equal(await rows.nth(1).getAttribute("aria-pressed"), "true");
  if (process.env.CHECK_SCREENSHOT) {
    await page.screenshot({ path: process.env.CHECK_SCREENSHOT, fullPage: true });
  }

  await openLibrary(page);
  await asset.dragTo(page.getByRole("heading", { name: "Assets", exact: true }));
  assert.equal(await rows.count(), 2, "Dropping outside the scene leaves objects unchanged");
  assert.equal(await picker.count(), 1, "A drag that misses the scene keeps the library open");
  const tileBox = await asset.boundingBox();
  assert.ok(tileBox);
  await page.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + dropPoint.x, stageBox.y + dropPoint.y, { steps: 8 });
  await page.getByText("Drop to place", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await rows.count(), 2, "Escape cancels placement");
  await page.getByText("Drop to place", { exact: true }).waitFor({ state: "hidden" });
  const externalPayload = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.setData("application/x-spatia-asset", "unrecognized-asset");
    return transfer;
  });
  await stage.dispatchEvent("drop", { dataTransfer: externalPayload });
  assert.equal(await rows.count(), 2, "External or unknown asset payloads cannot add objects");
  await externalPayload.dispose();

  // Cancelled drags can leave the library open; dismiss it before using blocked background controls
  if (await picker.isVisible()) {
    await picker.getByRole("button", { name: "Close asset library" }).click();
  }
  await undo.click();
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.first().getAttribute("data-object-id"), firstId);
  await redo.click();
  assert.equal(
    await rows.nth(1).getAttribute("data-object-id"),
    secondId,
    "Redo preserves identity and order",
  );
  await undo.click();
  await addAsset(page, "Sample crate");
  assert.equal(await rows.count(), 2);
  assert.notEqual(await rows.nth(1).getAttribute("data-object-id"), secondId);
  assert.equal(await redo.isDisabled(), true, "A new addition clears the redo branch");

  for (const width of [1366, 1024, 760, 320]) {
    await page.setViewportSize({ width, height: 768 });
    await page.waitForFunction(() => {
      const canvas = document.querySelector("canvas");
      const host = document.querySelector(".viewport-stage");
      return (
        canvas &&
        host &&
        Math.abs(canvas.clientWidth - host.clientWidth) <= 1 &&
        Math.abs(canvas.clientHeight - host.clientHeight) <= 1 &&
        Math.abs(canvas.width - host.clientWidth * Math.min(devicePixelRatio, 2)) <= 1
      );
    });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      `No overflow at ${width}px`,
    );
    assert.equal(await page.locator("canvas").count(), 1);
    assert.equal(await rows.count(), 2);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = "20px"));
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "No overflow at 320px with 125% text size",
  );
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  // A wider fallback font catches columns that only fit on the developer's machine
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
    document.documentElement.style.fontFamily = "Verdana, sans-serif";
  });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "No overflow at 320px with enlarged text and a wider font",
  );
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("font-size");
    document.documentElement.style.removeProperty("font-family");
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLibrary(page);
  assert.equal(
    await page
      .locator(".asset-art")
      .first()
      .evaluate((art) => getComputedStyle(art).transitionDuration),
    "0s",
  );
  await page.keyboard.press("Escape");
  assert.equal(await picker.count(), 0, "Esc closes the library");
  await page.setViewportSize({ width: 1366, height: 768 });

  // Toolbar can dock on any edge and remember it, then go back to the bottom for the rest
  const grip = page.getByRole("button", { name: "Move toolbar", exact: true });
  const dock = page.locator(".bottom-dock");
  const dockMenu = page.getByRole("group", { name: "Dock toolbar" });
  await grip.click();
  await dockMenu.getByRole("button", { name: "Right", exact: true }).click();
  assert.equal(await dock.getAttribute("data-edge"), "right");
  assert.equal(
    await page.locator(".scene-toolbar").evaluate((bar) => getComputedStyle(bar).flexDirection),
    "column",
    "A side dock turns the toolbar vertical",
  );
  assert.equal(await page.evaluate(() => localStorage.getItem("spatia-dock-edge")), "right");
  const gripBox = await grip.boundingBox();
  assert.ok(gripBox);
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + 8, stageBox.y + stageBox.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.equal(await dock.getAttribute("data-edge"), "left", "Dragging snaps to the nearest edge");
  assert.equal(await dockMenu.count(), 0, "A drag does not also open the dock menu");
  await grip.click();
  await dockMenu.getByRole("button", { name: "Bottom", exact: true }).click();
  assert.equal(await dock.getAttribute("data-edge"), "bottom");

  assert.deepEqual(consoleErrors, [], "No console errors during normal authoring");

  await addAsset(page, "Starter room");
  assert.equal(
    await rows.count(),
    3,
    "Another room is placed without replacing the existing crates",
  );
  const crateId = await rows.last().getAttribute("data-object-id");
  await undo.click();
  assert.equal(await rows.count(), 2);
  await redo.click();
  assert.equal(await rows.last().getAttribute("data-object-id"), crateId);

  // The saved fixture should replace placement history and show its two authored objects
  await openDocument(fixture);
  assert.deepEqual(await rows.allTextContents(), ["First crate", "Second crate"]);
  assert.deepEqual(await rows.evaluateAll((items) => items.map((item) => item.dataset.objectId)), [
    "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ]);
  assert.equal(await undo.isDisabled(), true);
  assert.equal(await redo.isDisabled(), true);
  const room = picker.getByRole("button", { name: "Starter room", exact: true });
  await openLibrary(page);
  assert.equal(await room.count(), 0, "Rooms belong to their own hotbar popup");
  // Library sits over the side panels, close it before using the scene tree
  await page.keyboard.press("Escape");
  const roomRow = page.locator(".environment-row");
  assert.equal(await roomRow.textContent(), fixture.scenes[0].name);
  assert.equal(await page.locator(".panel-count").textContent(), "3");
  assert.equal(await roomRow.getAttribute("data-scene-id"), "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  await roomRow.click();
  assert.equal(await roomRow.getAttribute("aria-pressed"), "true");
  // Reuse the same room tile and undo only its newly placed instance
  await addAsset(page, "Starter room");
  assert.equal(await rows.count(), 3);
  await undo.click();
  assert.deepEqual(await rows.allTextContents(), ["First crate", "Second crate"]);
  await roomRow.click();
  // Disclosure changes presentation only and must leave the stored draft untouched
  const savedBeforeTree = project.document();
  assert.equal(savedBeforeTree.scenes[0].objects.length, 2);
  await disclosure.click();
  assert.equal(await rows.first().isVisible(), false);
  assert.equal(await roomRow.getAttribute("aria-pressed"), "true");
  await disclosure.click();
  assert.equal(await rows.first().isVisible(), true);
  assert.equal(await roomRow.getAttribute("aria-pressed"), "true");
  assert.equal(await undo.isDisabled(), true);
  assert.equal(await redo.isDisabled(), false);
  assert.deepEqual(project.document(), savedBeforeTree, "Tree expansion preserves saved JSON");
  await addAsset(page, "Sample crate");
  assert.equal(await rows.count(), 3);
  await undo.click();
  assert.equal(await rows.count(), 2);
  await redo.click();
  assert.equal(await rows.count(), 3);
  await openDocument(fixture);
  assert.equal(await rows.count(), 2);
  assert.equal(await page.locator("canvas").count(), 1);
  if ((await viewToggle.getAttribute("aria-pressed")) !== "true") await viewToggle.click();
  if (process.env.SCENE_SCREENSHOT) {
    await page.screenshot({ path: process.env.SCENE_SCREENSHOT });
  }

  await rows.nth(1).click();
  await nudge(page, "Second crate", "Z", 1);
  await rows.first().click();
  const hiddenCrate = new THREE.Vector3(-1, 0.5, 3).project(camera);
  await stage.click({
    position: {
      x: ((hiddenCrate.x + 1) * stageBox.width) / 2,
      y: ((1 - hiddenCrate.y) * stageBox.height) / 2,
    },
  });
  assert.equal(
    await page.locator('.object-row[aria-pressed="true"]').count(),
    0,
    "A room wall blocks viewport selection of the crate behind it",
  );
  assert.equal(
    await roomRow.getAttribute("aria-pressed"),
    "true",
    "Clicking the wall selects the room in the hierarchy",
  );
  await rows.nth(1).focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await rows.nth(1).getAttribute("aria-pressed"),
    "true",
    "Keyboard tree selection bypasses occlusion",
  );
  assert.equal(await roomRow.getAttribute("aria-pressed"), "false");

  // Opening a fresh server project resets placement history and retains the library layout.
  await openDocument(blankProject);
  await openLibrary(page);
  assert.equal(await room.count(), 0, "Rooms stay in the Rooms popup");
  await addAsset(page, "Starter room");
  await roomRow.waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await undo.isEnabled(), true, "Adding a room is undoable in an existing project");

  // Object parenting uses selection and drag/drop without a separate group form
  const nestedContext = await browser.newContext();
  try {
    const nested = await nestedContext.newPage();
    const nestedProject = await serveProject(nested, editorUrl);
    await nested.goto(nestedProject.url);
    await nested.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
    await addAsset(nested, "Starter room");
    await addAsset(nested, "Sample crate");
    const parent = nested.locator("[data-object-id]").first();
    await parent.click();
    const labelX = await parent
      .locator("span")
      .evaluate((element) => element.getBoundingClientRect().x);
    await addAsset(nested, "Sample crate");
    assert.equal(
      await parent.locator("../..").locator("[data-object-id]").count(),
      1,
      "Selecting an ordinary object must not auto-nest new objects",
    );
    assert.equal(await nested.locator(".object-row").count(), 2);
    assert.equal(
      await parent.locator("span").evaluate((element) => element.getBoundingClientRect().x),
      labelX,
    );
    const sizes = await nested
      .locator(".object-row, .environment-row")
      .evaluateAll((rows) => rows.map((row) => getComputedStyle(row).fontSize));
    assert.equal(new Set(sizes).size, 1, "All tree levels use the parent font size");
    // Keep the background recovery write pending while placing a second room
    // Editing must remain available even when IndexedDB is slow
    await nested.evaluate(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("vthere-local-drafts", 2);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction("session", "readwrite");
      transaction.oncomplete = () => database.close();
      transaction.onabort = () => database.close();
      const session = transaction.objectStore("session");
      window.releaseRecoveryLock = false;
      function keepAlive() {
        if (window.releaseRecoveryLock) return;
        const request = session.get("fixture-lock");
        request.onsuccess = keepAlive;
      }
      await new Promise((resolve, reject) => {
        const request = session.get("fixture-lock");
        request.onsuccess = () => {
          keepAlive();
          resolve();
        };
        request.onerror = () => reject(request.error);
      });
    });
    try {
      // Schedule a fresh backup after installing the lock, even on a slow runner
      const secondCrate = nested.locator('.object-row[aria-pressed="true"]');
      await secondCrate.press("F2");
      const renameCrate = nested.getByRole("textbox", { name: /^Rename / });
      await renameCrate.fill("Backup test crate");
      await renameCrate.press("Enter");
      const saving = nested.locator('.save-state[data-state="saving"]');
      await saving.waitFor({ timeout: 10000 });
      await addAsset(nested, "Starter room");
      assert.equal(
        await nested.locator(".object-row").count(),
        3,
        "A background recovery backup must not prevent adding a room",
      );
      assert.equal(await saving.count(), 1);
    } finally {
      await nested.evaluate(() => {
        window.releaseRecoveryLock = true;
      });
    }
    // Retain the newly selected room identity across later placements and renaming
    const roomId = await nested
      .locator('.object-row[aria-pressed="true"]')
      .getAttribute("data-object-id");
    assert.ok(roomId, "Adding the repeated room selects its new object row");
    const roomInstance = nested.locator(`[data-object-id="${roomId}"]`);
    await roomInstance.click();
    await addAsset(nested, "Sample crate");
    // Placement follows the room under the pointer; explicit nesting remains a tree drop.
    await nested.locator('.object-row[aria-pressed="true"]').dragTo(roomInstance);
    assert.equal(await roomInstance.locator("../..").locator("[data-object-id]").count(), 2);
    const child = roomInstance.locator("../..").locator("[data-object-id]").last();
    const movedId = await child.getAttribute("data-object-id");
    // Inspect the hover state before release as well as the resulting parent after a real drop
    const transfer = await nested.evaluateHandle(() => new DataTransfer());
    await child.dispatchEvent("dragstart", { dataTransfer: transfer });
    await parent.dispatchEvent("dragover", { dataTransfer: transfer });
    // Wait for React to render feedback after synthetic drag events
    await nested.locator("[data-drop-target]").waitFor();
    assert.equal(await parent.locator("..").getAttribute("data-drop-target"), "true");
    await child.dispatchEvent("dragend", { dataTransfer: transfer });
    await nested.locator("[data-drop-target]").waitFor({ state: "detached" });
    await transfer.dispose();
    await child.dragTo(parent);
    assert.equal(await parent.locator("../..").locator("[data-object-id]").count(), 2);
    // Inline renaming is a single edit; cancelling must never alter the authored name
    await parent.dblclick();
    const rename = nested.getByRole("textbox", { name: /^Rename / });
    await rename.fill("Display pedestal");
    await rename.press("Enter");
    assert.equal(await parent.textContent(), "Display pedestal");
    await parent.press("F2");
    // Cancelling a draft must preserve both the name and the horizontal scroll width
    const treeWidth = await nested
      .locator(".scene-tree")
      .evaluate((element) => element.scrollWidth);
    await rename.fill("Cancelled name");
    await rename.press("Escape");
    assert.equal(
      await nested.locator(".scene-tree").evaluate((element) => element.scrollWidth),
      treeWidth,
    );
    assert.equal(await parent.textContent(), "Display pedestal");
    await nested.getByRole("button", { name: "Undo", exact: true }).click();
    assert.match(await parent.textContent(), /Sample crate/);
    await nested.getByRole("button", { name: "Redo", exact: true }).click();
    assert.equal(await parent.textContent(), "Display pedestal");
    await roomInstance.dragTo(parent);
    await nested
      .getByRole("alert")
      .filter({ hasText: "Rooms must remain at the scene root" })
      .waitFor();
    // Keyboard moves and undo use the same parent validation as pointer drops
    const moved = nested.locator(`[data-object-id="${movedId}"]`);
    await moved.press("Control+x");
    await roomInstance.press("Control+v");
    assert.equal(
      await roomInstance.locator("../..").locator(`[data-object-id="${movedId}"]`).count(),
      1,
    );
    await nested.getByRole("button", { name: "Undo", exact: true }).click();
    assert.equal(await parent.locator("../..").locator(`[data-object-id="${movedId}"]`).count(), 1);
    // The first room is stored as the scene, so exercise its rename separately
    await nested.locator(".environment-row").press("F2");
    await nested.getByRole("textbox", { name: /^Rename / }).fill("Main gallery");
    await nested.getByRole("textbox", { name: /^Rename / }).press("Enter");
    assert.equal(await nested.locator(".environment-row").textContent(), "Main gallery");
  } finally {
    await nestedContext.close();
  }

  // Imported content is identified beneath its owner without inventing another viewport entity
  // Keyboard selection and disclosure must leave the authored document untouched
  const contentContext = await browser.newContext();
  try {
    const contentPage = await contentContext.newPage();
    const contentProject = structuredClone(fixture);
    contentProject.schemaVersion = 2;
    const scene = contentProject.scenes[0];
    Object.assign(scene, { groups: [], zones: [], viewpoints: [], rules: [] });
    for (const object of scene.objects) {
      Object.assign(object, { parentId: null, visible: true, components: [] });
    }
    const component = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      type: "hotspot",
      label: "Exhibit details",
    };
    scene.objects[0].components.push(component);
    const contentServer = await serveProject(contentPage, editorUrl, contentProject);
    await contentPage.goto(contentServer.url);
    await contentPage.getByRole("status").filter({ hasText: "Scene ready" }).waitFor();
    const contentRow = contentPage.locator(`[data-component-id="${component.id}"]`);
    await contentRow.waitFor();
    const owner = contentPage.locator(`[data-object-id="${scene.objects[0].id}"]`);
    assert.equal(await contentRow.getAttribute("data-owner-id"), scene.objects[0].id);
    await contentRow.focus();
    await contentPage.keyboard.press("Enter");
    assert.equal(await owner.getAttribute("aria-pressed"), "true");
    const before = contentServer.document();
    await contentPage.getByRole("button", { name: "Collapse First crate", exact: true }).click();
    assert.equal(await contentRow.isVisible(), false);
    assert.equal(await owner.getAttribute("aria-pressed"), "true");
    await contentPage
      .getByRole("button", { name: "Expand First crate", exact: true })
      .press("ArrowRight");
    assert.equal(await contentRow.isVisible(), true);
    assert.deepEqual(contentServer.document(), before);
  } finally {
    await contentContext.close();
  }

  // Library browsing disables placement controls; close it before exercising hotspots.
  if (await page.locator(".asset-picker").count()) {
    await page.getByRole("button", { name: "Asset library", exact: true }).click();
  }
  const hotspot = page.getByRole("button", { name: "Add Hotspot", exact: true });
  assert.equal(await hotspot.isEnabled(), true);
  await hotspot.click();
  await page.getByText("Select an object to attach the hotspot to", { exact: true }).waitFor();
  assert.equal(await rows.count(), 0, "Hotspots need an object to attach to");

  await addAsset(page, "Sample crate");
  assert.equal(await rows.count(), 1);
  await hotspot.click();
  await page.getByText("Hotspot attached to the selected object", { exact: true }).waitFor();
  assert.equal(await rows.count(), 1, "Attaching a hotspot does not create a scene row");
  const hotspotIndicator = rows.first().locator(".hotspot-indicator");
  await hotspotIndicator.waitFor();
  assert.equal(await hotspotIndicator.getAttribute("title"), "Has hotspot");

  await page.getByRole("button", { name: "Interaction", exact: true }).click();
  const interactionPanel = page.locator(".editor-panel").filter({ hasText: "Interactions" });
  await interactionPanel.getByRole("button", { name: "+ Add Interaction", exact: true }).click();
  const hotspotTarget = interactionPanel.getByLabel("Interaction 1 hotspot", { exact: true });
  assert.equal(await hotspotTarget.locator("option").first().textContent(), "Sample crate");
  assert.match(
    await hotspotTarget.locator("option").first().getAttribute("value"),
    /^[a-f0-9-]{36}$/i,
  );
  await page.getByRole("button", { name: "Scene tree", exact: true }).click();

  // Preview opens the visitor player for the current draft.
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await page.getByRole("region", { name: "Exhibition", exact: true }).waitFor();
  await page.getByRole("button", { name: "Exit preview", exact: true }).click();

  const hotspotStage = await stage.boundingBox();
  const hotspotDock = await page.locator(".bottom-dock").boundingBox();
  assert.ok(hotspotStage);
  assert.ok(hotspotDock);
  const crateCentre = new THREE.Vector3(0, 0, 0).project(camera);
  await hotspot.dragTo(stage, {
    targetPosition: {
      x: ((crateCentre.x + 1) * hotspotStage.width) / 2,
      y: ((1 - crateCentre.y) * hotspotStage.height) / 2,
    },
  });
  await page
    .getByRole("alert")
    .filter({ hasText: "Each object can have at most one hotspot" })
    .waitFor();
  assert.equal(await rows.count(), 1, "Dropping a second hotspot does not add a row");
  assert.equal(await hotspotIndicator.getAttribute("title"), "Has hotspot");

  const samplePath = "**/*test-crate*.glb*";
  await page.route(samplePath, (route) => {
    // Vite also serves a JavaScript URL module for each model
    // Fail the model download after the application itself has loaded
    return route.request().resourceType() === "script"
      ? route.continue()
      : route.fulfill({ status: 503, body: "Unavailable" });
  });
  await page.reload();
  const loadError = page.getByRole("status").filter({ hasText: "Couldn't load the 3D view" });
  const recovery = page.getByRole("dialog", { name: "Recover your changes?" });
  await Promise.race([recovery.waitFor(), ready.waitFor(), loadError.waitFor()]);
  if (await recovery.isVisible())
    await recovery.getByRole("button", { name: "Use saved version" }).click();
  await Promise.race([ready.waitFor(), loadError.waitFor()]);
  // A recovered empty scene has no model requests. Select a model to exercise its failure.
  if (!(await loadError.isVisible())) {
    await openLibrary(page);
    await asset.click();
    await add.click();
  }
  await loadError.waitFor();
  await openLibrary(page);
  assert.equal(await asset.isDisabled(), true);
  await page.unroute(samplePath);
  // Close browsing before retrying the background viewport
  await picker.getByRole("button", { name: "Close asset library" }).click();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await ready.waitFor();
  assert.equal(await page.locator("canvas").count(), 1, "Retry replaces the old canvas");
  await openLibrary(page);
  assert.equal(await asset.isEnabled(), true);
  assert.equal(await retry.count(), 0);

  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === "webgl2" ? null : original.call(this, type, ...args);
    };
  });
  await page.reload();
  const unsupported = page.getByRole("status").filter({ hasText: "The 3D view needs WebGL 2" });
  await Promise.race([recovery.waitFor(), unsupported.waitFor()]);
  if (await recovery.isVisible())
    await recovery.getByRole("button", { name: "Use saved version" }).click();
  await unsupported.waitFor();
  await retry.click();
  await unsupported.waitFor();
  assert.equal(await page.locator("canvas").count(), 0);
  await openLibrary(page);
  assert.equal(await asset.isDisabled(), true);
  assert.deepEqual(pageErrors, [], "No uncaught page errors in any flow");
  await checkDisplayPlacementCancellation(browser, editorUrl);
  console.log(
    "PASS: placement, hotspot, preview keyboard activation, single-pointer movement, cancellation, hierarchy, room occlusion, project loading, undo/redo, keyboard, resizing, retry and WebGL fallback",
  );
}

const { values, positionals } = parseArgs({
  options: { suite: { type: "string" } },
  allowPositionals: true,
});
const [editorUrl = "http://127.0.0.1:5173/"] = positionals;
const browser = await launchBrowser({ target: editorUrl, args: ["--enable-unsafe-swiftshader"] });
try {
  const suites = {
    desktop: () => checkDesktopEditorControls(browser, editorUrl),
    phone: () =>
      checkMobileEditorControls(browser, editorUrl, [
        { width: 390, height: 844 },
        { width: 844, height: 390 },
      ]),
    tablet: () =>
      checkMobileEditorControls(browser, editorUrl, [
        { width: 768, height: 1024 },
        { width: 1024, height: 768 },
      ]),
  };
  if (values.suite === undefined) {
    for (const run of Object.values(suites)) await run();
  } else {
    if (!Object.hasOwn(suites, values.suite))
      throw new Error(`Unknown editor suite: ${values.suite}`);
    await suites[values.suite]();
  }
} finally {
  await browser.close();
}

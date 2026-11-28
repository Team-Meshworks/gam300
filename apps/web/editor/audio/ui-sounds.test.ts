import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { playUiSoundOnArrival } from "./ui-sounds";

const arrivalKey = "spatia-ui-sound-on-arrival";
let played: string[];

beforeEach(() => {
  played = [];
  // jsdom cannot play media, so record which file each player was asked to play
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this.src);
    return Promise.resolve();
  });
  sessionStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

it("plays the sound the previous page left, only once", () => {
  sessionStorage.setItem(arrivalKey, "publish");
  playUiSoundOnArrival();
  expect(played).toHaveLength(1);
  expect(played[0]).toMatch(/publish-success/);
  expect(sessionStorage.getItem(arrivalKey)).toBeNull();
  // Reloading or opening another page afterwards stays silent
  playUiSoundOnArrival();
  expect(played).toHaveLength(1);
});

it("stays silent without a sound or with an unknown one", () => {
  playUiSoundOnArrival();
  sessionStorage.setItem(arrivalKey, "toString");
  playUiSoundOnArrival();
  expect(played).toEqual([]);
  expect(sessionStorage.getItem(arrivalKey)).toBeNull();
});

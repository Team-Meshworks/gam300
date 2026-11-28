import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FpsMobileControls } from "./FpsControls";
import { MobileControls } from "./MobileControls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let thumbSize = 16;
let root: Root;
const controls = { setMove: vi.fn(), setLook: vi.fn(), jump: vi.fn() };

beforeEach(() => {
  // jsdom has no layout or pointer capture; each stick is a 100 px square at the origin
  // with a 16 px thumb, so the thumb can reach 42 px from the centre
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.hasPointerCapture = () => true;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const size = this.classList.contains("mobile-joystick-thumb") ? thumbSize : 100;
    return new DOMRect(0, 0, size, size);
  };
  thumbSize = 16;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      createElement(MobileControls, { controls: controls as unknown as FpsMobileControls }),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

function pointer(target: Element, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  act(() => target.dispatchEvent(event));
}
// The DOM shortens translate(x, 0px) to translate(x), so compare the numbers
function offset(thumb: HTMLElement) {
  const [x = 0, y = 0] = (thumb.style.transform.match(/-?[\d.]+/g) ?? []).map(Number);
  return [x, y];
}
function stick(name: string) {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  return { button, thumb: button.querySelector<HTMLElement>(".mobile-joystick-thumb")! };
}

it("keeps full movement at the rim of a narrow stick until release", () => {
  thumbSize = 60;
  const { button, thumb } = stick("Move");
  pointer(button, "pointerdown", 50, 50);
  pointer(button, "pointermove", 0, 50);
  expect(offset(thumb)).toEqual([-20, 0]);
  pointer(button, "pointermove", 0, 50);
  expect(controls.setMove).toHaveBeenLastCalledWith(-1, -0);
  pointer(button, "pointerup", 0, 50);
  expect(offset(thumb)).toEqual([0, 0]);
  expect(controls.setMove).toHaveBeenLastCalledWith(0, 0);
});

it("turns by drag distance while the Look thumb stays within its rim", () => {
  const { button, thumb } = stick("Look");
  pointer(button, "pointerdown", 50, 50);
  pointer(button, "pointermove", 70, 40);
  expect(offset(thumb)).toEqual([20, -10]);
  expect(controls.setLook).toHaveBeenLastCalledWith(30, -15);
  pointer(button, "pointermove", 70, 40);
  expect(controls.setLook).toHaveBeenLastCalledWith(0, 0);
  pointer(button, "pointermove", 150, 50);
  expect(offset(thumb)).toEqual([42, 0]);
  expect(controls.setLook).toHaveBeenLastCalledWith(120, 15);
  pointer(button, "pointerup", 150, 50);
  expect(offset(thumb)).toEqual([0, 0]);

  thumbSize = 60;
  pointer(button, "pointerdown", 50, 50);
  pointer(button, "pointermove", 0, 50);
  expect(offset(thumb)).toEqual([-20, 0]);
  expect(controls.setLook).toHaveBeenLastCalledWith(-75, 0);
  pointer(button, "pointerup", 0, 50);
  expect(offset(thumb)).toEqual([0, 0]);
  expect(controls.setMove).not.toHaveBeenCalled();
});

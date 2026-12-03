import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { useKeyboard } from "../useKeyboard";
import { settings, loadSettings } from "../settings";

function host(enabled: () => boolean) {
  const handler = vi.fn();
  const Comp = defineComponent({
    setup() {
      useKeyboard(() => "video", handler, enabled);
      return () => h("div");
    },
  });
  return { w: mount(Comp), handler };
}

const down = (key: string, code: string, shiftKey = false) =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key, code, shiftKey }));
const up = (key: string, code: string) =>
  window.dispatchEvent(new KeyboardEvent("keyup", { key, code }));
const stop = (direction: 1 | -1) => ({
  target: "viewer",
  action: { type: "stepStop", direction },
});

describe("useKeyboard", () => {
  beforeEach(() => {
    localStorage.clear();
    loadSettings();
  });

  it("handles keydown when enabled", () => {
    const { w, handler } = host(() => true);
    down("m", "KeyM");
    expect(handler).toHaveBeenCalledWith({ target: "viewer", action: { type: "toggleMute" } });
    w.unmount();
  });

  it("a held step stops on keyup of the same physical key even if the character changed", () => {
    settings.keybinds.stepForward = "shift+<";
    const { w, handler } = host(() => true);
    down("<", "Comma", true);
    expect(handler).toHaveBeenCalledWith({
      target: "viewer",
      action: { type: "stepStart", direction: 1 },
    });
    up(",", "Comma");
    expect(handler).toHaveBeenLastCalledWith(stop(1));
    w.unmount();
  });

  it("a repeat that resolves to another step does not replace the held direction", () => {
    settings.keybinds.stepForward = "shift+<";
    settings.keybinds.stepBack = ",";
    const { w, handler } = host(() => true);
    down("<", "Comma", true);
    handler.mockClear();
    down(",", "Comma");
    expect(handler).not.toHaveBeenCalled();
    up(",", "Comma");
    expect(handler.mock.calls).toEqual([[stop(1)]]);
    w.unmount();
  });

  it("a held step stops when its key is released inside a text field", () => {
    const { w, handler } = host(() => true);
    down(",", "Comma");
    handler.mockClear();
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent("keyup", { key: ",", code: "Comma", bubbles: true }));
    expect(handler).toHaveBeenCalledWith(stop(-1));
    input.remove();
    w.unmount();
  });

  it("window blur stops every held step", () => {
    const { w, handler } = host(() => true);
    down(",", "Comma");
    down(".", "Period");
    handler.mockClear();
    window.dispatchEvent(new Event("blur"));
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledWith(stop(-1));
    expect(handler).toHaveBeenCalledWith(stop(1));
    window.dispatchEvent(new Event("blur"));
    expect(handler).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it("releasing one step key leaves the other held", () => {
    const { w, handler } = host(() => true);
    down(",", "Comma");
    down(".", "Period");
    handler.mockClear();
    up(",", "Comma");
    expect(handler.mock.calls).toEqual([[stop(-1)]]);
    up(".", "Period");
    expect(handler.mock.calls).toEqual([[stop(-1)], [stop(1)]]);
    w.unmount();
  });

  it("keyup still releases a step while disabled", () => {
    let on = true;
    const { w, handler } = host(() => on);
    down(".", "Period");
    on = false;
    handler.mockClear();
    down("m", "KeyM");
    expect(handler).not.toHaveBeenCalled();
    up(".", "Period");
    expect(handler).toHaveBeenCalledWith(stop(1));
    w.unmount();
  });
});

describe("useKeyboard side buttons", () => {
  beforeEach(() => {
    localStorage.clear();
    loadSettings();
  });
  const press = (button: number, init: MouseEventInit = {}) => {
    const d = new MouseEvent("mousedown", { button, cancelable: true, ...init });
    window.dispatchEvent(d);
    window.dispatchEvent(new MouseEvent("mouseup", { button, ...init }));
    return d;
  };

  it("mouse 4 and 5 go back and forward by default, on release", () => {
    const { w, handler } = host(() => true);
    press(3);
    press(4);
    expect(handler.mock.calls).toEqual([
      [{ target: "app", action: { type: "back" } }],
      [{ target: "app", action: { type: "forward" } }],
    ]);
    w.unmount();
  });

  it("a side button runs whatever it is bound to, modifiers included", () => {
    settings.keybinds.mute = "ctrl+Mouse5";
    settings.keybinds.forward = null;
    const { w, handler } = host(() => true);
    press(4);
    expect(handler).not.toHaveBeenCalled();
    press(4, { ctrlKey: true });
    expect(handler).toHaveBeenCalledWith({ target: "viewer", action: { type: "toggleMute" } });
    w.unmount();
  });

  it("a step on a side button takes one frame and never stays held", () => {
    settings.keybinds.back = null;
    settings.keybinds.stepForward = "Mouse4";
    const { w, handler } = host(() => true);
    press(3);
    expect(handler.mock.calls).toEqual([
      [{ target: "viewer", action: { type: "stepStart", direction: 1 } }],
      [stop(1)],
    ]);
    w.unmount();
  });

  it("while disabled nothing runs, but the webview still never navigates", () => {
    const { w, handler } = host(() => false);
    expect(press(3).defaultPrevented).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    w.unmount();
  });

  it("an unbound side button and the other buttons do nothing", () => {
    settings.keybinds.back = null;
    const { w, handler } = host(() => true);
    press(3);
    expect(press(0).defaultPrevented).toBe(false);
    press(1);
    press(2);
    expect(handler).not.toHaveBeenCalled();
    w.unmount();
  });
});

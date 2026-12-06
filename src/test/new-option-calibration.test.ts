import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const source = readFileSync("extension/pocket-executor.js", "utf8");
const cleanupListeners: (() => void)[] = [];

afterEach(() => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  cleanupListeners.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.getElementById("orbit-avalon-cal-overlay")?.remove();
  document.getElementById("orbit-avalon-calibration-banner")?.remove();
});

function setup(calibration: object | null = null) {
  vi.useFakeTimers();
  document.body.innerHTML = '<button id="new">+ NOVA OPÇÃO</button><button id="wrong">ABAIXO</button>';
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 40, width: 100, height: 40, toJSON: () => ({}) });
  const win = Object.create(window) as Window & typeof globalThis;
  Object.defineProperties(win, {
    top: { value: win },
    innerWidth: { value: 1000, configurable: true },
    innerHeight: { value: 800, configurable: true },
    location: { value: new URL("https://trade.avalonbroker.com/traderoom") },
    getComputedStyle: { value: window.getComputedStyle.bind(window) },
    MutationObserver: { value: undefined },
  });
  const button = document.getElementById("new");
  const wrong = document.getElementById("wrong");
  if (!button || !wrong) throw new Error("Missing buttons");
  const clicks = vi.fn();
  const wrongClicks = vi.fn();
  button.addEventListener("click", clicks);
  wrong.addEventListener("click", wrongClicks);
  const hit = vi.fn(() => button);
  Object.defineProperty(document, "elementFromPoint", { value: hit, configurable: true });
  let listener: ((message: object, sender: object, reply: (value: unknown) => void) => boolean) | undefined;
  const saved = vi.fn((msg: { calibration?: object }, reply?: (value: object) => void) => reply?.({ ok: true }));
  runInNewContext(source, {
    window: win, document, HTMLElement, localStorage, Date,
    MouseEvent: function (type: string, opts: MouseEventInit) {
      return new MouseEvent(type, { bubbles: opts.bubbles ?? false, clientX: opts.clientX ?? 0, clientY: opts.clientY ?? 0 });
    },
    setInterval, clearInterval, setTimeout, clearTimeout,
    chrome: {
      storage: { local: { get: async () => ({ avalonNewOptionCalibration: calibration }) }, onChanged: { addListener: vi.fn() } },
      runtime: { sendMessage: saved, onMessage: { addListener: (fn: typeof listener) => { listener = fn; } } },
    },
  });
  if (!listener) throw new Error("Missing listener");
  return { listener, saved, clicks, wrongClicks, hit, win };
}

function result() {
  const box = document.createElement("div");
  box.textContent = "RESULTADO (L/P) +$8.92";
  document.body.appendChild(box);
  return box;
}

it("records Nova opção independently without forwarding the calibration click", async () => {
  const s = setup();
  await vi.advanceTimersByTimeAsync(0);
  s.listener({ type: "START_AVALON_NEW_OPTION_CALIBRATION" }, {}, vi.fn());
  const overlay = document.getElementById("orbit-avalon-cal-overlay");
  if (!overlay) throw new Error("Missing overlay");
  result();
  await vi.advanceTimersByTimeAsync(750);
  expect(s.clicks).not.toHaveBeenCalled();
  overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 930, clientY: 280 }));
  expect(s.saved).toHaveBeenCalledWith({ type: "SAVE_AVALON_NEW_OPTION_CALIBRATION", calibration: expect.objectContaining({ rx: 0.93, ry: 0.35, width: 1000, height: 800 }) }, expect.any(Function));
  expect(s.clicks).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(750);
  expect(s.hit).toHaveBeenCalledWith(930, 280);
  expect(s.clicks).toHaveBeenCalledTimes(1);
  expect(s.wrongClicks).not.toHaveBeenCalled();
});

it("captures calibration even when the broker blocks document clicks", async () => {
  const s = setup();
  const blocker = (event: Event) => event.stopImmediatePropagation();
  document.addEventListener("click", blocker, true);
  cleanupListeners.push(() => document.removeEventListener("click", blocker, true));
  await vi.advanceTimersByTimeAsync(0);
  s.listener({ type: "START_AVALON_NEW_OPTION_CALIBRATION" }, {}, vi.fn());
  const overlay = document.getElementById("orbit-avalon-cal-overlay");
  if (!overlay) throw new Error("Missing overlay");
  overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 930, clientY: 280 }));
  expect(s.saved).toHaveBeenCalledWith(expect.objectContaining({ type: "SAVE_AVALON_NEW_OPTION_CALIBRATION" }), expect.any(Function));
  document.removeEventListener("click", blocker, true);
  result();
  await vi.advanceTimersByTimeAsync(750);
  expect(s.clicks).toHaveBeenCalledTimes(1);
});

it("retries the newly calibrated point after a previous attempt at the wrong point", async () => {
  const s = setup({ rx: 0.93, ry: 0.50, width: 1000, height: 800 });
  s.hit.mockReturnValueOnce(document.getElementById("wrong") as HTMLElement);
  result();
  await vi.advanceTimersByTimeAsync(750);
  expect(s.wrongClicks).toHaveBeenCalledTimes(1);
  s.listener({ type: "START_AVALON_NEW_OPTION_CALIBRATION" }, {}, vi.fn());
  const overlay = document.getElementById("orbit-avalon-cal-overlay");
  if (!overlay) throw new Error("Missing overlay");
  overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 930, clientY: 280 }));
  await vi.advanceTimersByTimeAsync(1500);
  expect(s.clicks).toHaveBeenCalledTimes(1);
  expect(s.wrongClicks).toHaveBeenCalledTimes(1);
});

it("uses the saved point once per visible result, never before the box appears", async () => {
  const s = setup({ rx: 0.93, ry: 0.35, width: 1000, height: 800 });
  await vi.advanceTimersByTimeAsync(1500);
  expect(s.clicks).not.toHaveBeenCalled();
  const box = result();
  await vi.advanceTimersByTimeAsync(2250);
  expect(s.hit).toHaveBeenCalledWith(930, 280);
  expect(s.clicks).toHaveBeenCalledTimes(1);
  box.remove();
  await vi.advanceTimersByTimeAsync(750);
  result();
  await vi.advanceTimersByTimeAsync(750);
  expect(s.clicks).toHaveBeenCalledTimes(2);
});

it("does not guess another position after the viewport changes", async () => {
  const s = setup({ rx: 0.93, ry: 0.35, width: 1000, height: 800 });
  Object.defineProperty(s.win, "innerWidth", { value: 1200 });
  result();
  await vi.advanceTimersByTimeAsync(1500);
  expect(s.clicks).not.toHaveBeenCalled();
  expect(s.wrongClicks).not.toHaveBeenCalled();
  expect(s.hit).not.toHaveBeenCalled();
});

it("does not release or execute a point that failed to save", async () => {
  const s = setup();
  s.saved.mockImplementation((_msg, reply) => reply?.({ ok: false }));
  await vi.advanceTimersByTimeAsync(0);
  s.listener({ type: "START_AVALON_NEW_OPTION_CALIBRATION" }, {}, vi.fn());
  const overlay = document.getElementById("orbit-avalon-cal-overlay");
  if (!overlay) throw new Error("Missing overlay");
  overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 930, clientY: 280 }));
  result();
  await vi.advanceTimersByTimeAsync(750);
  expect(s.clicks).not.toHaveBeenCalled();
  expect(s.hit).not.toHaveBeenCalled();
  s.saved.mockImplementation((_msg, reply) => reply?.({ ok: true }));
  overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 930, clientY: 280 }));
  await vi.advanceTimersByTimeAsync(750);
  expect(s.clicks).toHaveBeenCalledTimes(1);
});

it("releases click interception when calibration is cancelled", async () => {
  const s = setup();
  await vi.advanceTimersByTimeAsync(0);
  s.listener({ type: "START_AVALON_NEW_OPTION_CALIBRATION" }, {}, vi.fn());
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  document.getElementById("new")?.click();
  expect(s.clicks).toHaveBeenCalledTimes(1);
  expect(s.saved).not.toHaveBeenCalled();
});
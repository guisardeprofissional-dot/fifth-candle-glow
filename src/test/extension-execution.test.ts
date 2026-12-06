import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const executor = readFileSync("extension/pocket-executor.js", "utf8");
const background = readFileSync("extension/background.js", "utf8");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  Reflect.deleteProperty(window, "__orbitPocketExecutorLoaded");
});

describe("Pocket Option executor", () => {
  function setup() {
    vi.useFakeTimers();
    document.body.innerHTML = '<header>QT Demo</header><div class="balance-info-block__balance">1000.00</div><button class="btn-call">BUY</button><button class="btn-put">SELL</button>';
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 100, height: 40, x: 0, y: 0, top: 0, left: 0, bottom: 40, right: 100, toJSON: () => ({}) });
    let listener: ((message: object, sender: object, reply: (value: unknown) => void) => boolean) | undefined;
    runInNewContext(executor, {
      window, localStorage,
      document, HTMLElement,
      MouseEvent: function (type: string, options: MouseEventInit) {
        return new MouseEvent(type, { bubbles: options.bubbles ?? false, cancelable: options.cancelable ?? false });
      },
      setInterval, clearInterval,
      chrome: { runtime: { onMessage: { addListener: (fn: typeof listener) => { listener = fn; } } } },
    });
    if (!listener) throw new Error("Executor listener missing");
    return listener;
  }

  it.each([['COMPRA', '.btn-call', '.btn-put'], ['VENDA', '.btn-put', '.btn-call']])("confirms %s only after broker debit and clicks once", async (direction, target, opposite) => {
    const listener = setup();
    const button = document.querySelector(target ?? "");
    const balance = document.querySelector('.balance-info-block__balance');
    const other = document.querySelector(opposite ?? "");
    if (!button || !balance || !other) throw new Error("Missing fixture");
    const clicks = vi.fn(() => { balance.textContent = "999.00"; });
    const otherClicks = vi.fn();
    button.addEventListener("click", clicks);
    other.addEventListener("click", otherClicks);
    const reply = vi.fn();
    expect(listener({ type: 'EXECUTE_POCKET_TRADE', direction, onlyDemo: true }, {}, reply)).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true, balanceBefore: 1000 }));
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(otherClicks).not.toHaveBeenCalled();
  });

  it("does not report an accepted order when click leaves balance unchanged", async () => {
    const listener = setup();
    const reply = vi.fn();
    listener({ type: 'EXECUTE_POCKET_TRADE', direction: 'VENDA', onlyDemo: true }, {}, reply);
    await vi.advanceTimersByTimeAsync(2000);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it("clicks Nova opção once after each finished Avalon result", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<header>Conta Demo</header><button class="btn-call">COMPRAR</button><button class="btn-put">VENDER</button><button id="new-option">+ NOVA OPÇÃO</button>';
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 100, height: 40, x: 0, y: 0, top: 0, left: 0, bottom: 40, right: 100, toJSON: () => ({}) });
    const avalonWindow = Object.create(window) as Window & typeof globalThis;
    Object.defineProperties(avalonWindow, {
      top: { value: avalonWindow },
      location: { value: new URL('https://trade.avalonbroker.com/traderoom') },
      getComputedStyle: { value: window.getComputedStyle.bind(window) },
    });
    runInNewContext(executor, {
      window: avalonWindow, localStorage,
      document, HTMLElement,
      MouseEvent: function (type: string, options: MouseEventInit) {
        return new MouseEvent(type, { bubbles: options.bubbles ?? false, cancelable: options.cancelable ?? false });
      },
      setInterval, clearInterval,
      chrome: { runtime: { onMessage: { addListener: vi.fn() } } },
    });
    const newOption = document.querySelector('#new-option');
    if (!newOption) throw new Error('Nova opção fixture missing');
    const clicks = vi.fn();
    newOption.addEventListener('click', clicks);

    await vi.advanceTimersByTimeAsync(800);
    expect(clicks).not.toHaveBeenCalled();

    // Result label and a value elsewhere on the page are not the result box.
    const label = document.createElement('div');
    label.textContent = 'RESULTADO (L/P)';
    const balance = document.createElement('div');
    balance.textContent = 'Saldo +$100.00 '.repeat(6);
    document.body.append(label, balance);
    await vi.advanceTimersByTimeAsync(800);
    expect(clicks).not.toHaveBeenCalled();
    label.remove(); balance.remove();

    const result = document.createElement('div');
    result.className = 'result-panel';
    result.textContent = 'RESULTADO (L/P) +$8.91';
    document.body.appendChild(result);
    await vi.advanceTimersByTimeAsync(800);
    expect(clicks).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(clicks).toHaveBeenCalledTimes(1);

    result.remove();
    await vi.advanceTimersByTimeAsync(800);
    const nextResult = document.createElement('div');
    nextResult.className = 'result-panel';
    nextResult.textContent = 'RESULTADO (L/P) -$10.00';
    document.body.appendChild(nextResult);
    await vi.advanceTimersByTimeAsync(800);
    expect(clicks).toHaveBeenCalledTimes(2);
  });
});

describe("MV3 scheduling", () => {
  it("cancels an execution already waiting for the candle turn", async () => {
    vi.useFakeTimers();
    const state: Record<string, unknown> = {};
    let listener: ((message: object, sender: object, reply: (value: unknown) => void) => boolean) | undefined;
    let alarmListener: ((alarm: { name: string }) => Promise<void>) | undefined;
    const sendTrade = vi.fn(async () => ({ ok: true }));
    runInNewContext(background, {
      Date, setTimeout, clearTimeout,
      chrome: {
        storage: { local: { get: async () => ({ ...state }), set: async (patch: object) => Object.assign(state, patch) } },
        tabs: { query: async (query: { url?: string[] }) => query.url ? [{ id: 1, url: 'https://pocketoption.com/demo', active: true }] : [], sendMessage: sendTrade },
        alarms: { clear: async () => true, create: vi.fn(), onAlarm: { addListener: (fn: typeof alarmListener) => { alarmListener = fn; } } },
        runtime: { onConnect: { addListener: vi.fn() }, onInstalled: { addListener: vi.fn() }, onMessage: { addListener: (fn: typeof listener) => { listener = fn; } } },
      },
    });
    if (!listener || !alarmListener) throw new Error('Listeners missing');
    listener({ type: 'ORBIT_IDEAL_SIGNAL', payload: { sinal: 'VENDA', candleKey: 'cancel-wait', broker: 'POCKET_OPTION', horarioEntrada: '18:00:00', executeAtMs: Date.now() + 10000 } }, {}, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    const waking = alarmListener({ name: 'ORBIT_EXECUTE_CANDLE' });
    await vi.advanceTimersByTimeAsync(1000);
    listener({ type: 'CANCEL_SCHEDULED_SIGNAL' }, {}, vi.fn());
    await vi.advanceTimersByTimeAsync(10000);
    await waking;
    expect(sendTrade).not.toHaveBeenCalled();
    expect(state['pendingSignal']).toBe(null);
  });

  it("persists even a one-second entry with an alarm and acknowledges the schedule", async () => {
    vi.useFakeTimers();
    const state: Record<string, unknown> = {};
    let listener: ((message: object, sender: object, reply: (value: unknown) => void) => boolean) | undefined;
    const createAlarm = vi.fn();
    runInNewContext(background, {
      Date, setTimeout, clearTimeout,
      chrome: {
        storage: { local: { get: async () => ({ ...state }), set: async (patch: object) => Object.assign(state, patch) } },
        tabs: { query: async () => [], sendMessage: async () => ({ ok: true }) },
        alarms: { clear: async () => true, create: createAlarm, onAlarm: { addListener: vi.fn() } },
        runtime: { onConnect: { addListener: vi.fn() }, onInstalled: { addListener: vi.fn() }, onMessage: { addListener: (fn: typeof listener) => { listener = fn; } } },
      },
    });
    if (!listener) throw new Error("Background listener missing");
    const executeAtMs = Date.now() + 1000;
    const reply = vi.fn();
    expect(listener({ type: 'ORBIT_IDEAL_SIGNAL', payload: { sinal: 'VENDA', candleKey: 'v5', horarioEntrada: '18:00:00', executeAtMs } }, {}, reply)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(createAlarm).toHaveBeenCalledWith('ORBIT_EXECUTE_CANDLE', { when: executeAtMs });
    expect(state['pendingSignal']).toEqual(expect.objectContaining({ sinal: 'VENDA', executeAtMs }));
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    const cancel = vi.fn();
    listener({ type: 'CANCEL_SCHEDULED_SIGNAL' }, {}, cancel);
    await vi.advanceTimersByTimeAsync(1000);
    expect(state['pendingSignal']).toBe(null);
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });
});
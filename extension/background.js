const DEFAULT_SETTINGS = {
  enabled: true,
  onlyDemo: true,
  allowSimulation: false,
  avalonDemoConfirmed: false,
  focusCanvasTab: true,
  avalonCalibration: null,
  avalonNewOptionCalibration: null,
  minPayout: 70,
  lastExecutedCandleKey: "",
  pendingSignal: null,
  pendingResultChecks: [],
  lastOrbitBridgeAt: 0,
  lastStatusText:
    "Extensão v1.5.7 pronta. Abra o Orbit Trader e a Pocket Option ou Avalon Broker.",
  lastStatusAt: "",
};

const POCKET_TAB_URLS = [
  "https://*.pocketoption.com/*",
  "https://pocketoption.com/*",
  "https://*.po.trade/*",
  "https://po.trade/*",
];

const AVALON_TAB_URLS = [
  "https://*.avalonbroker.com/*",
  "https://avalonbroker.com/*",
];

const ALL_BROKER_TAB_URLS = [...POCKET_TAB_URLS, ...AVALON_TAB_URLS];

function resolveBrokerUrls(broker) {
  if (broker === "AVALON") return AVALON_TAB_URLS;
  if (broker === "POCKET_OPTION") return POCKET_TAB_URLS;
  return ALL_BROKER_TAB_URLS;
}

function getBrokerDisplayName(broker) {
  return broker === "AVALON" ? "Avalon Broker" : "Pocket Option";
}

const ALARM_NAME = "ORBIT_EXECUTE_CANDLE";
const RESULT_ALARM_NAME = "ORBIT_CHECK_RESULT";
let scheduledTimerId = null;
let scheduledCandleKey = "";
let executionInFlightKey = "";
let executionGeneration = 0;
function getBrokerKey(broker) { return broker === "AVALON" ? "AVALON" : "POCKET_OPTION"; }

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    pendingResultChecks: Array.isArray(stored.pendingResultChecks)
      ? stored.pendingResultChecks
      : [],
  };
}

async function notifyOrbitTabs(message) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (
        tab.id &&
        tab.url &&
        !tab.url.includes("pocketoption.com") &&
        !tab.url.includes("po.trade") &&
        !tab.url.includes("avalonbroker.com")
      ) {
        chrome.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch {
    // Ignore tab notification errors
  }
}

async function saveStatus(lastStatusText, extra = {}) {
  const payload = {
    lastStatusText,
    lastStatusAt: new Date().toLocaleTimeString("pt-BR"),
    ...extra,
  };
  await chrome.storage.local.set(payload);

  await notifyOrbitTabs({
    type: "ORBIT_EXTENSION_STATUS_UPDATE",
    statusText: lastStatusText,
    statusAt: payload.lastStatusAt,
  });

  return payload;
}

async function sendTradeToTabWithAutoInject(tabId, message, frameId = 0) {
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["pocket-executor.js"],
    });
    return await chrome.tabs.sendMessage(tabId, message, { frameId });
  }
}

async function tryExecuteInSubframes(tabId, tradePayload, parentResponse) {
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => ({
        isTop: window === window.top,
        w: window.innerWidth,
        h: window.innerHeight,
        canvases: document.querySelectorAll("canvas").length,
      }),
    });

    const subframes = (frames || [])
      .filter(
        (f) =>
          f &&
          f.frameId > 0 &&
          f.result &&
          !f.result.isTop &&
          f.result.w >= 300 &&
          f.result.h >= 200
      )
      .sort(
        (a, b) =>
          b.result.canvases - a.result.canvases ||
          b.result.w * b.result.h - a.result.w * a.result.h
      );

    for (const sf of subframes) {
      const subPayload = { ...tradePayload };
      if (
        parentResponse?.needsIframeDispatch &&
        typeof parentResponse.ix === "number" &&
        typeof parentResponse.iy === "number"
      ) {
        subPayload.directCoords = {
          rx: parentResponse.ix / Math.max(1, sf.result.w),
          ry: parentResponse.iy / Math.max(1, sf.result.h),
        };
      }
      const res = await sendTradeToTabWithAutoInject(
        tabId,
        subPayload,
        sf.frameId
      );
      if (res && res.ok) {
        return res;
      }
    }
  } catch {
    // Subframe inspection unavailable
  }
  return null;
}

async function scheduleNextResultAlarm(checks) {
  try {
    await chrome.alarms.clear(RESULT_ALARM_NAME);
  } catch {
    // Ignore
  }
  const upcoming = checks
    .filter((c) => typeof c.expirationAtMs === "number")
    .sort((a, b) => a.expirationAtMs - b.expirationAtMs);
  if (!upcoming.length) return;

  const when = Math.max(Date.now() + 1000, upcoming[0].expirationAtMs + 2500);
  await chrome.alarms.create(RESULT_ALARM_NAME, { when });
}

async function scheduleResultVerification(signal, tabId, balanceBefore) {
  if (
    typeof signal.expirationAtMs !== "number" ||
    signal.expirationAtMs <= Date.now()
  ) {
    return;
  }

  let postEntryBalance = null;
  if (typeof balanceBefore === "number") {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const balRes = await chrome.tabs.sendMessage(tabId, {
        type: "READ_POCKET_BALANCE",
      });
      if (typeof balRes?.balance === "number") {
        postEntryBalance = balRes.balance;
      }
    } catch {
      // Ignore post-entry balance read failure
    }
  }

  const settings = await getSettings();
  const nowMs = Date.now();
  const existingChecks = settings.pendingResultChecks
    .filter((c) => c && c.candleKey && c.candleKey !== signal.candleKey)
    .map((c) =>
      typeof c.expirationAtMs === "number" && c.expirationAtMs > nowMs
        ? { ...c, hasOverlappingTrade: true }
        : c
    );

  const hasExistingActive = existingChecks.some(
    (c) => typeof c.expirationAtMs === "number" && c.expirationAtMs > nowMs
  );

  const newCheck = {
    candleKey: signal.candleKey,
    broker: signal.broker || "POCKET_OPTION",
    direction: signal.sinal,
    horarioEntrada: signal.horarioEntrada,
    balanceBefore,
    postEntryBalance,
    expirationAtMs: signal.expirationAtMs,
    hasOverlappingTrade: hasExistingActive,
  };

  const nextChecks = [newCheck, ...existingChecks].slice(0, 6);
  await chrome.storage.local.set({ pendingResultChecks: nextChecks });
  await scheduleNextResultAlarm(nextChecks);
}

async function executeTradeOnBroker(signal, options = {}) {
  const generation = executionGeneration;
  const settings = await getSettings();
  const isManualTest = Boolean(options.isManualTest);
  const isConfirmedSimulation = Boolean(
    signal.isSimulation && signal.confirmedByUser
  );
  const targetBroker =
    signal.broker === "AVALON"
      ? "AVALON"
      : signal.broker === "POCKET_OPTION"
      ? "POCKET_OPTION"
      : undefined;
  const brokerUrls = resolveBrokerUrls(targetBroker);
  const brokerName = targetBroker
    ? getBrokerDisplayName(targetBroker)
    : "Corretora";

  if (!settings.enabled && !isManualTest) {
    const status = await saveStatus(
      "Sinal ignorado: auto-execução pausada na extensão.",
      { pendingSignal: null }
    );
    return { ok: false, statusText: status.lastStatusText };
  }

  if (
    signal.isSimulation &&
    !settings.allowSimulation &&
    !isManualTest &&
    !isConfirmedSimulation
  ) {
    const status = await saveStatus(
      "Simulação pronta: clique em 'COMPRAR/VENDER' no painel para agendar o clique na virada.",
      { pendingSignal: null }
    );
    return { ok: false, statusText: status.lastStatusText };
  }

  if (!isManualTest) {
    if (
      settings.lastExecutedCandleKey === signal.candleKey ||
      executionInFlightKey === signal.candleKey
    ) {
      const status = await saveStatus(
        `Trava anti-duplicação: vela ${signal.horarioEntrada} já executada.`,
        { pendingSignal: null }
      );
      return { ok: false, statusText: status.lastStatusText };
    }
    executionInFlightKey = signal.candleKey;
  }

  // Exact timing guard so click fires precisely at executeAtMs (0s on turn or 1s before)
  if (!isManualTest && !signal.executeNow && typeof signal.executeAtMs === "number") {
    const rawRemaining = signal.executeAtMs - Date.now();
    const isAvalonScheduled =
      getBrokerKey(signal.broker) === "AVALON" && settings.focusCanvasTab;
    const focusLeadMs = isAvalonScheduled ? 160 : 0;
    const waitMs = Math.max(0, rawRemaining - focusLeadMs);
    if (waitMs > 120 && rawRemaining <= 20000) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  let previousTabId = null;
  let temporarilyFocusedAvalon = false;

  try {
    const brokerTabs = await chrome.tabs.query({ url: brokerUrls });

    if (!brokerTabs.length || !brokerTabs[0].id) {
      const status = await saveStatus(
        `Nenhuma aba da ${brokerName} aberta para executar o clique.`,
        { pendingSignal: null }
      );
      return { ok: false, statusText: status.lastStatusText };
    }

    const targetTab =
      brokerTabs.find((t) => t.active) ||
      brokerTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];

    const isAvalonTab =
      targetBroker === "AVALON" ||
      (targetTab.url && /avalonbroker\.com/i.test(targetTab.url));

    // Background WebGL/Canvas tabs in Chrome pause rAF & throttle timers to 1000ms+.
    // Briefly bring Avalon tab forward for ~180ms when needed, then return to user's tab.
    if (isAvalonTab && settings.focusCanvasTab && !targetTab.active && targetTab.windowId) {
      try {
        const activeTabs = await chrome.tabs.query({
          active: true,
          windowId: targetTab.windowId,
        });
        if (activeTabs.length && activeTabs[0].id && activeTabs[0].id !== targetTab.id) {
          previousTabId = activeTabs[0].id;
        }
        await chrome.tabs.update(targetTab.id, { active: true });
        temporarilyFocusedAvalon = true;
        await new Promise((r) => setTimeout(r, 170));
      } catch {
        // Proceed even if focus switch was skipped
      }
    }

    if (!isManualTest) {
      const latest = await getSettings();
      if (generation !== executionGeneration || !latest.enabled) return { ok: false, statusText: "Entrada cancelada." };
    }
    const enforceOnlyDemo = isManualTest || signal.isSimulation ? true : settings.onlyDemo;
    const effectiveMinPayout =
      isManualTest || signal.isSimulation ? 0 : settings.minPayout;

    const tradePayload = {
      type: "EXECUTE_POCKET_TRADE",
      direction: signal.sinal,
      candleKey: signal.candleKey,
      horarioEntrada: signal.horarioEntrada,
      onlyDemo: enforceOnlyDemo,
      avalonDemoConfirmed: Boolean(settings.avalonDemoConfirmed),
      avalonCalibration: settings.avalonCalibration,
      minPayout: effectiveMinPayout,
    };

    let response = await sendTradeToTabWithAutoInject(
      targetTab.id,
      tradePayload,
      0
    );

    if (
      (!response || !response.ok) &&
      (response?.needsIframeDispatch || response?.needsCalibration)
    ) {
      const subRes = await tryExecuteInSubframes(
        targetTab.id,
        tradePayload,
        response
      );
      if (subRes && subRes.ok) {
        response = subRes;
      }
    }

    if (temporarilyFocusedAvalon && previousTabId) {
      await new Promise((r) => setTimeout(r, 130));
      chrome.tabs.update(previousTabId, { active: true }).catch(() => {});
    }

    if (response && response.ok) {
      const execDelayMs =
        typeof signal.executeAtMs === "number"
          ? Math.max(0, Date.now() - signal.executeAtMs)
          : 0;
      const respBrokerLabel = response.brokerLabel || brokerName;

      const msg = isManualTest
        ? `Teste OK: clicou em ${signal.sinal} na ${respBrokerLabel} [${response.accountType || "Demo"}]`
        : `Executado ${signal.sinal} (${signal.horarioEntrada}) na ${respBrokerLabel} [${response.accountType || "Conta"}]`;

      await saveStatus(msg, {
        pendingSignal: null,
        ...(isManualTest ? {} : { lastExecutedCandleKey: signal.candleKey }),
      });

      if (!isManualTest) {
        await notifyOrbitTabs({
          type: "ORBIT_EXTENSION_TRADE_EXECUTED",
          candleKey: signal.candleKey,
          sinal: signal.sinal,
          horarioEntrada: signal.horarioEntrada,
          atrasoExecucaoMs: execDelayMs,
          precoEfetivoEntrada: response.effectivePrice || undefined,
          broker: response.broker || targetBroker || "POCKET_OPTION",
        });
        void scheduleResultVerification(
          {
            ...signal,
            broker: response.broker || targetBroker || "POCKET_OPTION",
          },
          targetTab.id,
          response.balanceBefore
        );
      }

      return { ok: true, statusText: msg };
    }

    const errMsg =
      response?.error || `Não foi possível clicar no botão da ${brokerName}.`;
    await saveStatus(errMsg, { pendingSignal: null });
    return {
      ok: false,
      needsCalibration: Boolean(response?.needsCalibration),
      statusText: errMsg,
    };
  } catch {
    if (temporarilyFocusedAvalon && previousTabId) {
      chrome.tabs.update(previousTabId, { active: true }).catch(() => {});
    }
    const errMsg = `Não foi possível conectar na aba da ${brokerName}. Verifique se o gráfico está aberto e recarregue (F5).`;
    await saveStatus(errMsg, { pendingSignal: null });
    return { ok: false, statusText: errMsg };
  } finally {
    if (!isManualTest && executionInFlightKey === signal.candleKey) {
      executionInFlightKey = "";
    }
  }
}

async function startAvalonCalibrationFlow(newOption = false) {
  const avalonTabs = await chrome.tabs.query({ url: AVALON_TAB_URLS });
  if (!avalonTabs.length || !avalonTabs[0].id) {
    const status = await saveStatus(
      "Abra a aba da Avalon Broker (trade.avalonbroker.com/traderoom) antes de calibrar."
    );
    return { ok: false, statusText: status.lastStatusText };
  }

  const targetTab = avalonTabs.find((t) => t.active) || avalonTabs[0];
  try {
    await chrome.tabs.update(targetTab.id, { active: true });
    await sendTradeToTabWithAutoInject(
      targetTab.id,
      { type: newOption ? "START_AVALON_NEW_OPTION_CALIBRATION" : "START_AVALON_CALIBRATION" },
      0
    );
    const status = await saveStatus(
      newOption
        ? "Calibração aberta: quando Nova opção estiver disponível, clique no centro do botão para gravar a posição."
        : "Calibração aberta na aba da Avalon: clique 1x em COMPRAR (Acima) e 1x em VENDER (Abaixo)."
    );
    return { ok: true, statusText: status.lastStatusText };
  } catch {
    const status = await saveStatus(
      "Recarregue a aba da Avalon (F5) e clique em Calibrar novamente."
    );
    return { ok: false, statusText: status.lastStatusText };
  }
}

async function clearScheduledExecution() {
  if (scheduledTimerId !== null) {
    clearTimeout(scheduledTimerId);
    scheduledTimerId = null;
  }
  try {
    await chrome.alarms.clear(ALARM_NAME);
  } catch {
    // Ignore alarm clear issues
  }
}

async function checkPendingSignalDue() {
  const settings = await getSettings();
  const pending = settings.pendingSignal;
  if (!pending || (pending.sinal !== "COMPRA" && pending.sinal !== "VENDA")) {
    return;
  }
  if (settings.lastExecutedCandleKey === pending.candleKey) {
    await chrome.storage.local.set({ pendingSignal: null });
    return;
  }

  const remainingMs = (pending.executeAtMs || 0) - Date.now();
  if (remainingMs <= 12000) {
    await clearScheduledExecution();
    scheduledCandleKey = pending.candleKey;
    await executeTradeOnBroker(pending);
  }
}

async function scheduleSignalForCandleTurn(sig) {
  if (executionInFlightKey === sig.candleKey) return { ok: false, statusText: "Entrada já em execução; repetição bloqueada." };
  const settings = await getSettings();
  const isConfirmedSimulation = Boolean(sig.isSimulation && sig.confirmedByUser);

  if (!settings.enabled) {
    const status = await saveStatus(
      "Sinal ignorado: auto-execução pausada na extensão."
    );
    return { ok: false, statusText: status.lastStatusText };
  }

  if (sig.isSimulation && !settings.allowSimulation && !isConfirmedSimulation) {
    const status = await saveStatus(
      "Simulação pronta: clique em 'COMPRAR/VENDER' no painel para agendar o clique."
    );
    return { ok: false, statusText: status.lastStatusText };
  }

  if (settings.lastExecutedCandleKey === sig.candleKey) {
    const status = await saveStatus(
      `Trava anti-duplicação: vela ${sig.horarioEntrada} já executada.`
    );
    return { ok: false, statusText: status.lastStatusText };
  }

  await clearScheduledExecution();
  scheduledCandleKey = sig.candleKey;

  const now = Date.now();
  const targetMs =
    typeof sig.executeAtMs === "number" && sig.executeAtMs > now
      ? sig.executeAtMs
      : now;
  const delayMs = Math.max(0, targetMs - now);

  if (delayMs <= 250 || sig.executeNow) {
    return await executeTradeOnBroker(sig);
  }

  await chrome.storage.local.set({
    pendingSignal: { ...sig, executeAtMs: targetMs },
  });

  const remainingSec = Math.ceil(delayMs / 1000);
  const brokerName = getBrokerDisplayName(sig.broker);
  const status = await saveStatus(
    `Agendado ${sig.sinal} (${brokerName}) às ${sig.horarioEntrada} (em ${remainingSec}s).`
  );

  // Use both in-memory timer (kept alive by orbit-bridge port) and alarm backup
  const wakeAtMs = Math.max(now + 1000, targetMs - 8000);
  await chrome.alarms.create(ALARM_NAME, { when: wakeAtMs });

  scheduledTimerId = setTimeout(() => {
    scheduledTimerId = null;
    if (scheduledCandleKey === sig.candleKey) {
      executeTradeOnBroker(sig);
    }
  }, delayMs);

  return { ok: true, statusText: status.lastStatusText };
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "orbit-keepalive") return;
  void chrome.storage.local.set({ lastOrbitBridgeAt: Date.now() });
  port.onMessage.addListener((msg) => {
    if (msg && msg.type === "KEEPALIVE_PING") {
      void chrome.storage.local.set({ lastOrbitBridgeAt: Date.now() });
      void checkPendingSignalDue();
    }
  });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    const settings = await getSettings();
    const pending = settings.pendingSignal;
    if (!pending || (pending.sinal !== "COMPRA" && pending.sinal !== "VENDA")) {
      return;
    }

    const remainingMs = Math.max(0, (pending.executeAtMs || 0) - Date.now());
    if (remainingMs <= 20000) {
      await clearScheduledExecution();
      scheduledCandleKey = pending.candleKey;
      await executeTradeOnBroker(pending);
    } else {
      scheduledCandleKey = pending.candleKey;
      if (scheduledTimerId !== null) {
        clearTimeout(scheduledTimerId);
      }
      scheduledTimerId = setTimeout(() => {
        scheduledTimerId = null;
        if (scheduledCandleKey === pending.candleKey) {
          executeTradeOnBroker(pending);
        }
      }, remainingMs);
    }
    return;
  }

  if (alarm.name === RESULT_ALARM_NAME) {
    const settings = await getSettings();
    const checks = settings.pendingResultChecks || [];
    if (!checks.length) return;

    const nowMs = Date.now();
    const dueChecks = checks.filter(
      (c) => typeof c.expirationAtMs === "number" && nowMs >= c.expirationAtMs
    );
    const remainingChecks = checks.filter(
      (c) => typeof c.expirationAtMs === "number" && nowMs < c.expirationAtMs
    );

    await chrome.storage.local.set({ pendingResultChecks: remainingChecks });
    await scheduleNextResultAlarm(remainingChecks);

    if (!dueChecks.length) return;

    for (const check of dueChecks) {
      const targetUrls = resolveBrokerUrls(check.broker);
      const brokerTabs = await chrome.tabs.query({ url: targetUrls });
      if (!brokerTabs.length || !brokerTabs[0].id) continue;
      const targetTab = brokerTabs.find((t) => t.active) || brokerTabs[0];

      try {
        if (check.hasOverlappingTrade) {
          const quoteRes = await sendTradeToTabWithAutoInject(targetTab.id, {
            type: "READ_POCKET_QUOTE",
          });
          if (quoteRes?.price) {
            await saveStatus(
              `Vencimento atingido (${check.horarioEntrada}): cotação final ${quoteRes.price} — validando no painel.`
            );
          }
          continue;
        }

        const res = await sendTradeToTabWithAutoInject(targetTab.id, {
          type: "CHECK_POCKET_TRADE_RESULT",
          direction: check.direction,
          balanceBefore: check.balanceBefore,
          postEntryBalance: check.postEntryBalance,
        });

        if (
          res &&
          res.ok &&
          (res.resultado === "WIN" ||
            res.resultado === "LOSS" ||
            res.resultado === "EMPATE")
        ) {
          const outcomeLabel =
            res.resultado === "WIN"
              ? "ACERTO (WIN)"
              : res.resultado === "LOSS"
              ? "PERDA (LOSS)"
              : "EMPATE";
          await saveStatus(
            `Resultado registrado (${check.horarioEntrada}): ${outcomeLabel}${res.candleColor ? ` · Vela ${res.candleColor}` : ""}`
          );
          await notifyOrbitTabs({
            type: "ORBIT_EXTENSION_TRADE_RESULT",
            candleKey: check.candleKey,
            resultado: res.resultado,
            candleColor: res.candleColor,
            precoFinal: res.finalPrice || undefined,
          });
        }
      } catch {
        // Visual live-stream check in App.tsx handles fallback if active
      }
    }
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  await chrome.storage.local.set({ ...DEFAULT_SETTINGS, ...existing });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "GET_EXTENSION_STATE") {
    if (message.fromOrbitBridge) {
      void chrome.storage.local.set({ lastOrbitBridgeAt: Date.now() });
    }
    getSettings().then((state) => sendResponse(state));
    return true;
  }

  if (message.type === "UPDATE_EXTENSION_SETTINGS") {
    const next = {};
    if (typeof message.enabled === "boolean") next.enabled = message.enabled;
    if (typeof message.onlyDemo === "boolean") next.onlyDemo = message.onlyDemo;
    if (typeof message.allowSimulation === "boolean") {
      next.allowSimulation = message.allowSimulation;
    }
    if (typeof message.avalonDemoConfirmed === "boolean") {
      next.avalonDemoConfirmed = message.avalonDemoConfirmed;
    }
    if (typeof message.focusCanvasTab === "boolean") {
      next.focusCanvasTab = message.focusCanvasTab;
    }
    if (typeof message.minPayout === "number" && Number.isFinite(message.minPayout)) {
      next.minPayout = Math.max(0, Math.min(99, Math.round(message.minPayout)));
    }
    chrome.storage.local.set(next).then(async () => {
      const updated = await getSettings();
      sendResponse(updated);
    });
    return true;
  }

  if (message.type === "SAVE_AVALON_CALIBRATION" && message.calibration) {
    chrome.storage.local
      .set({ avalonCalibration: message.calibration })
      .then(() =>
        saveStatus(
          "Botões da Avalon calibrados com sucesso! Use os botões Testar COMPRA / VENDA."
        )
      )
      .then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "START_AVALON_CALIBRATION") {
    startAvalonCalibrationFlow().then((res) => sendResponse(res));
    return true;
  }

  if (message.type === "START_AVALON_NEW_OPTION_CALIBRATION") {
    startAvalonCalibrationFlow(true).then(sendResponse);
    return true;
  }

  if (message.type === "SAVE_AVALON_NEW_OPTION_CALIBRATION") {
    const cal = message.calibration;
    if (!cal || !Number.isFinite(cal.rx) || !Number.isFinite(cal.ry) ||
        cal.rx < 0 || cal.rx > 1 || cal.ry < 0 || cal.ry > 1 ||
        !Number.isFinite(cal.width) || !Number.isFinite(cal.height) || cal.width <= 0 || cal.height <= 0) {
      sendResponse({ ok: false });
      return false;
    }
    chrome.storage.local.set({ avalonNewOptionCalibration: cal })
      .then(() => saveStatus("Nova opção calibrada! O clique aguarda a caixinha de resultado. Mantenha o tamanho e o zoom da tela."))
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "CANCEL_SCHEDULED_SIGNAL") {
    executionGeneration += 1;
    scheduledCandleKey = "";
    clearScheduledExecution()
      .then(() =>
        saveStatus("Agendamento cancelado pelo usuário.", { pendingSignal: null })
      )
      .then((status) =>
        sendResponse({ ok: true, statusText: status.lastStatusText })
      );
    return true;
  }

  if (message.type === "TEST_EXTENSION_CLICK") {
    const direction = message.direction === "VENDA" ? "VENDA" : "COMPRA";
    const broker =
      message.broker === "AVALON" || message.broker === "POCKET_OPTION"
        ? message.broker
        : undefined;
    executeTradeOnBroker(
      {
        sinal: direction,
        candleKey: `test-${Date.now()}`,
        horarioEntrada: "TESTE",
        isSimulation: true,
        broker,
      },
      { isManualTest: true }
    ).then((res) => sendResponse(res));
    return true;
  }

  if (message.type === "ORBIT_IDEAL_SIGNAL") {
    const sig = message.payload;
    if (
      !sig ||
      (sig.sinal !== "COMPRA" && sig.sinal !== "VENDA") ||
      typeof sig.candleKey !== "string"
    ) {
      sendResponse({ ok: false, statusText: "Sinal inválido." });
      return false;
    }

    scheduleSignalForCandleTurn(sig)
      .then((res) => sendResponse(res))
      .catch(() =>
        sendResponse({
          ok: false,
          statusText: "Erro ao agendar sinal na extensão.",
        })
      );
    return true;
  }

  return false;
});

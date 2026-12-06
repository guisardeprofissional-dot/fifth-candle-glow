document.addEventListener("DOMContentLoaded", () => {
  const version = document.getElementById("extension-version");
  if (version) version.textContent = `v${chrome.runtime.getManifest().version} · Pocket Option & Avalon Broker (DOM/Canvas)`;
  const elEnabled = document.getElementById("opt-enabled");
  const elDemo = document.getElementById("opt-demo");
  const elAvalonDemo = document.getElementById("opt-avalon-demo");
  const elFocusCanvas = document.getElementById("opt-focus-canvas");
  const elSim = document.getElementById("opt-sim");
  const elPayout = document.getElementById("opt-payout");
  const elStatus = document.getElementById("status-text");
  const elCalStatus = document.getElementById("avalon-cal-status");
  const elBridgeStatus = document.getElementById("orbit-bridge-status");
  const elTestBuyBtn = document.getElementById("btn-test-buy");
  const elTestSellBtn = document.getElementById("btn-test-sell");
  const elCalibrateBtn = document.getElementById("btn-calibrate-avalon");
  const elNewOptionBtn = document.getElementById("btn-calibrate-new-option");
  const elNewOptionStatus = document.getElementById("avalon-new-option-cal-status");

  function renderState(state) {
    if (!state) return;
    if (elEnabled) elEnabled.checked = Boolean(state.enabled);
    if (elDemo) elDemo.checked = Boolean(state.onlyDemo);
    if (elAvalonDemo) elAvalonDemo.checked = Boolean(state.avalonDemoConfirmed);
    if (elFocusCanvas) {
      elFocusCanvas.checked = state.focusCanvasTab !== false;
    }
    if (elSim) elSim.checked = Boolean(state.allowSimulation);
    if (elPayout) elPayout.value = String(state.minPayout ?? 70);
    if (elCalStatus) {
      const hasCal = Boolean(
        state.avalonCalibration?.call && state.avalonCalibration?.put
      );
      elCalStatus.textContent = hasCal ? "Calibrado ✓" : "Não calibrado";
      elCalStatus.style.color = hasCal ? "#34d399" : "#fbbf24";
    }
    if (elBridgeStatus) {
      const isFresh =
        typeof state.lastOrbitBridgeAt === "number" &&
        Date.now() - state.lastOrbitBridgeAt < 45000;
      elBridgeStatus.textContent = isFresh
        ? "Conectado ✓"
        : "Aguardando (dê F5 no Orbit)";
      elBridgeStatus.style.color = isFresh ? "#34d399" : "#fbbf24";
    }
    if (elNewOptionStatus) {
      elNewOptionStatus.textContent = state.avalonNewOptionCalibration ? "Calibrado ✓" : "Não calibrado";
    }
    if (elStatus) {
      const time = state.lastStatusAt ? ` (${state.lastStatusAt})` : "";
      elStatus.textContent = `${state.lastStatusText || "Pronto"}${time}`;
    }
  }

  chrome.runtime.sendMessage({ type: "GET_EXTENSION_STATE" }, renderState);

  function saveUpdate(patch) {
    chrome.runtime.sendMessage(
      { type: "UPDATE_EXTENSION_SETTINGS", ...patch },
      renderState
    );
  }

  elEnabled?.addEventListener("change", () =>
    saveUpdate({ enabled: elEnabled.checked })
  );
  elDemo?.addEventListener("change", () =>
    saveUpdate({ onlyDemo: elDemo.checked })
  );
  elAvalonDemo?.addEventListener("change", () =>
    saveUpdate({ avalonDemoConfirmed: elAvalonDemo.checked })
  );
  elFocusCanvas?.addEventListener("change", () =>
    saveUpdate({ focusCanvasTab: elFocusCanvas.checked })
  );
  elSim?.addEventListener("change", () =>
    saveUpdate({ allowSimulation: elSim.checked })
  );
  elPayout?.addEventListener("change", () =>
    saveUpdate({ minPayout: Number(elPayout.value) || 0 })
  );

  elCalibrateBtn?.addEventListener("click", () => {
    if (elStatus) elStatus.textContent = "Abrindo calibração na aba da Avalon...";
    chrome.runtime.sendMessage({ type: "START_AVALON_CALIBRATION" }, (res) => {
      if (elStatus && res?.statusText) {
        elStatus.textContent = res.statusText;
      }
      if (res?.ok) {
        setTimeout(() => window.close(), 120);
      }
    });
  });

  function runDirectionTest(direction) {
    if (elTestBuyBtn) elTestBuyBtn.disabled = true;
    if (elTestSellBtn) elTestSellBtn.disabled = true;
    if (elStatus) {
      elStatus.textContent = `Testando clique ${direction} na corretora aberta...`;
    }
    chrome.runtime.sendMessage(
      { type: "TEST_EXTENSION_CLICK", direction },
      (res) => {
        if (elTestBuyBtn) elTestBuyBtn.disabled = false;
        if (elTestSellBtn) elTestSellBtn.disabled = false;
        if (chrome.runtime.lastError) {
          if (elStatus) elStatus.textContent = "Extensão desconectada. Recarregue a extensão e as duas abas (F5).";
          return;
        }
        if (elStatus && res?.statusText) {
          elStatus.textContent = res.statusText;
        }
      }
    );
  }

  elNewOptionBtn?.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "START_AVALON_NEW_OPTION_CALIBRATION" }, (res) => {
      if (elStatus) elStatus.textContent = res?.statusText || "Não foi possível abrir a calibração.";
      if (res?.ok) setTimeout(() => window.close(), 120);
    });
  });

  elTestBuyBtn?.addEventListener("click", () => runDirectionTest("COMPRA"));
  elTestSellBtn?.addEventListener("click", () => runDirectionTest("VENDA"));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.lastStatusText && elStatus) {
      const time = changes.lastStatusAt?.newValue
        ? ` (${changes.lastStatusAt.newValue})`
        : "";
      elStatus.textContent = `${changes.lastStatusText.newValue}${time}`;
    }
    if (changes.avalonCalibration || changes.avalonNewOptionCalibration) {
      chrome.runtime.sendMessage({ type: "GET_EXTENSION_STATE" }, renderState);
    }
  });
});

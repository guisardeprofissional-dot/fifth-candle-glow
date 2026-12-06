// Runs passively on all frames and activates bridge only when Orbit Trader app communicates.
(function initOrbitBridge() {
  if (window.__orbitBridgeLoaded) {
    return;
  }
  window.__orbitBridgeLoaded = true;

  const targetOrigin =
    window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "*";

  let extVersion = "1.5.5";
  try {
    extVersion = chrome.runtime.getManifest().version;
  } catch {
    // Ignore if manifest unavailable
  }

  let keepAlivePort = null;
  let keepAliveIntervalId = null;
  let contextDead = false;
  let isOrbitPanelTab = false;

  function notifyDisconnected() {
    if (contextDead) return;
    contextDead = true;
    window.postMessage(
      {
        source: "ORBIT_TRADER_EXTENSION",
        type: "EXTENSION_DISCONNECTED",
        version: extVersion,
        payload: {
          statusText:
            "Extensão foi atualizada ou recarregada — dê F5 nesta aba do Orbit Trader para reconectar.",
        },
      },
      targetOrigin
    );
  }

  function safeSendMessage(message, onResponse) {
    if (contextDead) {
      notifyDisconnected();
      return;
    }
    try {
      chrome.runtime.sendMessage(message, (res) => {
        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || "";
          if (/context invalidated/i.test(msg)) {
            notifyDisconnected();
          }
          if (onResponse) onResponse(null, msg);
          return;
        }
        if (onResponse) onResponse(res, null);
      });
    } catch {
      notifyDisconnected();
      if (onResponse) onResponse(null, "Extension context invalidated");
    }
  }

  function ensureKeepAlivePort() {
    if (!isOrbitPanelTab || contextDead || keepAlivePort) return;
    try {
      const port = chrome.runtime.connect({ name: "orbit-keepalive" });
      keepAlivePort = port;
      port.onDisconnect.addListener(() => {
        keepAlivePort = null;
        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || "";
          if (/context invalidated/i.test(msg)) {
            notifyDisconnected();
            return;
          }
        }
        setTimeout(() => {
          if (!contextDead && isOrbitPanelTab) ensureKeepAlivePort();
        }, 1500);
      });
    } catch {
      notifyDisconnected();
    }

    if (keepAliveIntervalId === null) {
      keepAliveIntervalId = setInterval(() => {
        if (contextDead || !isOrbitPanelTab) return;
        if (keepAlivePort) {
          try {
            keepAlivePort.postMessage({ type: "KEEPALIVE_PING", now: Date.now() });
          } catch {
            keepAlivePort = null;
            ensureKeepAlivePort();
          }
        } else {
          ensureKeepAlivePort();
        }
      }, 15000);
    }
  }

  function pushCurrentState() {
    isOrbitPanelTab = true;
    ensureKeepAlivePort();
    safeSendMessage({ type: "GET_EXTENSION_STATE", fromOrbitBridge: true }, (state) => {
      if (!state) return;
      window.postMessage(
        {
          source: "ORBIT_TRADER_EXTENSION",
          type: "EXTENSION_STATE",
          version: extVersion,
          payload: state,
        },
        targetOrigin
      );
    });
  }

  // Announce presence to any mounted Orbit Trader React app on this frame
  window.postMessage(
    {
      source: "ORBIT_TRADER_EXTENSION",
      type: "EXTENSION_READY",
      version: extVersion,
    },
    targetOrigin
  );

  window.addEventListener("message", (event) => {
    if (event.source !== window) {
      return;
    }
    if (
      targetOrigin !== "*" &&
      event.origin !== "null" &&
      event.origin !== targetOrigin
    ) {
      return;
    }
    const data = event.data;
    if (!data || data.source !== "ORBIT_TRADER_APP") {
      return;
    }

    isOrbitPanelTab = true;
    ensureKeepAlivePort();

    if (data.type === "PING_EXTENSION") {
      pushCurrentState();
      return;
    }

    if (data.type === "TEST_EXTENSION_CLICK") {
      const dir = data.direction === "VENDA" ? "VENDA" : "COMPRA";
      safeSendMessage(
        {
          type: "TEST_EXTENSION_CLICK",
          direction: dir,
          broker: data.broker,
        },
        (res, errMsg) => {
          window.postMessage(
            {
              source: "ORBIT_TRADER_EXTENSION",
              type: "EXTENSION_STATUS",
              version: extVersion,
              payload: {
                statusText:
                  res?.statusText ||
                  (errMsg
                    ? `Falha ao enviar teste (${errMsg}). Recarregue a página (F5).`
                    : `Teste ${dir} enviado para extensão.`),
                ok: Boolean(res?.ok),
              },
            },
            targetOrigin
          );
        }
      );
      return;
    }

    if (data.type === "CANCEL_SCHEDULED_SIGNAL") {
      safeSendMessage({ type: "CANCEL_SCHEDULED_SIGNAL" }, (res) => {
        if (!res?.statusText) return;
        window.postMessage(
          {
            source: "ORBIT_TRADER_EXTENSION",
            type: "EXTENSION_STATUS",
            version: extVersion,
            payload: {
              statusText: res.statusText,
              ok: Boolean(res.ok),
            },
          },
          targetOrigin
        );
      });
      return;
    }

    if (data.type === "START_AVALON_CALIBRATION") {
      safeSendMessage({ type: "START_AVALON_CALIBRATION" }, (res) => {
        if (!res) return;
        window.postMessage(
          {
            source: "ORBIT_TRADER_EXTENSION",
            type: "EXTENSION_STATUS",
            version: extVersion,
            payload: {
              statusText: res.statusText || "Calibração iniciada na Avalon.",
              ok: Boolean(res.ok),
            },
          },
          targetOrigin
        );
      });
      return;
    }

    if (data.type === "ORBIT_IDEAL_SIGNAL_V2" && data.payload) {
      safeSendMessage(
        {
          type: "ORBIT_IDEAL_SIGNAL",
          payload: data.payload,
        },
        (res, errMsg) => {
          window.postMessage(
            {
              source: "ORBIT_TRADER_EXTENSION",
              type: "EXTENSION_STATUS",
              version: extVersion,
              payload: {
                statusText:
                  res?.statusText ||
                  (errMsg
                    ? `Erro ao encaminhar sinal (${errMsg}). Dê F5 nesta aba.`
                    : `Sinal ${data.payload.sinal} recebido pela extensão.`),
                ok: Boolean(res?.ok),
                isAck: true,
              },
            },
            targetOrigin
          );
        }
      );
    }
  });

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg.type !== "string") return;

      if (msg.type === "ORBIT_EXTENSION_STATUS_UPDATE") {
        window.postMessage(
          {
            source: "ORBIT_TRADER_EXTENSION",
            type: "EXTENSION_STATUS",
            version: extVersion,
            payload: {
              statusText: msg.statusText,
              statusAt: msg.statusAt,
            },
          },
          targetOrigin
        );
      } else if (msg.type === "ORBIT_EXTENSION_TRADE_EXECUTED") {
        window.postMessage(
          {
            source: "ORBIT_TRADER_EXTENSION",
            type: "EXTENSION_TRADE_EXECUTED",
            version: extVersion,
            payload: {
              candleKey: msg.candleKey,
              sinal: msg.sinal,
              horarioEntrada: msg.horarioEntrada,
              atrasoExecucaoMs: msg.atrasoExecucaoMs,
              precoEfetivoEntrada: msg.precoEfetivoEntrada,
              broker: msg.broker,
            },
          },
          targetOrigin
        );
      } else if (msg.type === "ORBIT_EXTENSION_TRADE_RESULT") {
        window.postMessage(
          {
            source: "ORBIT_TRADER_EXTENSION",
            type: "EXTENSION_TRADE_RESULT",
            version: extVersion,
            payload: {
              candleKey: msg.candleKey,
              resultado: msg.resultado,
              candleColor: msg.candleColor,
              precoFinal: msg.precoFinal,
            },
          },
          targetOrigin
        );
      }
    });
  } catch {
    notifyDisconnected();
  }
})();

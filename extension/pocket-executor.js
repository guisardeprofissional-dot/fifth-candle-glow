// Runs on Pocket Option & Avalon Broker tabs and executes BUY/SELL (DOM & Canvas) safely + reads quotes/outcomes.
(function initBrokerExecutor() {
  if (window.__orbitPocketExecutorLoaded) {
    return;
  }
  if (
    window !== window.top &&
    (window.innerWidth < 250 || window.innerHeight < 200)
  ) {
    return;
  }
  window.__orbitPocketExecutorLoaded = true;

  function getBrokerId() {
    return /avalonbroker\.com/i.test(window.location.hostname)
      ? "AVALON"
      : "POCKET_OPTION";
  }

  function isVisible(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0" ||
      style.pointerEvents === "none"
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 12 && rect.height > 12;
  }

  function findLargestCanvas() {
    const canvases = document.querySelectorAll("canvas");
    let best = null;
    let bestArea = 0;
    for (const c of canvases) {
      const rect = c.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (rect.width >= 360 && rect.height >= 240 && area > bestArea) {
        best = c;
        bestArea = area;
      }
    }
    return best;
  }

  function parseCurrencyNumber(rawText) {
    if (!rawText) return null;
    const cleaned = rawText.replace(/\s+/g, "").replace(/,/g, "");
    const match = cleaned.match(/(-?\d+(?:\.\d+)?)/);
    if (!match) return null;
    const val = parseFloat(match[1]);
    return Number.isFinite(val) ? val : null;
  }

  function readAccountBalance() {
    const selectors = [
      ".balance-info-block__balance",
      ".balance-info-block [class*='balance']",
      "[class*='balance-value']",
      "[class*='balance__value']",
      "[data-test*='balance']",
      "header [class*='balance']",
      "[class*='header'] [class*='balance']",
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (!isVisible(node)) continue;
        const val = parseCurrencyNumber(node.textContent || "");
        if (val !== null) {
          return val;
        }
      }
    }
    return null;
  }

  function readCurrentPrice() {
    const selectors = [
      ".current-rate",
      "[class*='current-price']",
      "[class*='current-rate']",
      "[class*='rate__value']",
      "[class*='asset-price']",
      "[class*='quote-price']",
      ".deals-list__item .price",
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (!isVisible(node)) continue;
        const txt = (node.textContent || "").trim();
        const m = txt.match(/\d{1,6}[.,]\d{2,6}/);
        if (m) {
          return m[0].replace(",", ".");
        }
      }
    }
    return null;
  }

  function collectAccessibleLabels() {
    const parts = [];
    const nodes = document.querySelectorAll(
      "[aria-label], [title], .balance-info-block, [class*='balance'], [class*='account'], header"
    );
    let count = 0;
    for (const n of nodes) {
      if (count > 120) break;
      count += 1;
      const aria = n.getAttribute("aria-label") || "";
      const title = n.getAttribute("title") || "";
      const txt = n.textContent || "";
      if (aria) parts.push(aria);
      if (title) parts.push(title);
      if (txt && txt.length < 180) parts.push(txt);
    }
    return parts.join(" ");
  }

  function inspectStorageForAccountType() {
    try {
      const candidateKeys = [];
      for (let i = 0; i < Math.min(localStorage.length, 40); i++) {
        const key = localStorage.key(i);
        if (
          key &&
          /(balance|account|profile|active|user|wallet)/i.test(key)
        ) {
          candidateKeys.push(localStorage.getItem(key) || "");
        }
      }
      const joined = candidateKeys.join(" ").slice(0, 4000);
      if (
        /"(?:type|balance_type|mode)"\s*:\s*"(?:practice|demo|training)"/i.test(
          joined
        ) ||
        /"is_demo"\s*:\s*true/i.test(joined)
      ) {
        return "DEMO";
      }
      if (
        /"(?:type|balance_type|mode)"\s*:\s*"real"/i.test(joined) ||
        /"is_demo"\s*:\s*false/i.test(joined)
      ) {
        return "REAL";
      }
    } catch {
      // Ignore storage access errors
    }
    return null;
  }

  function detectAccountMode() {
    const url = window.location.href.toLowerCase();
    const bodyText = (
      collectAccessibleLabels() +
      " " +
      (document.body?.innerText || "").slice(0, 5000)
    ).trim();
    const isCanvasTraderoom = Boolean(findLargestCanvas());

    if (
      url.includes("/demo") ||
      /QT\s*Demo/i.test(bodyText) ||
      /Demo\s*Account/i.test(bodyText) ||
      /Conta\s*Demo/i.test(bodyText) ||
      /Conta\s*(?:de\s*)?treinamento/i.test(bodyText) ||
      /\bTreinamento\b/i.test(bodyText) ||
      /Practice\s*(?:Account)?/i.test(bodyText) ||
      /Conta\s*Pr[aá]tica/i.test(bodyText)
    ) {
      return { isDemo: true, label: "Demo", isCanvasTraderoom };
    }
    if (
      /QT\s*Real/i.test(bodyText) ||
      /Real\s*Account/i.test(bodyText) ||
      /Conta\s*Real/i.test(bodyText) ||
      /Live\s*Account/i.test(bodyText)
    ) {
      return { isDemo: false, label: "Real", isCanvasTraderoom };
    }

    const storageHint = inspectStorageForAccountType();
    if (storageHint === "DEMO") {
      return { isDemo: true, label: "Demo", isCanvasTraderoom };
    }
    if (storageHint === "REAL") {
      return { isDemo: false, label: "Real", isCanvasTraderoom };
    }

    return { isDemo: false, label: "Desconhecida", isCanvasTraderoom };
  }

  function detectCurrentPayout() {
    const payoutSelectors = [
      ".payout__number",
      ".value__val-start",
      "[class*='payout']",
      "[class*='profit']",
      ".deal-buttons",
    ];
    for (const sel of payoutSelectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (!isVisible(node)) continue;
        const match = (node.textContent || "").match(/\+?(\d{2,3})\s*%/);
        if (match) {
          return parseInt(match[1], 10);
        }
      }
    }
    return null;
  }

  function findTradeButton(direction) {
    const isBuy = direction === "COMPRA";
    const specificSelectors = isBuy
      ? [
          ".btn-call",
          "[class*='btn-call']",
          "[class*='call-btn']",
          "[class*='call-button']",
          "[data-test='call-button']",
          "[data-test*='call']",
          "[data-test*='higher']",
          "[data-action='call']",
          "[aria-label*='Acima' i]",
          "[aria-label*='Higher' i]",
          "[aria-label*='Call' i]",
          "[title*='Acima' i]",
          "a.call-btn",
          "button.call-btn",
          ".action-high-low .call",
          ".switch-state-block__item--green",
        ]
      : [
          ".btn-put",
          "[class*='btn-put']",
          "[class*='put-btn']",
          "[class*='put-button']",
          "[data-test='put-button']",
          "[data-test*='put']",
          "[data-test*='lower']",
          "[data-action='put']",
          "[aria-label*='Abaixo' i]",
          "[aria-label*='Lower' i]",
          "[aria-label*='Put' i]",
          "[title*='Abaixo' i]",
          "a.put-btn",
          "button.put-btn",
          ".action-high-low .put",
          ".switch-state-block__item--red",
        ];

    for (const sel of specificSelectors) {
      const candidates = document.querySelectorAll(sel);
      for (const el of candidates) {
        if (isVisible(el) && !el.hasAttribute("disabled")) {
          return el;
        }
      }
    }

    const targetRegex = isBuy
      ? /\b(BUY|HIGHER|CALL|COMPRAR|ACIMA|SUBIR)\b/i
      : /\b(SELL|LOWER|PUT|VENDER|ABAIXO|DESCER)\b/i;
    const oppositeRegex = isBuy
      ? /\b(SELL|LOWER|PUT|VENDER|ABAIXO|DESCER)\b/i
      : /\b(BUY|HIGHER|CALL|COMPRAR|ACIMA|SUBIR)\b/i;

    const clickable = document.querySelectorAll(
      "button, a, [role='button'], [class*='btn-'], [class*='button'], [class*='call'], [class*='put'], [class*='buy'], [class*='sell'], [data-testid]"
    );
    let bestCandidate = null;
    let bestScore = -1;

    const considerCandidate = (el) => {
      if (!isVisible(el) || el.hasAttribute("disabled")) return;
      if (
        el.id === "orbit-avalon-cal-overlay" ||
        el.id === "orbit-avalon-calibration-banner" ||
        el.closest("#orbit-avalon-cal-overlay, #orbit-avalon-calibration-banner")
      ) {
        return;
      }
      const txt = (
        (el.innerText || el.textContent || "") +
        " " +
        (el.getAttribute("aria-label") || "") +
        " " +
        (el.getAttribute("title") || "")
      )
        .replace(/\s+/g, " ")
        .trim();
      if (!txt || txt.length > 64) return;
      if (targetRegex.test(txt) && !oppositeRegex.test(txt)) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 380 || rect.height > 160) return;
        let score = 1;
        if (rect.left > window.innerWidth * 0.5) score += 3;
        if (rect.height >= 28 && rect.width >= 48) score += 2;
        if (el.tagName === "BUTTON" || el.getAttribute("role") === "button") {
          score += 2;
        }
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = el;
        }
      }
    };

    for (const el of clickable) {
      considerCandidate(el);
    }

    if (!bestCandidate && getBrokerId() === "AVALON") {
      const rightEls = document.querySelectorAll("div, span");
      for (const el of rightEls) {
        const rect = el.getBoundingClientRect();
        if (
          rect.left > window.innerWidth * 0.62 &&
          rect.width >= 56 &&
          rect.width <= 320 &&
          rect.height >= 28 &&
          rect.height <= 120
        ) {
          considerCandidate(el);
        }
      }
    }

    return bestCandidate;
  }

  function triggerSafeClick(el) {
    const rect = el.getBoundingClientRect();
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
    const mouseOpts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: cx,
      clientY: cy,
      button: 0,
      buttons: 1,
    };
    const ptrOpts = {
      ...mouseOpts,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    if (typeof PointerEvent === "function") {
      el.dispatchEvent(new PointerEvent("pointerover", ptrOpts));
      el.dispatchEvent(new PointerEvent("pointerenter", ptrOpts));
      el.dispatchEvent(new PointerEvent("pointerdown", ptrOpts));
    }
    el.dispatchEvent(new MouseEvent("mouseover", mouseOpts));
    el.dispatchEvent(new MouseEvent("mousedown", mouseOpts));
    if (typeof PointerEvent === "function") {
      el.dispatchEvent(new PointerEvent("pointerup", { ...ptrOpts, buttons: 0 }));
    }
    el.dispatchEvent(new MouseEvent("mouseup", { ...mouseOpts, buttons: 0 }));
    el.click();
  }

  function showClickMarker(x, y, direction) {
    const ring = document.createElement("div");
    const color = direction === "COMPRA" ? "#10b981" : "#f43f5e";
    ring.style.cssText = `
      position: fixed;
      left: ${x - 16}px;
      top: ${y - 16}px;
      width: 32px;
      height: 32px;
      border-radius: 9999px;
      border: 3px solid ${color};
      box-shadow: 0 0 14px ${color};
      pointer-events: none;
      z-index: 2147483647;
      transition: transform 0.45s ease, opacity 0.45s ease;
    `;
    document.documentElement.appendChild(ring);
    requestAnimationFrame(() => {
      ring.style.transform = "scale(1.55)";
      ring.style.opacity = "0";
    });
    setTimeout(() => ring.remove(), 500);
  }

  async function triggerCanvasCoordinateClick(x, y, direction) {
    const hit = document.elementFromPoint(x, y);
    if (hit && hit.tagName === "IFRAME") {
      const r = hit.getBoundingClientRect();
      return {
        clicked: false,
        needsIframeDispatch: true,
        ix: Math.round(x - r.left),
        iy: Math.round(y - r.top),
      };
    }

    const canvas = findLargestCanvas();
    const target =
      hit && hit.tagName === "CANVAS"
        ? hit
        : canvas || hit || document.body;
    if (!target) return { clicked: false };

    const targets =
      hit && hit !== target && hit instanceof HTMLElement ? [hit, target] : [target];

    const screenX = (window.screenX || 0) + x;
    const screenY = (window.screenY || 0) + y;
    const common = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX,
      screenY,
      button: 0,
    };
    const ptrCommon = {
      ...common,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      width: 1,
      height: 1,
    };

    for (const t of targets) {
      if (typeof PointerEvent === "function") {
        t.dispatchEvent(new PointerEvent("pointerover", ptrCommon));
        t.dispatchEvent(new PointerEvent("pointerenter", ptrCommon));
        t.dispatchEvent(new PointerEvent("pointermove", ptrCommon));
      }
      t.dispatchEvent(new MouseEvent("mouseover", common));
      t.dispatchEvent(new MouseEvent("mousemove", common));
    }

    await new Promise((r) => setTimeout(r, 35));

    for (const t of targets) {
      if (typeof PointerEvent === "function") {
        t.dispatchEvent(
          new PointerEvent("pointerdown", { ...ptrCommon, buttons: 1 })
        );
      }
      t.dispatchEvent(new MouseEvent("mousedown", { ...common, buttons: 1 }));
    }

    await new Promise((r) => setTimeout(r, 50));

    for (const t of targets) {
      if (typeof PointerEvent === "function") {
        t.dispatchEvent(
          new PointerEvent("pointerup", { ...ptrCommon, buttons: 0 })
        );
      }
      t.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
      t.dispatchEvent(new MouseEvent("click", { ...common, buttons: 0 }));
    }

    if (hit && hit !== canvas && hit instanceof HTMLElement && typeof hit.click === "function") {
      try {
        hit.click();
      } catch {
        // Ignore if native click throws
      }
    }

    showClickMarker(x, y, direction);
    return { clicked: true };
  }

  let calibrationCleanup = null;

  function startAvalonCalibration(newOption = false) {
    if (window !== window.top) {
      return;
    }

    if (calibrationCleanup) {
      calibrationCleanup();
    }

    document.getElementById("orbit-avalon-cal-overlay")?.remove();
    document.getElementById("orbit-avalon-calibration-banner")?.remove();

    const overlay = document.createElement("div");
    overlay.id = "orbit-avalon-cal-overlay";
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100vw;
      height: 100vh;
      z-index: 2147483646;
      background: rgba(2, 6, 23, 0.08);
      cursor: crosshair;
      margin: 0;
      padding: 0;
    `;

    const banner = document.createElement("div");
    banner.id = "orbit-avalon-calibration-banner";
    banner.style.cssText = `
      position: fixed;
      top: 12px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 2147483647;
      background: #090d16;
      color: #f8fafc;
      border: 2px solid #10b981;
      border-radius: 12px;
      padding: 10px 14px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 13px;
      line-height: 1.35;
      box-shadow: 0 14px 40px rgba(0, 0, 0, 0.72);
      display: flex;
      align-items: center;
      gap: 12px;
      max-width: min(560px, 92vw);
      box-sizing: border-box;
    `;

    const label = document.createElement("span");
    label.style.cssText = "font-size: 13px; line-height: 1.35;";
    label.innerHTML =
      "<strong>Calibração Avalon (1/2):</strong> Clique sobre o botão <span style='color:#34d399;font-weight:700'>COMPRAR (Acima)</span> — só grava a posição (ESC cancela).";
    if (newOption) label.textContent = "Calibrar Nova opção: clique no centro do botão quando ele estiver disponível. Apenas grava a posição, sem executar clique (ESC cancela).";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancelar";
    cancelBtn.style.cssText = `
      background: #1e293b;
      color: #cbd5e1;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    `;

    banner.appendChild(label);
    banner.appendChild(cancelBtn);
    document.documentElement.appendChild(overlay);
    document.documentElement.appendChild(banner);

    let step = 1;
    let callCoords = null;
    let lastHandledAt = 0;
    let autoExpireTimer = null;

    const cleanup = () => {
      if (autoExpireTimer) clearTimeout(autoExpireTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", blockCalibrationGesture, true);
      window.removeEventListener("mousedown", blockCalibrationGesture, true);
      window.removeEventListener("click", recordCalibrationClick, true);
      overlay.remove();
      banner.remove();
      calibrationCleanup = null;
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        cleanup();
      }
    };

    const blockCalibrationGesture = (e) => {
      if (banner.contains(e.target)) return;
      e.stopImmediatePropagation();
    };

    const recordCalibrationClick = (e) => {
      if (banner.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();

      const now = Date.now();
      if (now - lastHandledAt < 250) {
        return;
      }
      lastHandledAt = now;

      const x = e.clientX;
      const y = e.clientY;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;

      const rx = Number((x / Math.max(1, window.innerWidth)).toFixed(6));
      const ry = Number((y / Math.max(1, window.innerHeight)).toFixed(6));

      if (newOption) {
        const calibration = { rx, ry, width: window.innerWidth, height: window.innerHeight, calibratedAt: Date.now() };
        chrome.runtime.sendMessage({ type: "SAVE_AVALON_NEW_OPTION_CALIBRATION", calibration }, (res) => {
          if (!overlay.isConnected) return;
          if (chrome.runtime.lastError || !res?.ok) {
            label.textContent = "Não foi possível salvar. Clique novamente no centro de Nova opção ou cancele e recarregue a extensão.";
            return;
          }
          avalonNewOptionCalibration = calibration;
          // A previous attempt at the wrong point must not block the newly saved point.
          avalonNewOptionClicked = false;
          cleanup();
          label.textContent = "Nova opção calibrada! Tela liberada. O clique automático aguarda a caixinha RESULTADO (L/P).";
          banner.style.pointerEvents = "none";
          cancelBtn.remove();
          document.documentElement.appendChild(banner);
          setTimeout(() => banner.remove(), 2400);
        });
        return;
      }

      if (step === 1) {
        callCoords = { rx, ry };
        showClickMarker(x, y, "COMPRA");
        step = 2;
        banner.style.borderColor = "#f43f5e";
        label.innerHTML =
          "<strong>Calibração Avalon (2/2):</strong> Agora clique sobre o botão <span style='color:#fb7185;font-weight:700'>VENDER (Abaixo)</span>.";
        return;
      }

      const putCoords = { rx, ry };
      showClickMarker(x, y, "VENDA");

      // Immediately release screen interaction once step 2 is recorded
      if (autoExpireTimer) clearTimeout(autoExpireTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      overlay.remove();

      const calibration = {
        call: callCoords,
        put: putCoords,
        calibratedAt: Date.now(),
      };

      chrome.runtime.sendMessage({
        type: "SAVE_AVALON_CALIBRATION",
        calibration,
      });

      banner.style.borderColor = "#10b981";
      label.innerHTML =
        "<strong style='color:#34d399'>Calibração salva!</strong> Tela liberada — clique em <strong>Testar Clique Agora</strong> na extensão.";
      cancelBtn.textContent = "Fechar";

      setTimeout(() => {
        if (banner.isConnected) banner.remove();
        calibrationCleanup = null;
      }, 2400);
    };

    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      cleanup();
    });
    if (newOption) {
      // Capture before broker document handlers can swallow the overlay click
      // or capture the pointer. Do not forward the calibration gesture.
      window.addEventListener("pointerdown", blockCalibrationGesture, true);
      window.addEventListener("mousedown", blockCalibrationGesture, true);
      window.addEventListener("click", recordCalibrationClick, true);
    } else {
      overlay.addEventListener("pointerdown", recordCalibrationClick, true);
      overlay.addEventListener("mousedown", recordCalibrationClick, true);
    }
    window.addEventListener("keydown", onKeyDown, true);

    autoExpireTimer = setTimeout(() => {
      cleanup();
    }, 45000);

    calibrationCleanup = cleanup;
  }

  function inferCandleColor(direction, resultado) {
    if (resultado === "WIN") {
      return direction === "COMPRA" ? "VERDE" : "VERMELHA";
    }
    if (resultado === "LOSS") {
      return direction === "COMPRA" ? "VERMELHA" : "VERDE";
    }
    if (resultado === "EMPATE") {
      return "DOJI";
    }
    return undefined;
  }

  function confirmBrokerDebit(balanceBefore, details, sendResponse) {
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      const balanceAfter = readAccountBalance();
      if (typeof balanceBefore === "number" && typeof balanceAfter === "number" && balanceAfter < balanceBefore - 0.01) {
        clearInterval(timer);
        sendResponse({ ok: true, ...details });
      } else if (attempts >= 10) {
        clearInterval(timer);
        sendResponse({ ok: false, orderUnconfirmed: true, error: "Clique enviado, mas a corretora não confirmou débito no saldo. Confira as operações antes de tentar novamente." });
      }
    }, 200);
  }

  let avalonNewOptionClicked = false;
  let avalonNewOptionCalibration = null;
  let newOptionCalibrationLoaded = !chrome.storage?.local;

  // Read persisted calibration again after reload; never change BUY/SELL positions.
  if (getBrokerId() === "AVALON" && chrome.storage?.local) {
    chrome.storage.local.get(["avalonNewOptionCalibration"]).then((state) => {
      avalonNewOptionCalibration = state.avalonNewOptionCalibration || null;
      newOptionCalibrationLoaded = true;
    });
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === "local" && changes.avalonNewOptionCalibration) {
        avalonNewOptionCalibration = changes.avalonNewOptionCalibration.newValue || null;
      }
    });
  }

  function clickCalibratedNewOption() {
    const cal = avalonNewOptionCalibration;
    if (!cal || cal.width !== window.innerWidth || cal.height !== window.innerHeight) return false;
    const x = Math.round(cal.rx * window.innerWidth);
    const y = Math.round(cal.ry * window.innerHeight);
    const target = document.elementFromPoint(x, y);
    if (!isVisible(target) || target.tagName === "IFRAME" || target.closest("#orbit-avalon-cal-overlay, #orbit-avalon-calibration-banner")) return false;
    if (target.closest("[disabled], [aria-disabled='true']")) return false;
    const common = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
    if (typeof PointerEvent === "function") target.dispatchEvent(new PointerEvent("pointerdown", { ...common, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    target.dispatchEvent(new MouseEvent("mousedown", { ...common, buttons: 1 }));
    if (typeof PointerEvent === "function") target.dispatchEvent(new PointerEvent("pointerup", { ...common, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    target.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
    target.dispatchEvent(new MouseEvent("click", { ...common, buttons: 0 }));
    return true;
  }

  function findAvalonNewOptionButton() {
    const candidates = document.querySelectorAll(
      "button, a, [role='button'], [class*='btn'], [class*='button']"
    );
    for (const el of candidates) {
      if (!isVisible(el) || el.hasAttribute("disabled")) continue;
      const text = (
        (el.innerText || el.textContent || "") +
        " " +
        (el.getAttribute("aria-label") || "") +
        " " +
        (el.getAttribute("title") || "")
      ).replace(/\s+/g, " ").trim();
      if (/^(?:\+\s*)?(?:NOVA\s+OP[CÇ][AÃ]O|NEW\s+OPTION)$/i.test(text)) {
        return el;
      }
    }
    return null;
  }

  // The result box ("RESULTADO (L/P)" + signed value, green or red) must itself be
  // visible; matching text spread across the page clicked "Nova opção" too early.
  function findVisibleAvalonResultBox() {
    const nodes = document.querySelectorAll("div, section, aside, span, p");
    for (const el of nodes) {
      const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 60) continue;
      if (!/RESULTADO\s*\(L\/P\)/i.test(text)) continue;
      if (!/[+\-]\s*\$\s*\d+(?:[.,]\d+)?/.test(text)) continue;
      if (!isVisible(el)) continue;
      return el;
    }
    return null;
  }

  function dismissFinishedAvalonResult() {
    if (getBrokerId() !== "AVALON") return;
    if (calibrationCleanup || !newOptionCalibrationLoaded) return;
    const resultBox = findVisibleAvalonResultBox();

    if (!resultBox) {
      avalonNewOptionClicked = false;
      return;
    }
    if (avalonNewOptionClicked) return;

    if (avalonNewOptionCalibration) {
      // A resized window requires recalibration rather than a guessed position.
      avalonNewOptionClicked = clickCalibratedNewOption();
      return;
    }

    const newOptionButton = findAvalonNewOptionButton();
    if (!newOptionButton) return;
    avalonNewOptionClicked = true;
    triggerSafeClick(newOptionButton);
  }

  if (getBrokerId() === "AVALON") {
    dismissFinishedAvalonResult();
    if (typeof window.MutationObserver === "function") {
      const resultObserver = new window.MutationObserver(
        dismissFinishedAvalonResult
      );
      resultObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    setInterval(dismissFinishedAvalonResult, 750);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") {
      return false;
    }

    if (msg.type === "START_AVALON_CALIBRATION") {
      startAvalonCalibration();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "START_AVALON_NEW_OPTION_CALIBRATION") {
      startAvalonCalibration(true);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "READ_POCKET_BALANCE") {
      sendResponse({
        ok: true,
        balance: readAccountBalance(),
        price: readCurrentPrice(),
        broker: getBrokerId(),
      });
      return false;
    }

    if (msg.type === "READ_POCKET_QUOTE") {
      sendResponse({
        ok: true,
        price: readCurrentPrice(),
        balance: readAccountBalance(),
        broker: getBrokerId(),
      });
      return false;
    }

    if (msg.type === "CHECK_POCKET_TRADE_RESULT") {
      const currentBalance = readAccountBalance();
      const finalPrice = readCurrentPrice();
      const { direction, balanceBefore, postEntryBalance } = msg;

      if (
        typeof currentBalance === "number" &&
        typeof postEntryBalance === "number" &&
        typeof balanceBefore === "number" &&
        postEntryBalance < balanceBefore - 0.01
      ) {
        let resultado = "LOSS";
        if (currentBalance > balanceBefore + 0.01) {
          resultado = "WIN";
        } else if (Math.abs(currentBalance - balanceBefore) <= 0.02) {
          resultado = "EMPATE";
        } else if (currentBalance > postEntryBalance + 0.05) {
          resultado = "WIN";
        }
        sendResponse({
          ok: true,
          resultado,
          candleColor: inferCandleColor(direction, resultado),
          currentBalance,
          finalPrice,
        });
        return false;
      }

      sendResponse({ ok: false, currentBalance, finalPrice });
      return false;
    }

    if (msg.type !== "EXECUTE_POCKET_TRADE") {
      return false;
    }

    const brokerId = getBrokerId();
    const brokerLabel = brokerId === "AVALON" ? "Avalon Broker" : "Pocket Option";
    const account = detectAccountMode();
    const avalonCanvasDemoAllowed =
      brokerId === "AVALON" &&
      account.label === "Desconhecida" &&
      Boolean(msg.avalonDemoConfirmed);

    if (msg.onlyDemo && !account.isDemo && !avalonCanvasDemoAllowed) {
      const errorMsg =
        brokerId === "AVALON" && account.label === "Desconhecida"
          ? "Avalon usa gráfico Canvas (conta não visível no HTML). Marque 'Confirmar Treinamento na Avalon' na extensão ou desative o Modo Demo Seguro."
          : `Modo Demo Seguro ativo (${brokerLabel} · conta: ${account.label}). Mude para conta Demo/Treinamento ou desative a trava na extensão.`;
      sendResponse({
        ok: false,
        error: errorMsg,
      });
      return false;
    }

    const minPayout = typeof msg.minPayout === "number" ? msg.minPayout : 0;
    const payout = detectCurrentPayout();
    if (minPayout > 0 && payout !== null && payout < minPayout) {
      sendResponse({
        ok: false,
        error: `Bloqueado (${brokerLabel}): payout atual (${payout}%) menor que o mínimo (${minPayout}%).`,
      });
      return false;
    }

    const balanceBefore = readAccountBalance();
    const effectivePrice = readCurrentPrice();
    const effectiveAccountLabel = avalonCanvasDemoAllowed
      ? "Treinamento (Confirmado)"
      : account.label;

    const btn = findTradeButton(msg.direction);
    if (btn) {
      triggerSafeClick(btn);
      confirmBrokerDebit(balanceBefore, { broker: brokerId, brokerLabel, accountType: effectiveAccountLabel, payout, balanceBefore, effectivePrice }, sendResponse);
      return true;
    }

    if (brokerId === "AVALON" && (account.isCanvasTraderoom || msg.avalonCalibration || msg.directCoords)) {
      const cal = msg.avalonCalibration;
      const coords =
        msg.directCoords || (msg.direction === "COMPRA" ? cal?.call : cal?.put);
      if (
        coords &&
        typeof coords.rx === "number" &&
        typeof coords.ry === "number"
      ) {
        const x = Math.round(coords.rx * window.innerWidth);
        const y = Math.round(coords.ry * window.innerHeight);
        triggerCanvasCoordinateClick(x, y, msg.direction)
          .then((res) => {
            if (res?.needsIframeDispatch) {
              sendResponse({
                ok: false,
                needsIframeDispatch: true,
                ix: res.ix,
                iy: res.iy,
                error: "Gráfico Avalon está dentro de um iframe.",
              });
              return;
            }
            if (res?.clicked) {
              confirmBrokerDebit(balanceBefore, { broker: brokerId, brokerLabel, accountType: `${effectiveAccountLabel} · Canvas`, payout, balanceBefore, effectivePrice }, sendResponse);
              return;
            }
            sendResponse({
              ok: false,
              error: `Não foi possível disparar clique em (${x}, ${y}) na ${brokerLabel}.`,
            });
          })
          .catch(() => {
            sendResponse({
              ok: false,
              error: `Erro ao clicar no Canvas da ${brokerLabel}.`,
            });
          });
        return true;
      }

      sendResponse({
        ok: false,
        needsCalibration: true,
        error:
          "Botões da Avalon estão no gráfico Canvas. Clique em 'Calibrar Botões Avalon (Acima/Abaixo)' na extensão (2 cliques rápidos).",
      });
      return false;
    }

    sendResponse({
      ok: false,
      error: `Botão de ${msg.direction} não localizado na aba da ${brokerLabel}.`,
    });
    return false;
  });
})();

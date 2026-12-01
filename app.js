(() => {
  "use strict";

  // =========================================================================
  // ESTADO GLOBAL
  // =========================================================================
  const BRIDGE_OBJECT = "WebBalanceBridge";
  const GH_STORAGE_KEY = "clickergochi_gd_github_cfg_v1";
  const DRAFT_STORAGE_KEY = "clickergochi_gd_draft_v1";
  const RECENT_PUBLISH_KEY = "clickergochi_gd_recent_publish_v1";
  const RECENT_PUBLISH_TTL_MS = 3 * 60 * 1000; // 3 min (cobre delay de deploy do GitHub Pages)

  let unityInstance = null;
  let unityReady = false;
  let config = null;          // GameBalanceConfig ativo no editor
  let defaultsConfig = null;  // GameBalanceConfig padrão vindo do Unity / balance.json inicial
  let lastTelemetry = null;
  let dirtyOnline = false;
  let pendingPublishAfterConfig = false;
  let applyTimer = null;

  let selectedRoomKind = 0;
  let selectedFurnitureKind = 0;
  let roomTableRange = 0;       // 0: 1-25, 1: 26-50, 2: 51-75, 3: 76-100
  let furnitureTableRange = 0;
  let careSlidersDirty = false;
  let presentInputsDirty = false;

  const FOOD_RARITIES = ["Caseira", "Artesanal", "Gourmet"];
  const STICKER_RARITIES = ["Comum", "Épico", "Lendário"];

  const FOOD_EFFECTS = {
    0: { label: "Nenhum", unit: "", scale: 1, hasDuration: false },
    1: { label: "+Gosma AFK", unit: "%", scale: 100, hasDuration: true },
    2: { label: "Gosma instantânea", unit: "cliques", scale: 1, hasDuration: false },
    3: { label: "Gosma AFK instantânea", unit: "min AFK", scale: 1, hasDuration: false },
    4: { label: "Desconto próx. móvel", unit: "%", scale: 100, hasDuration: false },
    5: { label: "Desconto próx. cômodo", unit: "%", scale: 100, hasDuration: false },
    6: { label: "+Chance crítica", unit: "%", scale: 100, hasDuration: true },
    7: { label: "Stickers no próx. pacote", unit: "stickers", scale: 1, hasDuration: false },
    8: { label: "-Tempo de queda do presente", unit: "%", scale: 100, hasDuration: true },
    9: { label: "Gosma instantânea (% custo do cômodo)", unit: "%", scale: 100, hasDuration: false },
    10: { label: "+Fome máxima (Fruta Estranha)", unit: "%", scale: 100, hasDuration: true },
  };

  const STICKER_EFFECTS = {
    1: { label: "+Gosma AFK (Cama/AFK)", unit: "%", scale: 100 },
    2: { label: "+Gosma por Clique", unit: "%", scale: 100 },
    3: { label: "Walkman (+10 Clique Base & +Clique %)", unit: "%", scale: 100 },
    4: { label: "Desconto em Upgrade de Móveis", unit: "%", scale: 100 },
    5: { label: "Desconto em Upgrade de Cômodo", unit: "%", scale: 100 },
    6: { label: "+Chance Crítica", unit: "%", scale: 100 },
    7: { label: "+Tempo do Bônus de Diversão", unit: "%", scale: 100 },
    8: { label: "+Tempo de Efeito da Comida", unit: "%", scale: 100 },
    9: { label: "+Multiplicador AFK na Euforia", unit: "x", scale: 1 },
    10: { label: "+Chance de Eventos Aleatórios", unit: "%", scale: 100 },
  };

  // =========================================================================
  // HELPERS DE FORMATAÇÃO E LIMPEZA
  // =========================================================================
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function cleanFloat(n, decimals = 6) {
    if (!Number.isFinite(n)) return 0;
    const p = Math.pow(10, decimals);
    return Math.round(n * p) / p;
  }

  function sanitizeConfig(obj) {
    if (Array.isArray(obj)) return obj.map(sanitizeConfig);
    if (obj && typeof obj === "object") {
      const out = {};
      for (const [k, v] of Object.entries(obj)) out[k] = sanitizeConfig(v);
      return out;
    }
    if (typeof obj === "number") return cleanFloat(obj, 6);
    return obj;
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function formatCompact(n) {
    if (!Number.isFinite(n)) return "—";
    if (n < 0) return "MÁX";
    const abs = Math.abs(n);
    if (abs >= 1e15) return n.toExponential(2);
    if (abs >= 1e12) return (n / 1e12).toFixed(2) + "T";
    if (abs >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (abs >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (abs >= 1e3) return (n / 1e3).toFixed(2) + "K";
    if (abs === Math.floor(abs)) return String(Math.floor(n));
    return n.toFixed(2);
  }

  function formatDuration(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
    if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
    return `${s}s`;
  }

  function toast(msg, type = "ok") {
    const container = $("#toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function saveLocalDraft() {
    if (!config) return;
    try {
      localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(sanitizeConfig(config)));
    } catch (e) {
      console.warn("[Draft] Não foi possível salvar rascunho local:", e);
    }
  }

  function clearLocalDraft() {
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
  }

  function loadLocalDraft() {
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = sanitizeConfig(JSON.parse(raw));
      return parsed && parsed.global && Array.isArray(parsed.rooms) ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveRecentPublish(cfg) {
    try {
      localStorage.setItem(
        RECENT_PUBLISH_KEY,
        JSON.stringify({ savedAt: Date.now(), config: sanitizeConfig(cfg) })
      );
    } catch {}
  }

  function loadRecentPublish() {
    try {
      const raw = localStorage.getItem(RECENT_PUBLISH_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || !obj.config || Date.now() - (obj.savedAt || 0) > RECENT_PUBLISH_TTL_MS) {
        localStorage.removeItem(RECENT_PUBLISH_KEY);
        return null;
      }
      return sanitizeConfig(obj.config);
    } catch {
      return null;
    }
  }

  function setDirty(flag) {
    dirtyOnline = flag;
    $("#dirty-pill").classList.toggle("hidden", !flag);
    $("#btn-discard-draft")?.classList.toggle("hidden", !flag);
  }

  function setUnityStatus(text, style = "warn") {
    const pill = $("#unity-status");
    pill.textContent = text;
    pill.className = `pill pill-${style}`;
  }

  function setSourceStatus(text, style = "muted") {
    const pill = $("#balance-source-pill");
    pill.textContent = text;
    pill.className = `pill pill-${style}`;
  }

  // =========================================================================
  // PONTE COM UNITY WEBGL
  // =========================================================================
  function sendToUnity(method, arg = "") {
    if (!unityInstance || !unityReady) {
      toast("O jogo WebGL ainda está carregando...", "info");
      return false;
    }
    try {
      if (arg === undefined || arg === null) {
        unityInstance.SendMessage(BRIDGE_OBJECT, method);
      } else {
        unityInstance.SendMessage(BRIDGE_OBJECT, method, String(arg));
      }
      return true;
    } catch (err) {
      console.error("[Bridge] SendMessage error:", method, err);
      toast(`Erro ao enviar comando ${method}: ${err.message}`, "error");
      return false;
    }
  }

  function pushBalanceToUnity(silent = false) {
    if (!config) return;
    if (!unityInstance || !unityReady) return;
    const json = JSON.stringify(sanitizeConfig(config));
    const ok = sendToUnity("ApplyBalanceJson", json);
    if (ok && !silent) toast("Balanceamento aplicado ao vivo no jogo!");
  }

  function onConfigEdited() {
    saveLocalDraft();
    setDirty(true);
    if ($("#auto-apply-toggle").checked && unityReady) {
      clearTimeout(applyTimer);
      applyTimer = setTimeout(() => pushBalanceToUnity(true), 240);
    }
  }

  // Callbacks chamados pelo WebBalanceBridge.jslib dentro do Unity WebGL
  window.onClickergochiReady = (defaultsJson, activeJson) => {
    unityReady = true;
    setUnityStatus("Conectado ao Jogo", "ok");
    try {
      defaultsConfig = sanitizeConfig(JSON.parse(defaultsJson));
    } catch (e) {
      console.warn("Falha ao ler defaultsJson do Unity:", e);
    }

    if (config) {
      // Aplica o balance.json online já carregado pelo site
      pushBalanceToUnity(true);
    } else if (activeJson) {
      try {
        config = sanitizeConfig(JSON.parse(activeJson));
        setSourceStatus("Defaults do Unity", "muted");
        renderAllEditors();
      } catch (e) {
        console.error("Falha ao ler activeJson do Unity:", e);
      }
    }
    sendToUnity("RequestTelemetry");
  };

  window.onClickergochiTelemetry = (json) => {
    try {
      lastTelemetry = JSON.parse(json);
      renderTelemetry(lastTelemetry);
    } catch (e) {
      console.warn("Telemetria inválida:", e);
    }
  };

  window.onClickergochiBalance = (json) => {
    try {
      const parsed = sanitizeConfig(JSON.parse(json));
      // Mantém sincronizado quando o Unity executa ResetBalanceToDefaults ou ResetPacksConfig
      if (!config) {
        config = parsed;
        renderAllEditors();
      }
    } catch (e) {
      console.warn("Balance JSON inválido:", e);
    }
  };

  window.onClickergochiEvent = (kind, message) => {
    const type = kind === "error" ? "error" : kind === "reset" ? "info" : "ok";
    toast(message, type);
  };

  // =========================================================================
  // INICIALIZAÇÃO DO UNITY WEBGL
  // =========================================================================
  function bootUnity() {
    const canvas = $("#unity-canvas");
    const loadingOverlay = $("#unity-loading");
    const loadingBar = $("#loading-bar");
    const loadingPct = $("#loading-percent");
    const loadingLabel = $("#loading-label");

    if (typeof createUnityInstance !== "function") {
      setUnityStatus("Loader WebGL não encontrado", "danger");
      loadingLabel.textContent = "Não foi possível carregar webgl/Build/webgl.loader.js. Abra via servidor HTTP ou GitHub Pages.";
      return;
    }

    createUnityInstance(
      canvas,
      {
        arguments: [],
        dataUrl: "webgl/Build/webgl.data.unityweb",
        frameworkUrl: "webgl/Build/webgl.framework.js.unityweb",
        codeUrl: "webgl/Build/webgl.wasm.unityweb",
        streamingAssetsUrl: "webgl/StreamingAssets",
        companyName: "Too Many Stickers!!",
        productName: "Slime Clicker!!",
        productVersion: "0.2",
      },
      (progress) => {
        const pct = Math.round(progress * 100);
        loadingBar.style.width = `${pct}%`;
        loadingPct.textContent = `${pct}%`;
        if (pct >= 90) loadingLabel.textContent = "Inicializando cena do Slime...";
      }
    )
      .then((instance) => {
        unityInstance = instance;
        loadingOverlay.classList.add("hidden");
        setUnityStatus("WebGL carregado, sincronizando...", "info");
      })
      .catch((err) => {
        console.error("[WebGL] Erro:", err);
        setUnityStatus("Erro ao carregar WebGL", "danger");
        loadingLabel.textContent = `Erro ao iniciar WebGL: ${err}`;
      });
  }

  // =========================================================================
  // CARREGAMENTO DO BALANCE.JSON ONLINE
  // =========================================================================
  async function loadOnlineBalanceJson(ignoreLocalDraft = false) {
    let onlineParsed = null;
    try {
      const resp = await fetch(`./balance.json?v=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      onlineParsed = sanitizeConfig(await resp.json());
      if (!defaultsConfig) defaultsConfig = deepClone(onlineParsed);
    } catch (err) {
      console.warn("[Balance] Não foi possível carregar ./balance.json:", err);
    }

    const draft = ignoreLocalDraft ? null : loadLocalDraft();
    const recentPub = ignoreLocalDraft ? null : loadRecentPublish();

    if (draft) {
      config = draft;
      setSourceStatus("Rascunho local restaurado", "warn");
      setDirty(true);
    } else if (recentPub) {
      // Se o online ja alcançou o que foi publicado recentemente, limpa o cache temporario
      if (onlineParsed && JSON.stringify(onlineParsed) === JSON.stringify(recentPub)) {
        try { localStorage.removeItem(RECENT_PUBLISH_KEY); } catch {}
        config = onlineParsed;
        setSourceStatus("balance.json online", "ok");
      } else {
        config = recentPub;
        setSourceStatus("Publicado agora (aguardando deploy)", "ok");
      }
      setDirty(false);
    } else if (onlineParsed) {
      config = onlineParsed;
      setSourceStatus("balance.json online", "ok");
      setDirty(false);
    } else {
      setSourceStatus("Aguardando Unity...", "warn");
      return;
    }

    renderAllEditors();
    if (unityReady) pushBalanceToUnity(true);
  }

  // =========================================================================
  // TELEMETRIA AO VIVO
  // =========================================================================
  function renderTelemetry(t) {
    if (!t) return;
    $("#tel-goo").textContent = formatCompact(t.goo);
    $("#tel-click").textContent = `${formatCompact(t.clickValue)} / ${formatCompact(t.critClickValue)}`;
    $("#tel-crit").textContent = `${(t.critChance * 100).toFixed(2)}%`;
    $("#tel-afk").textContent = `${formatCompact(t.gooPerSecond)}/s`;
    $("#tel-mult").textContent = `x${(t.effectiveMultiplier || 1).toFixed(2)}`;
    $("#tel-care").textContent = `${Math.round(t.hunger * 100)}% / ${Math.round(t.fun * 100)}% / ${Math.round(t.hygiene * 100)}%`;

    if (t.isEuphoriaActive) {
      $("#tel-euphoria").textContent = `${t.isEuphoriaAdBoost ? "ATIVA x4" : "ATIVA"} (${formatDuration(t.euphoriaRemainingSec)})`;
    } else {
      $("#tel-euphoria").textContent = "Inativa";
    }
    $("#tel-ad").textContent = t.nextAdRewardLabel || "—";

    const foodsWrap = $("#tel-foods");
    if (t.activeFoods && t.activeFoods.length > 0) {
      foodsWrap.classList.remove("hidden");
      foodsWrap.innerHTML = t.activeFoods
        .map((b) => {
          const info = FOOD_EFFECTS[b.effectKind] || { label: `Efeito #${b.effectKind}`, unit: "", scale: 1 };
          const val = cleanFloat(b.value * info.scale, 2);
          const rar = FOOD_RARITIES[b.tierIndex] || "";
          return `<span class="pill pill-accent">${info.label}: +${val}${info.unit} ${rar ? `(${rar})` : ""} · ${formatDuration(b.remainingSeconds)}</span>`;
        })
        .join("");
    } else {
      foodsWrap.classList.add("hidden");
      foodsWrap.innerHTML = "";
    }

    // Sincroniza sliders de cuidados apenas se o GD não estiver arrastando
    if (!careSlidersDirty) {
      const hPct = Math.round(t.hunger * 100);
      const fPct = Math.round(t.fun * 100);
      const hyPct = Math.round(t.hygiene * 100);
      $("#test-hunger").value = Math.min(150, Math.max(0, hPct));
      $("#lbl-hunger").textContent = `${hPct}%`;
      $("#test-fun").value = Math.min(100, Math.max(0, fPct));
      $("#lbl-fun").textContent = `${fPct}%`;
      $("#test-hygiene").value = Math.min(100, Math.max(0, hyPct));
      $("#lbl-hygiene").textContent = `${hyPct}%`;
    }

    if (!presentInputsDirty) {
      $("#test-present-enabled").checked = !!t.presentEnabled;
      $("#test-present-interval").value = cleanFloat(t.presentInterval, 1);
      $("#test-present-mult").value = cleanFloat(t.presentBonusMultiplier, 1);
      $("#test-present-dur").value = cleanFloat(t.presentBonusDuration, 1);
    }

    // Atualiza badges de níveis na aba de pulos rápidos
    if (t.rooms) {
      t.rooms.forEach((r) => {
        const badge = $(`#jump-room-cur-${r.roomKind}`);
        if (badge) badge.textContent = `Atual: Nv.${r.level}${r.unlocked ? "" : " (Bloq.)"}`;
      });
    }
    if (t.furniture) {
      t.furniture.forEach((f) => {
        const badge = $(`#jump-furn-cur-${f.furnitureKind}`);
        if (badge) badge.textContent = `Atual: Nv.${f.level}/${f.maxLevel}`;
      });
    }
  }

  // =========================================================================
  // FÓRMULAS (ESPELHAM EXATAMENTE O C# DO FURNITUREMANAGER)
  // =========================================================================
  function calcRoomFormula(room, level) {
    const cost = level <= 1 ? 0 : Math.max(0, room.baseCost) * Math.pow(Math.max(1, room.costGrowth), level - 2);
    const baseClick = Math.max(1, level) * Math.max(0.01, room.baseClickPerLevel);
    return { cost, value: baseClick };
  }

  function calcFurnitureFormula(f, level) {
    if (level <= 0) return { cost: 0, value: 0 };
    const cost = Math.ceil(Math.max(0, f.baseCost) * Math.pow(Math.max(1, f.costGrowth), level - 1));
    const slot = f.furnitureKind % 3;
    let value = 0;
    if (slot === 0) {
      value = Math.max(0, f.effectBase) * Math.pow(Math.max(1, f.effectGrowth), level - 1);
    } else if (slot === 1) {
      value = Math.pow(Math.max(1, f.effectBase), level) - 1;
    } else {
      value = Math.min(1, level * Math.max(0, f.effectBase));
    }
    return { cost, value };
  }

  function getManualMap(list) {
    const map = new Map();
    if (Array.isArray(list)) {
      list.forEach((entry) => {
        if (entry && Number.isFinite(entry.level)) map.set(entry.level, entry);
      });
    }
    return map;
  }

  function setManualLevel(target, level, cost, value) {
    if (!Array.isArray(target.manualLevels)) target.manualLevels = [];
    const existing = target.manualLevels.find((e) => e.level === level);
    if (existing) {
      existing.cost = cleanFloat(cost, 6);
      existing.value = cleanFloat(value, 6);
    } else {
      target.manualLevels.push({ level, cost: cleanFloat(cost, 6), value: cleanFloat(value, 6) });
      target.manualLevels.sort((a, b) => a.level - b.level);
    }
  }

  // =========================================================================
  // RENDERIZAÇÃO DAS ABAS
  // =========================================================================
  function renderAllEditors() {
    if (!config) return;
    renderTestingJumpCards();
    renderGlobalEditor();
    renderRoomSubtabs();
    renderRoomEditor();
    renderFurnitureSubtabs();
    renderFurnitureEditor();
    renderFoodsEditor();
    renderStickersEditor();
    renderPacksAndSkinsEditor();
  }

  // --- ABA 1: CARDS DE PULO RÁPIDO (CÔMODOS & MÓVEIS) ---
  function renderTestingJumpCards() {
    const roomsRoot = $("#test-rooms-jump");
    roomsRoot.innerHTML = config.rooms
      .map(
        (r) => `
      <div class="jump-item">
        <div class="jump-item-head">
          <span>${r.roomName}</span>
          <span class="hint" id="jump-room-cur-${r.roomKind}">Atual: Nv.1</span>
        </div>
        <div class="jump-item-controls">
          <input type="number" id="jump-room-val-${r.roomKind}" value="1" min="1" max="${r.maxLevel}" />
          <button class="btn btn-secondary" data-jump-room="${r.roomKind}">Pular</button>
        </div>
      </div>`
      )
      .join("");

    $$("[data-jump-room]", roomsRoot).forEach((btn) => {
      btn.addEventListener("click", () => {
        const roomKind = Number(btn.dataset.jumpRoom);
        const level = Math.max(1, Number($(`#jump-room-val-${roomKind}`).value) || 1);
        const keepFurniture = $("#test-keep-furniture").checked;
        sendToUnity("SetRoomLevel", JSON.stringify({ roomKind, level, keepFurniture }));
      });
    });

    const furnRoot = $("#test-furniture-jump");
    furnRoot.innerHTML = config.furniture
      .map(
        (f) => `
      <div class="jump-item">
        <div class="jump-item-head">
          <span>${f.furnitureName}</span>
          <span class="hint" id="jump-furn-cur-${f.furnitureKind}">Atual: Nv.0</span>
        </div>
        <div class="jump-item-controls">
          <input type="number" id="jump-furn-val-${f.furnitureKind}" value="0" min="0" max="${f.levelCap}" />
          <button class="btn btn-secondary" data-jump-furn="${f.furnitureKind}">Pular</button>
        </div>
      </div>`
      )
      .join("");

    $$("[data-jump-furn]", furnRoot).forEach((btn) => {
      btn.addEventListener("click", () => {
        const furnitureKind = Number(btn.dataset.jumpFurn);
        const level = Math.max(0, Number($(`#jump-furn-val-${furnitureKind}`).value) || 0);
        sendToUnity("SetFurnitureLevel", JSON.stringify({ furnitureKind, level }));
      });
    });
  }

  // --- ABA 2: GLOBAL ---
  function renderGlobalEditor() {
    const g = config.global;
    const fields = [
      { key: "baseGooPerClick", label: "Gosma Base por Clique (Nv.1)", step: "0.1", min: 0.01, scale: 1 },
      { key: "critMultiplier", label: "Multiplicador do Crítico (ex: 5x)", step: "0.5", min: 1, scale: 1 },
      { key: "maxHungerEatMargin", label: "Margem de Bloqueio da Fome (%)", step: "1", min: 0, max: 50, scale: 100, hint: "4% = só come abaixo de 96% (146% c/ Fruta)" },
      { key: "euphoriaTriggerThreshold", label: "Limiar p/ Disparar Euforia (%)", step: "1", min: 90, max: 100, scale: 100 },
      { key: "euphoriaDurationHours", label: "Duração da Euforia (horas)", step: "0.5", min: 0.1, scale: 1 },
      { key: "hungerDecayPerHour", label: "Decaimento Fome / hora (%)", step: "1", min: 0, scale: 100 },
      { key: "funDecayPerHour", label: "Decaimento Diversão / hora (%)", step: "1", min: 0, scale: 100 },
      { key: "hygieneDecayPerHour", label: "Decaimento Higiene / hora (%)", step: "1", min: 0, scale: 100 },
      { key: "presentSpawnInterval", label: "Intervalo do Presente (seg)", step: "1", min: 1, scale: 1 },
      { key: "presentBonusMultiplier", label: "Multiplicador do Presente (x)", step: "10", min: 1, scale: 1 },
      { key: "presentBonusDuration", label: "Duração Bônus do Presente (seg)", step: "0.5", min: 0.5, scale: 1 },
    ];

    const root = $("#global-editor");
    root.innerHTML =
      fields
        .map(
          (f) => `
      <label class="field">
        <span>${f.label}</span>
        <input type="number" data-global-key="${f.key}" data-scale="${f.scale}"
          value="${cleanFloat(g[f.key] * f.scale, 4)}" step="${f.step}" min="${f.min}" ${f.max !== undefined ? `max="${f.max}"` : ""} />
        ${f.hint ? `<span class="hint small">${f.hint}</span>` : ""}
      </label>`
        )
        .join("") +
      `<label class="field checkbox-field">
        <input type="checkbox" id="global-present-enabled" ${g.presentEnabled ? "checked" : ""} />
        <span>Presente habilitado por padrão</span>
      </label>`;

    $$("[data-global-key]", root).forEach((inp) => {
      inp.addEventListener("input", () => {
        const key = inp.dataset.globalKey;
        const scale = Number(inp.dataset.scale) || 1;
        const val = parseFloat(inp.value);
        if (Number.isFinite(val)) {
          config.global[key] = cleanFloat(val / scale, 6);
          onConfigEdited();
        }
      });
    });

    $("#global-present-enabled", root).addEventListener("change", (e) => {
      config.global.presentEnabled = e.target.checked;
      onConfigEdited();
    });
  }

  // --- ABA 3: CÔMODOS (FÓRMULA / MANUAL INDIVIDUAL) ---
  function renderRoomSubtabs() {
    const bar = $("#room-subtabs");
    bar.innerHTML = config.rooms
      .map(
        (r) => `
      <button class="subtab ${r.roomKind === selectedRoomKind ? "active" : ""}" data-select-room="${r.roomKind}">
        ${r.roomName}
        <span class="mode-tag ${r.useManualTable ? "manual" : ""}">${r.useManualTable ? "Manual" : "Fórmula"}</span>
      </button>`
      )
      .join("");

    $$("[data-select-room]", bar).forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedRoomKind = Number(btn.dataset.selectRoom);
        renderRoomSubtabs();
        renderRoomEditor();
      });
    });
  }

  function renderRoomEditor() {
    const room = config.rooms.find((r) => r.roomKind === selectedRoomKind) || config.rooms[0];
    if (!room) return;
    const root = $("#room-editor-root");
    const ranges = [
      { label: "Nv. 1–25", start: 1, end: 25 },
      { label: "Nv. 26–50", start: 26, end: 50 },
      { label: "Nv. 51–75", start: 51, end: 75 },
      { label: "Nv. 76–100", start: 76, end: Math.max(76, room.maxLevel) },
    ];
    const activeRange = ranges[roomTableRange] || ranges[0];
    const manualMap = getManualMap(room.manualLevels);

    const rowsHtml = [];
    for (let lvl = activeRange.start; lvl <= Math.min(activeRange.end, room.maxLevel); lvl++) {
      const f = calcRoomFormula(room, lvl);
      const m = manualMap.get(lvl);
      const effCost = room.useManualTable && m ? m.cost : f.cost;
      const effVal = room.useManualTable && m ? m.value : f.value;

      if (room.useManualTable) {
        rowsHtml.push(`
          <tr>
            <td><strong>Nv. ${lvl}</strong>${m ? ' <span class="pill pill-warn">Manual</span>' : ""}</td>
            <td>${lvl === 1 ? "—" : `<input type="number" data-rm-lvl="${lvl}" data-rm-field="cost" value="${cleanFloat(effCost, 2)}" min="0" step="any" />`}</td>
            <td><input type="number" data-rm-lvl="${lvl}" data-rm-field="value" value="${cleanFloat(effVal, 2)}" min="0" step="any" /></td>
            <td class="hint">${lvl === 1 ? "Inicial" : formatCompact(effCost)}</td>
          </tr>`);
      } else {
        rowsHtml.push(`
          <tr>
            <td><strong>Nv. ${lvl}</strong></td>
            <td>${lvl === 1 ? "Inicial (0)" : formatCompact(f.cost)}</td>
            <td>+${formatCompact(f.value)} / clique</td>
            <td class="hint">${lvl === 1 ? "—" : f.cost.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}</td>
          </tr>`);
      }
    }

    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <h2>${room.roomName}</h2>
          <div class="mode-switch">
            <button class="mode-btn ${!room.useManualTable ? "active" : ""}" data-room-mode="formula">Modo Fórmula</button>
            <button class="mode-btn manual ${room.useManualTable ? "active" : ""}" data-room-mode="manual">Modo Tabela Manual</button>
          </div>
        </div>

        <div class="form-grid-3">
          <label class="field">
            <span>Nível Máximo</span>
            <input type="number" id="rm-maxLevel" value="${room.maxLevel}" min="1" max="500" />
          </label>
          <label class="field">
            <span>Nível p/ Desbloquear ${room.roomKind === 0 ? "(sempre livre)" : "(na sala anterior)"}</span>
            <input type="number" id="rm-unlock" value="${room.unlockRequirementLevel}" min="0" ${room.roomKind === 0 ? "disabled" : ""} />
          </label>
          <label class="field">
            <span>Cap ganho p/ móveis por nível</span>
            <input type="number" id="rm-gain" value="${room.maxLevelGainPerComodo}" min="1" />
          </label>
        </div>

        <div class="divider"></div>

        <div class="form-grid-3">
          <label class="field">
            <span>Custo Base (p/ Nv.2)</span>
            <input type="number" id="rm-baseCost" value="${cleanFloat(room.baseCost, 4)}" min="0" step="any" />
          </label>
          <label class="field">
            <span>Fator de Crescimento do Custo</span>
            <input type="number" id="rm-costGrowth" value="${cleanFloat(room.costGrowth, 4)}" min="1" step="0.05" />
          </label>
          <label class="field">
            <span>Clique-Base por Nível</span>
            <input type="number" id="rm-clickPerLvl" value="${cleanFloat(room.baseClickPerLevel, 4)}" min="0.01" step="0.1" />
          </label>
        </div>
        <p class="hint">
          Fórmula: <code>Custo(Nv) = CustoBase × Crescimento^(Nv - 2)</code> · <code>CliqueBase(Nv) = Nv × CliqueBasePorNível</code>
          ${room.useManualTable ? " · <strong>No Modo Manual</strong>, qualquer nível não editado usa a fórmula acima como fallback." : ""}
        </p>

        <div class="card-head">
          <div class="chip-row">
            ${ranges
              .map(
                (rg, i) =>
                  `<button class="chip ${i === roomTableRange ? "btn-secondary" : ""}" data-rm-range="${i}">${rg.label}</button>`
              )
              .join("")}
          </div>
          ${
            room.useManualTable
              ? `<div class="btn-row">
                  <button class="btn btn-secondary" id="btn-rm-fill-formula">Preencher Tabela c/ Fórmula Atual</button>
                  <button class="btn btn-ghost" id="btn-rm-clear-manual">Limpar Overrides (${room.manualLevels.length})</button>
                </div>`
              : ""
          }
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Nível</th>
                <th>Custo p/ Subir</th>
                <th>Clique-Base</th>
                <th>Resumo</th>
              </tr>
            </thead>
            <tbody>${rowsHtml.join("")}</tbody>
          </table>
        </div>
      </div>`;

    $$("[data-room-mode]", root).forEach((btn) => {
      btn.addEventListener("click", () => {
        room.useManualTable = btn.dataset.roomMode === "manual";
        renderRoomSubtabs();
        renderRoomEditor();
        onConfigEdited();
      });
    });

    $$("[data-rm-range]", root).forEach((btn) => {
      btn.addEventListener("click", () => {
        roomTableRange = Number(btn.dataset.rmRange);
        renderRoomEditor();
      });
    });

    const bindRoomNum = (id, prop, isInt = false) => {
      const el = $(id, root);
      if (!el) return;
      el.addEventListener("input", () => {
        const v = isInt ? parseInt(el.value, 10) : parseFloat(el.value);
        if (Number.isFinite(v)) {
          room[prop] = v;
          onConfigEdited();
          if (!room.useManualTable) updateRoomPreviewOnly();
        }
      });
    };
    bindRoomNum("#rm-maxLevel", "maxLevel", true);
    bindRoomNum("#rm-unlock", "unlockRequirementLevel", true);
    bindRoomNum("#rm-gain", "maxLevelGainPerComodo", true);
    bindRoomNum("#rm-baseCost", "baseCost");
    bindRoomNum("#rm-costGrowth", "costGrowth");
    bindRoomNum("#rm-clickPerLvl", "baseClickPerLevel");

    function updateRoomPreviewOnly() {
      const tbody = $("tbody", root);
      if (!tbody || room.useManualTable) return;
      const rows = [];
      for (let lvl = activeRange.start; lvl <= Math.min(activeRange.end, room.maxLevel); lvl++) {
        const f = calcRoomFormula(room, lvl);
        rows.push(`
          <tr>
            <td><strong>Nv. ${lvl}</strong></td>
            <td>${lvl === 1 ? "Inicial (0)" : formatCompact(f.cost)}</td>
            <td>+${formatCompact(f.value)} / clique</td>
            <td class="hint">${lvl === 1 ? "—" : f.cost.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}</td>
          </tr>`);
      }
      tbody.innerHTML = rows.join("");
    }

    if (room.useManualTable) {
      $$("[data-rm-lvl]", root).forEach((inp) => {
        inp.addEventListener("change", () => {
          const lvl = Number(inp.dataset.rmLvl);
          const f = calcRoomFormula(room, lvl);
          const cur = manualMap.get(lvl) || { cost: f.cost, value: f.value };
          const val = parseFloat(inp.value);
          if (!Number.isFinite(val)) return;
          const nextCost = inp.dataset.rmField === "cost" ? Math.max(0, val) : cur.cost;
          const nextVal = inp.dataset.rmField === "value" ? Math.max(0, val) : cur.value;
          setManualLevel(room, lvl, nextCost, nextVal);
          manualMap.set(lvl, { level: lvl, cost: nextCost, value: nextVal });
          onConfigEdited();
        });
      });

      $("#btn-rm-fill-formula", root)?.addEventListener("click", () => {
        room.manualLevels = [];
        for (let lvl = 1; lvl <= room.maxLevel; lvl++) {
          const f = calcRoomFormula(room, lvl);
          room.manualLevels.push({ level: lvl, cost: cleanFloat(f.cost, 2), value: cleanFloat(f.value, 4) });
        }
        renderRoomEditor();
        onConfigEdited();
        toast(`Tabela manual de ${room.roomName} preenchida com a fórmula (Nv.1 a ${room.maxLevel}).`);
      });

      $("#btn-rm-clear-manual", root)?.addEventListener("click", () => {
        room.manualLevels = [];
        renderRoomEditor();
        onConfigEdited();
        toast(`Overrides manuais de ${room.roomName} limpos.`, "info");
      });
    }
  }

  // --- ABA 4: MÓVEIS (FÓRMULA / MANUAL INDIVIDUAL) ---
  function renderFurnitureSubtabs() {
    const bar = $("#furniture-subtabs");
    const roomNames = { 0: "Quarto", 1: "Cozinha", 2: "Banheiro" };
    bar.innerHTML = config.furniture
      .map(
        (f) => `
      <button class="subtab ${f.furnitureKind === selectedFurnitureKind ? "active" : ""}" data-select-furn="${f.furnitureKind}">
        ${f.furnitureName} <span class="hint small">(${roomNames[f.roomKind] || ""})</span>
        <span class="mode-tag ${f.useManualTable ? "manual" : ""}">${f.useManualTable ? "Manual" : "Fórmula"}</span>
      </button>`
      )
      .join("");

    $$("[data-select-furn]", bar).forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedFurnitureKind = Number(btn.dataset.selectFurn);
        renderFurnitureSubtabs();
        renderFurnitureEditor();
      });
    });
  }

  function renderFurnitureEditor() {
    const furn = config.furniture.find((f) => f.furnitureKind === selectedFurnitureKind) || config.furniture[0];
    if (!furn) return;
    const root = $("#furniture-editor-root");
    const slot = furn.furnitureKind % 3;
    const slotMeta =
      slot === 0
        ? {
            typeName: "Produção AFK (Gosma/s)",
            baseLabel: "Gosma/s no Nv.1",
            baseScale: 1,
            showGrowth: true,
            growthLabel: "Fator de Crescimento AFK",
            valueCol: "Gosma / seg",
            manualScale: 1,
            formulaDesc: "Efeito(Nv) = Base × Crescimento^(Nv - 1)",
            formatVal: (v) => `${formatCompact(v)} / s`,
          }
        : slot === 1
        ? {
            typeName: "Bônus de Clique (%)",
            baseLabel: "Base Exponencial (padrão 1.2 → 1.2^Nv - 1)",
            baseScale: 1,
            showGrowth: false,
            valueCol: "Bônus de Clique (%)",
            manualScale: 100,
            formulaDesc: "Efeito(Nv) = (Base^Nv - 1) × 100%",
            formatVal: (v) => `+${formatCompact(v * 100)}%`,
          }
        : {
            typeName: "Chance de Crítico (%)",
            baseLabel: "Chance Crítica por Nível (%)",
            baseScale: 100,
            showGrowth: false,
            valueCol: "Chance Crítica (%)",
            manualScale: 100,
            formulaDesc: "Efeito(Nv) = Nv × (% por nível)",
            formatVal: (v) => `+${(v * 100).toFixed(2)}%`,
          };

    const ranges = [
      { label: "Nv. 1–25", start: 1, end: 25 },
      { label: "Nv. 26–50", start: 26, end: 50 },
      { label: "Nv. 51–75", start: 51, end: 75 },
      { label: "Nv. 76–100", start: 76, end: Math.max(76, furn.levelCap) },
    ];
    const activeRange = ranges[furnitureTableRange] || ranges[0];
    const manualMap = getManualMap(furn.manualLevels);

    const rowsHtml = [];
    for (let lvl = activeRange.start; lvl <= Math.min(activeRange.end, furn.levelCap); lvl++) {
      const f = calcFurnitureFormula(furn, lvl);
      const m = manualMap.get(lvl);
      const effCost = furn.useManualTable && m ? m.cost : f.cost;
      const effVal = furn.useManualTable && m ? m.value : f.value;

      if (furn.useManualTable) {
        rowsHtml.push(`
          <tr>
            <td><strong>Nv. ${lvl}</strong>${m ? ' <span class="pill pill-warn">Manual</span>' : ""}</td>
            <td><input type="number" data-fm-lvl="${lvl}" data-fm-field="cost" value="${cleanFloat(effCost, 2)}" min="0" step="any" /></td>
            <td><input type="number" data-fm-lvl="${lvl}" data-fm-field="value" value="${cleanFloat(effVal * slotMeta.manualScale, 4)}" min="0" step="any" /></td>
            <td class="hint">${formatCompact(effCost)} · ${slotMeta.formatVal(effVal)}</td>
          </tr>`);
      } else {
        rowsHtml.push(`
          <tr>
            <td><strong>Nv. ${lvl}</strong></td>
            <td>${formatCompact(f.cost)}</td>
            <td>${slotMeta.formatVal(f.value)}</td>
            <td class="hint">${f.cost.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}</td>
          </tr>`);
      }
    }

    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h2>${furn.furnitureName}</h2>
            <span class="hint">${slotMeta.typeName}</span>
          </div>
          <div class="mode-switch">
            <button class="mode-btn ${!furn.useManualTable ? "active" : ""}" data-furn-mode="formula">Modo Fórmula</button>
            <button class="mode-btn manual ${furn.useManualTable ? "active" : ""}" data-furn-mode="manual">Modo Tabela Manual</button>
          </div>
        </div>

        <div class="form-grid-4">
          <label class="field">
            <span>Desbloqueia no Cômodo Nv.</span>
            <input type="number" id="fm-unlock" value="${furn.unlockLevel}" min="1" />
          </label>
          <label class="field">
            <span>Cap Máximo do Móvel</span>
            <input type="number" id="fm-cap" value="${furn.levelCap}" min="1" max="500" />
          </label>
          <label class="field">
            <span>Custo Base (Nv.1)</span>
            <input type="number" id="fm-baseCost" value="${cleanFloat(furn.baseCost, 4)}" min="0" step="any" />
          </label>
          <label class="field">
            <span>Crescimento do Custo</span>
            <input type="number" id="fm-costGrowth" value="${cleanFloat(furn.costGrowth, 4)}" min="1" step="0.05" />
          </label>
        </div>

        <div class="form-grid-2">
          <label class="field">
            <span>${slotMeta.baseLabel}</span>
            <input type="number" id="fm-effectBase" value="${cleanFloat(furn.effectBase * slotMeta.baseScale, 4)}" min="0" step="any" />
          </label>
          ${
            slotMeta.showGrowth
              ? `<label class="field">
                  <span>${slotMeta.growthLabel}</span>
                  <input type="number" id="fm-effectGrowth" value="${cleanFloat(furn.effectGrowth, 4)}" min="1" step="0.05" />
                </label>`
              : ""
          }
        </div>

        <p class="hint">
          Fórmula: <code>Custo(Nv) = ceil(CustoBase × Crescimento^(Nv - 1))</code> · <code>${slotMeta.formulaDesc}</code>
          ${furn.useManualTable ? " · <strong>No Modo Manual</strong>, níveis sem override usam a fórmula." : ""}
        </p>

        <div class="card-head">
          <div class="chip-row">
            ${ranges
              .map(
                (rg, i) =>
                  `<button class="chip ${i === furnitureTableRange ? "btn-secondary" : ""}" data-fm-range="${i}">${rg.label}</button>`
              )
              .join("")}
          </div>
          ${
            furn.useManualTable
              ? `<div class="btn-row">
                  <button class="btn btn-secondary" id="btn-fm-fill-formula">Preencher Tabela c/ Fórmula Atual</button>
                  <button class="btn btn-ghost" id="btn-fm-clear-manual">Limpar Overrides (${furn.manualLevels.length})</button>
                </div>`
              : ""
          }
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Nível</th>
                <th>Custo</th>
                <th>${slotMeta.valueCol}</th>
                <th>Resumo</th>
              </tr>
            </thead>
            <tbody>${rowsHtml.join("")}</tbody>
          </table>
        </div>
      </div>`;

    $$("[data-furn-mode]", root).forEach((btn) => {
      btn.addEventListener("click", () => {
        furn.useManualTable = btn.dataset.furnMode === "manual";
        renderFurnitureSubtabs();
        renderFurnitureEditor();
        onConfigEdited();
      });
    });

    $$("[data-fm-range]", root).forEach((btn) => {
      btn.addEventListener("click", () => {
        furnitureTableRange = Number(btn.dataset.fmRange);
        renderFurnitureEditor();
      });
    });

    function updateFurniturePreviewOnly() {
      const tbody = $("tbody", root);
      if (!tbody || furn.useManualTable) return;
      const rows = [];
      for (let lvl = activeRange.start; lvl <= Math.min(activeRange.end, furn.levelCap); lvl++) {
        const f = calcFurnitureFormula(furn, lvl);
        rows.push(`
          <tr>
            <td><strong>Nv. ${lvl}</strong></td>
            <td>${formatCompact(f.cost)}</td>
            <td>${slotMeta.formatVal(f.value)}</td>
            <td class="hint">${f.cost.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}</td>
          </tr>`);
      }
      tbody.innerHTML = rows.join("");
    }

    const bindFurnNum = (id, prop, isInt = false, scale = 1) => {
      const el = $(id, root);
      if (!el) return;
      el.addEventListener("input", () => {
        const v = isInt ? parseInt(el.value, 10) : parseFloat(el.value);
        if (Number.isFinite(v)) {
          furn[prop] = isInt ? v : cleanFloat(v / scale, 6);
          onConfigEdited();
          if (!furn.useManualTable) updateFurniturePreviewOnly();
        }
      });
    };
    bindFurnNum("#fm-unlock", "unlockLevel", true);
    bindFurnNum("#fm-cap", "levelCap", true);
    bindFurnNum("#fm-baseCost", "baseCost");
    bindFurnNum("#fm-costGrowth", "costGrowth");
    bindFurnNum("#fm-effectBase", "effectBase", false, slotMeta.baseScale);
    bindFurnNum("#fm-effectGrowth", "effectGrowth");

    if (furn.useManualTable) {
      $$("[data-fm-lvl]", root).forEach((inp) => {
        inp.addEventListener("change", () => {
          const lvl = Number(inp.dataset.fmLvl);
          const f = calcFurnitureFormula(furn, lvl);
          const cur = manualMap.get(lvl) || { cost: f.cost, value: f.value };
          const val = parseFloat(inp.value);
          if (!Number.isFinite(val)) return;
          const nextCost = inp.dataset.fmField === "cost" ? Math.max(0, val) : cur.cost;
          const nextVal = inp.dataset.fmField === "value" ? Math.max(0, val / slotMeta.manualScale) : cur.value;
          setManualLevel(furn, lvl, nextCost, nextVal);
          manualMap.set(lvl, { level: lvl, cost: nextCost, value: nextVal });
          onConfigEdited();
        });
      });

      $("#btn-fm-fill-formula", root)?.addEventListener("click", () => {
        furn.manualLevels = [];
        for (let lvl = 1; lvl <= furn.levelCap; lvl++) {
          const f = calcFurnitureFormula(furn, lvl);
          furn.manualLevels.push({ level: lvl, cost: cleanFloat(f.cost, 2), value: cleanFloat(f.value, 6) });
        }
        renderFurnitureEditor();
        onConfigEdited();
        toast(`Tabela manual de ${furn.furnitureName} preenchida com a fórmula (Nv.1 a ${furn.levelCap}).`);
      });

      $("#btn-fm-clear-manual", root)?.addEventListener("click", () => {
        furn.manualLevels = [];
        renderFurnitureEditor();
        onConfigEdited();
        toast(`Overrides manuais de ${furn.furnitureName} limpos.`, "info");
      });
    }
  }

  // --- ABA 5: COMIDAS ---
  function renderFoodsEditor() {
    const root = $("#foods-editor-root");
    root.innerHTML = config.foods
      .map((food, fi) => {
        const firstEff = food.tiers[0] ? FOOD_EFFECTS[food.tiers[0].effect] : FOOD_EFFECTS[0];
        const rows = food.tiers
          .map((t, ti) => {
            const eff = FOOD_EFFECTS[t.effect] || FOOD_EFFECTS[0];
            const rarName = FOOD_RARITIES[t.rarity] || `Tier ${t.rarity}`;
            const badgeCls = t.rarity === 0 ? "badge-comum" : t.rarity === 1 ? "badge-epico" : "badge-lendario";
            return `
            <tr>
              <td><span class="pill ${badgeCls}">${rarName}</span></td>
              <td><input type="number" data-food="${fi}" data-tier="${ti}" data-field="price" value="${t.price}" min="0" step="1" /></td>
              <td><input type="number" data-food="${fi}" data-tier="${ti}" data-field="hungerRestore" data-scale="100" value="${cleanFloat(t.hungerRestore * 100, 2)}" min="0" max="100" step="1" /></td>
              <td><input type="number" data-food="${fi}" data-tier="${ti}" data-field="effectValue" data-scale="${eff.scale}" value="${cleanFloat(t.effectValue * eff.scale, 3)}" min="0" step="any" /></td>
              <td>${eff.hasDuration ? `<input type="number" data-food="${fi}" data-tier="${ti}" data-field="effectDurationMinutes" value="${cleanFloat(t.effectDurationMinutes, 2)}" min="0" step="1" />` : `<span class="hint">Instantâneo</span>`}</td>
            </tr>`;
          })
          .join("");

        return `
        <div class="card">
          <div class="card-head">
            <h3>${food.order}. ${food.foodName}</h3>
            <span class="hint">${firstEff.label} (${firstEff.unit || "—"})</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Qualidade</th>
                  <th>Preço (Gosma)</th>
                  <th>Fome (%)</th>
                  <th>Valor do Efeito (${firstEff.unit || "unid."})</th>
                  <th>Duração (min)</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>`;
      })
      .join("");

    $$("[data-food]", root).forEach((inp) => {
      inp.addEventListener("input", () => {
        const fi = Number(inp.dataset.food);
        const ti = Number(inp.dataset.tier);
        const field = inp.dataset.field;
        const scale = Number(inp.dataset.scale) || 1;
        const val = parseFloat(inp.value);
        if (!Number.isFinite(val)) return;
        const tier = config.foods[fi].tiers[ti];
        tier[field] = field === "price" ? Math.max(0, Math.round(val)) : cleanFloat(Math.max(0, val) / scale, 6);
        onConfigEdited();
      });
    });
  }

  // --- ABA 6: STICKERS ---
  function renderStickersEditor() {
    const root = $("#stickers-editor-root");
    const rows = config.stickers
      .map((s, si) => {
        const eff = STICKER_EFFECTS[s.effectKind] || { label: `Efeito #${s.effectKind}`, unit: "%", scale: 100 };
        return `
        <tr>
          <td>
            <strong>${s.order}. ${s.stickerName}</strong>
            <div class="hint small">${eff.label} (${eff.unit})</div>
          </td>
          <td>
            <select data-sticker="${si}" data-field="baseRarity">
              ${STICKER_RARITIES.map((r, ri) => `<option value="${ri}" ${s.baseRarity === ri ? "selected" : ""}>${r}</option>`).join("")}
            </select>
          </td>
          <td><input type="number" data-sticker="${si}" data-field="valueComum" data-scale="${eff.scale}" value="${cleanFloat(s.valueComum * eff.scale, 3)}" min="0" step="any" /></td>
          <td><input type="number" data-sticker="${si}" data-field="valueEpico" data-scale="${eff.scale}" value="${cleanFloat(s.valueEpico * eff.scale, 3)}" min="0" step="any" /></td>
          <td><input type="number" data-sticker="${si}" data-field="valueLendario" data-scale="${eff.scale}" value="${cleanFloat(s.valueLendario * eff.scale, 3)}" min="0" step="any" /></td>
        </tr>`;
      })
      .join("");

    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <h2>Stickers (Raridade Base &amp; Escala Comum → Épico → Lendário)</h2>
          <span class="hint">Valores percentuais editados diretamente em % (ex: 15 = +15%)</span>
        </div>
        <div class="table-wrap" style="max-height: 620px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Sticker &amp; Efeito</th>
                <th>Raridade Base</th>
                <th><span class="pill badge-comum">Comum</span></th>
                <th><span class="pill badge-epico">Épico</span></th>
                <th><span class="pill badge-lendario">Lendário</span></th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;

    $$("[data-sticker]", root).forEach((el) => {
      const ev = el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => {
        const si = Number(el.dataset.sticker);
        const field = el.dataset.field;
        if (field === "baseRarity") {
          config.stickers[si].baseRarity = parseInt(el.value, 10);
        } else {
          const scale = Number(el.dataset.scale) || 1;
          const val = parseFloat(el.value);
          if (!Number.isFinite(val)) return;
          config.stickers[si][field] = cleanFloat(Math.max(0, val) / scale, 6);
        }
        onConfigEdited();
      });
    });
  }

  // --- ABA 7: PACOTES & SKINS ---
  function renderPacksAndSkinsEditor() {
    const p = config.packs;
    const root = $("#packs-editor-root");

    const sumComum = cleanFloat((p.comumChances[0] || 0) + (p.comumChances[1] || 0) + (p.comumChances[2] || 0), 2);
    const sumGolden = cleanFloat((p.goldenChances[0] || 0) + (p.goldenChances[1] || 0) + (p.goldenChances[2] || 0), 2);

    const slimeSkinRows = config.slimeSkins
      .map(
        (sk, idx) => `
      <tr>
        <td><strong>${sk.skinName}</strong> <span class="hint small">(${sk.skinId})</span></td>
        <td><input type="number" data-slime-skin="${idx}" value="${sk.price}" min="0" step="10" /></td>
      </tr>`
      )
      .join("");

    const furnSkinRows = config.furnitureSkins
      .map(
        (sk, idx) => `
      <tr>
        <td>${sk.ownerName}</td>
        <td><strong>${sk.skinName}</strong> <span class="hint small">(${sk.skinId})</span></td>
        <td><input type="number" data-furn-skin="${idx}" value="${sk.price}" min="0" step="10" /></td>
      </tr>`
      )
      .join("");

    root.innerHTML = `
      <div class="card">
        <div class="card-head">
          <h2>Pacotes de Stickers (Preços &amp; Chances de Drop)</h2>
          <span class="hint">Valores em % devem somar 100% em cada pacote</span>
        </div>

        <div class="form-grid-3">
          <label class="field">
            <span>Preço Pacote Comum (Gosma)</span>
            <input type="number" id="pk-comum-price" value="${cleanFloat(p.comumPrice, 2)}" min="0" step="50" />
          </label>
          <label class="field">
            <span>Preço Pacote Golden (Gosma)</span>
            <input type="number" id="pk-golden-price" value="${cleanFloat(p.goldenPrice, 2)}" min="0" step="100" />
          </label>
          <label class="field">
            <span>Cliques p/ Lendário Repetido</span>
            <input type="number" id="pk-dup-clicks" value="${p.legendaryDuplicateClicks}" min="0" step="10" />
          </label>
        </div>

        <div class="divider"></div>

        <div class="form-grid-2">
          <div class="stack-sm">
            <div class="card-head">
              <h3>Chances — Pacote Comum</h3>
              <span id="pk-comum-sum" class="pill ${Math.abs(sumComum - 100) < 0.01 ? "pill-ok" : "pill-danger"}">Soma: ${sumComum}%</span>
            </div>
            <div class="form-grid-3">
              <label class="field"><span>Comum %</span><input type="number" data-pk-chance="comum" data-idx="0" value="${cleanFloat(p.comumChances[0], 2)}" min="0" max="100" step="1" /></label>
              <label class="field"><span>Épico %</span><input type="number" data-pk-chance="comum" data-idx="1" value="${cleanFloat(p.comumChances[1], 2)}" min="0" max="100" step="1" /></label>
              <label class="field"><span>Lendário %</span><input type="number" data-pk-chance="comum" data-idx="2" value="${cleanFloat(p.comumChances[2], 2)}" min="0" max="100" step="1" /></label>
            </div>
          </div>

          <div class="stack-sm">
            <div class="card-head">
              <h3>Chances — Pacote Golden</h3>
              <span id="pk-golden-sum" class="pill ${Math.abs(sumGolden - 100) < 0.01 ? "pill-ok" : "pill-danger"}">Soma: ${sumGolden}%</span>
            </div>
            <div class="form-grid-3">
              <label class="field"><span>Comum %</span><input type="number" data-pk-chance="golden" data-idx="0" value="${cleanFloat(p.goldenChances[0], 2)}" min="0" max="100" step="1" /></label>
              <label class="field"><span>Épico %</span><input type="number" data-pk-chance="golden" data-idx="1" value="${cleanFloat(p.goldenChances[1], 2)}" min="0" max="100" step="1" /></label>
              <label class="field"><span>Lendário %</span><input type="number" data-pk-chance="golden" data-idx="2" value="${cleanFloat(p.goldenChances[2], 2)}" min="0" max="100" step="1" /></label>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Skins de Slime (Preços Fixos)</h2>
          <span class="hint">Preço 0 = skin gratuita/padrão</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Skin</th><th style="width:170px">Preço (Gosma)</th></tr></thead>
            <tbody>${slimeSkinRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Skins de Móveis (Preços Fixos)</h2>
          <div class="inline-form">
            <input type="number" id="bulk-furn-skin-price" placeholder="Preço fixo p/ pagas" min="0" step="50" style="width:165px; flex:none;" />
            <button id="btn-bulk-furn-skin" class="btn btn-secondary">Aplicar em Todas as Pagas</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Móvel</th><th>Skin</th><th style="width:170px">Preço (Gosma)</th></tr></thead>
            <tbody>${furnSkinRows}</tbody>
          </table>
        </div>
      </div>`;

    $("#pk-comum-price", root).addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      if (Number.isFinite(v)) { config.packs.comumPrice = Math.max(0, v); onConfigEdited(); }
    });
    $("#pk-golden-price", root).addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      if (Number.isFinite(v)) { config.packs.goldenPrice = Math.max(0, v); onConfigEdited(); }
    });
    $("#pk-dup-clicks", root).addEventListener("input", (e) => {
      const v = parseInt(e.target.value, 10);
      if (Number.isFinite(v)) { config.packs.legendaryDuplicateClicks = Math.max(0, v); onConfigEdited(); }
    });

    $$("[data-pk-chance]", root).forEach((inp) => {
      inp.addEventListener("input", () => {
        const arr = inp.dataset.pkChance === "comum" ? config.packs.comumChances : config.packs.goldenChances;
        const idx = Number(inp.dataset.idx);
        const val = parseFloat(inp.value);
        if (!Number.isFinite(val)) return;
        arr[idx] = Math.max(0, val);
        const sum = cleanFloat((arr[0] || 0) + (arr[1] || 0) + (arr[2] || 0), 2);
        const pill = $(inp.dataset.pkChance === "comum" ? "#pk-comum-sum" : "#pk-golden-sum", root);
        pill.textContent = `Soma: ${sum}%`;
        pill.className = `pill ${Math.abs(sum - 100) < 0.01 ? "pill-ok" : "pill-danger"}`;
        onConfigEdited();
      });
    });

    $$("[data-slime-skin]", root).forEach((inp) => {
      inp.addEventListener("input", () => {
        const v = parseInt(inp.value, 10);
        if (Number.isFinite(v)) { config.slimeSkins[Number(inp.dataset.slimeSkin)].price = Math.max(0, v); onConfigEdited(); }
      });
    });

    $$("[data-furn-skin]", root).forEach((inp) => {
      inp.addEventListener("input", () => {
        const v = parseInt(inp.value, 10);
        if (Number.isFinite(v)) { config.furnitureSkins[Number(inp.dataset.furnSkin)].price = Math.max(0, v); onConfigEdited(); }
      });
    });

    $("#btn-bulk-furn-skin", root).addEventListener("click", () => {
      const v = parseInt($("#bulk-furn-skin-price", root).value, 10);
      if (!Number.isFinite(v) || v < 0) return toast("Informe um preço válido.", "error");
      config.furnitureSkins.forEach((sk) => {
        if (!sk.skinId.endsWith("_padrao")) sk.price = v;
      });
      renderPacksAndSkinsEditor();
      onConfigEdited();
      toast(`Preço fixo de ${v} gosma aplicado a todas as skins pagas de móveis!`);
    });
  }

  // =========================================================================
  // GITHUB PAGES ONLINE SAVE (GITHUB CONTENTS API)
  // =========================================================================
  function loadGitHubConfig() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(GH_STORAGE_KEY) || "{}");
    } catch { saved = {}; }

    // Auto-detecção quando publicado em https://<owner>.github.io/<repo>/
    if (!saved.owner && window.location.hostname.endsWith(".github.io")) {
      saved.owner = window.location.hostname.replace(".github.io", "");
      const segs = window.location.pathname.split("/").filter(Boolean);
      if (!saved.repo && segs.length > 0) saved.repo = segs[0];
    }
    return {
      owner: saved.owner || "",
      repo: saved.repo || "",
      branch: saved.branch || "main",
      path: saved.path || "balance.json",
      token: saved.token || "",
    };
  }

  function setGhModalError(msg) {
    const el = $("#gh-modal-error");
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.remove("hidden");
    } else {
      el.textContent = "";
      el.classList.add("hidden");
    }
  }

  function openGitHubModal(autoPublishAfterSave = false) {
    pendingPublishAfterConfig = !!autoPublishAfterSave;
    const gh = loadGitHubConfig();
    $("#gh-owner").value = gh.owner;
    $("#gh-repo").value = gh.repo;
    $("#gh-branch").value = gh.branch;
    $("#gh-path").value = gh.path;
    $("#gh-token").value = gh.token;
    setGhModalError("");
    $("#btn-save-gh-config").textContent = pendingPublishAfterConfig
      ? "Salvar Token e Publicar Online"
      : "Salvar Configuração";
    $("#modal-github").classList.remove("hidden");
  }

  function closeGitHubModal() {
    pendingPublishAfterConfig = false;
    setGhModalError("");
    $("#modal-github").classList.add("hidden");
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  const GH_SHA_STORAGE_KEY = "clickergochi_gd_gh_sha_v1";

  function loadTrackedSha(targetKey) {
    try {
      const data = JSON.parse(localStorage.getItem(GH_SHA_STORAGE_KEY) || "null");
      if (data && data.key === targetKey && Date.now() - (data.ts || 0) < 5 * 60 * 1000) {
        return data;
      }
    } catch {}
    return null;
  }

  function saveTrackedSha(targetKey, prevSha, newSha) {
    if (!newSha) return;
    try {
      localStorage.setItem(
        GH_SHA_STORAGE_KEY,
        JSON.stringify({ key: targetKey, prevSha: prevSha || "", newSha, ts: Date.now() })
      );
    } catch {}
  }

  async function fetchFreshGitHubFileSha(gh, headers, useGitTreeFallback = false) {
    const cleanPath = gh.path.replace(/^\/+/, "");
    const repoBase = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`;

    if (useGitTreeFallback) {
      // Fallback direto na árvore Git (nunca fica preso no cache de 60s da Contents API)
      const refResp = await fetch(
        `${repoBase}/git/ref/heads/${encodeURIComponent(gh.branch)}?_=${Date.now()}`,
        { headers, cache: "no-store" }
      );
      if (refResp.ok) {
        const refData = await refResp.json();
        const commitSha = refData?.object?.sha;
        if (commitSha) {
          const treeResp = await fetch(
            `${repoBase}/git/trees/${encodeURIComponent(commitSha)}?recursive=1&_=${Date.now()}`,
            { headers, cache: "no-store" }
          );
          if (treeResp.ok) {
            const treeData = await treeResp.json();
            const item = Array.isArray(treeData.tree)
              ? treeData.tree.find((t) => t.path === cleanPath)
              : null;
            return item ? item.sha : undefined;
          }
        }
      }
    }

    const apiUrl = `${repoBase}/contents/${cleanPath}`;
    const getResp = await fetch(
      `${apiUrl}?ref=${encodeURIComponent(gh.branch)}&_=${Date.now()}`,
      { headers, cache: "no-store" }
    );
    if (getResp.ok) {
      const info = await getResp.json();
      return info.sha;
    }
    if (getResp.status === 404) return undefined;
    const errBody = await getResp.json().catch(() => ({}));
    throw new Error(errBody.message || `Falha ao ler arquivo no GitHub (HTTP ${getResp.status})`);
  }

  async function saveBalanceOnlineGitHub() {
    if (!config) return;
    const gh = loadGitHubConfig();
    if (!gh.owner || !gh.repo || !gh.token) {
      openGitHubModal(true);
      setGhModalError("Cole o Personal Access Token (github_pat_...) abaixo para permitir salvar no GitHub.");
      return;
    }

    const btn = $("#btn-save-online");
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Publicando...";

    try {
      const cleanPath = gh.path.replace(/^\/+/, "");
      const targetKey = `${gh.owner}/${gh.repo}@${gh.branch}:${cleanPath}`;
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${cleanPath}`;
      const headers = {
        Authorization: `Bearer ${gh.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      };

      const prettyJson = JSON.stringify(sanitizeConfig(config), null, 4);
      const encodedContent = utf8ToBase64(prettyJson);

      const doCommit = async (sha) => {
        return fetch(apiUrl, {
          method: "PUT",
          headers: { ...headers, "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            message: `GD Balance update (${new Date().toLocaleString("pt-BR")})`,
            content: encodedContent,
            branch: gh.branch,
            ...(sha ? { sha } : {}),
          }),
        });
      };

      // 1. Busca SHA atual (evitando cache do navegador e respeitando SHA recem-commitado)
      let sha = await fetchFreshGitHubFileSha(gh, headers, false);
      const tracked = loadTrackedSha(targetKey);
      if (tracked && tracked.newSha && sha === tracked.prevSha) {
        sha = tracked.newSha;
      }

      // 2. Faz commit do novo balance.json (com retry automatico em caso de HTTP 409)
      let putResp = await doCommit(sha);
      if (putResp.status === 409) {
        sha = await fetchFreshGitHubFileSha(gh, headers, true);
        putResp = await doCommit(sha);
      }

      if (!putResp.ok) {
        const errBody = await putResp.json().catch(() => ({}));
        throw new Error(errBody.message || `Erro ao salvar no GitHub (HTTP ${putResp.status})`);
      }

      const putData = await putResp.json().catch(() => ({}));
      const newSha = putData?.content?.sha;
      saveTrackedSha(targetKey, sha, newSha);

      clearLocalDraft();
      saveRecentPublish(config);
      setDirty(false);
      setSourceStatus("Salvo Online (GitHub Pages)", "ok");
      toast("Balanceamento salvo online! O GitHub Pages atualizará para todos em ~30–60s.");
    } catch (err) {
      console.error("[GitHub Save] Erro:", err);
      toast(`Erro ao salvar online: ${err.message}`, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }

  // =========================================================================
  // EXPORTAR / IMPORTAR JSON PARA ANDROID
  // =========================================================================
  function exportBalanceJsonForAndroid() {
    if (!config) return;
    const pretty = JSON.stringify(sanitizeConfig(config), null, 4);
    const blob = new Blob([pretty], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "balance.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("balance.json exportado! No Unity: Tools → Clickergochi → Importar Balanceamento (JSON) para Android.");
  }

  function importBalanceJsonFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = sanitizeConfig(JSON.parse(String(reader.result)));
        if (!parsed.global || !Array.isArray(parsed.rooms) || !Array.isArray(parsed.furniture)) {
          throw new Error("Formato de balance.json inválido.");
        }
        config = parsed;
        renderAllEditors();
        setSourceStatus(`Importado: ${file.name}`, "accent");
        saveLocalDraft();
        setDirty(true);
        pushBalanceToUnity(true);
        toast(`Arquivo ${file.name} carregado e aplicado no jogo!`);
      } catch (err) {
        toast(`Erro ao importar JSON: ${err.message}`, "error");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  // =========================================================================
  // WIRE DE EVENTOS DA UI
  // =========================================================================
  function wireEvents() {
    // Abas principais
    $$(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        $$(".tab").forEach((t) => t.classList.remove("active"));
        $$(".tab-panel").forEach((p) => p.classList.remove("active"));
        tab.classList.add("active");
        $(`#tab-${tab.dataset.tab}`).classList.add("active");
      });
    });

    // Ações do topo
    $("#btn-apply-live").addEventListener("click", () => pushBalanceToUnity(false));
    $("#btn-export-android").addEventListener("click", exportBalanceJsonForAndroid);
    $("#btn-save-online").addEventListener("click", saveBalanceOnlineGitHub);
    $("#btn-gh-config").addEventListener("click", () => openGitHubModal(false));
    $("#btn-close-gh-modal").addEventListener("click", closeGitHubModal);
    $("#btn-discard-draft")?.addEventListener("click", () => {
      if (!confirm("Descartar o rascunho local e recarregar o balance.json publicado online?")) return;
      clearLocalDraft();
      loadOnlineBalanceJson(true);
      toast("Rascunho descartado; versão online recarregada.", "info");
    });

    $("#btn-import-json").addEventListener("click", () => $("#file-import-json").click());
    $("#file-import-json").addEventListener("change", (e) => {
      importBalanceJsonFile(e.target.files[0]);
      e.target.value = "";
    });

    $("#btn-save-gh-config").addEventListener("click", async () => {
      const payload = {
        owner: $("#gh-owner").value.trim(),
        repo: $("#gh-repo").value.trim(),
        branch: $("#gh-branch").value.trim() || "main",
        path: $("#gh-path").value.trim() || "balance.json",
        token: $("#gh-token").value.trim(),
      };
      if (!payload.owner || !payload.repo) {
        setGhModalError("Preencha o Usuário (owner) e o Nome do Repositório (repo).");
        return;
      }
      if (!payload.token) {
        setGhModalError("O Personal Access Token está vazio! Gere o token no link abaixo e cole aqui antes de salvar.");
        $("#gh-token").focus();
        return;
      }
      const shouldPublish = pendingPublishAfterConfig;
      localStorage.setItem(GH_STORAGE_KEY, JSON.stringify(payload));
      closeGitHubModal();
      toast("Token e configuração salvos neste navegador!");
      if (shouldPublish) {
        await saveBalanceOnlineGitHub();
      }
    });

    $("#btn-clear-gh-config").addEventListener("click", () => {
      localStorage.removeItem(GH_STORAGE_KEY);
      $("#gh-token").value = "";
      toast("Token removido do navegador.", "info");
    });

    $("#btn-refresh-telemetry").addEventListener("click", () => sendToUnity("RequestTelemetry"));

    // Testes: Gosma
    $("#btn-set-goo").addEventListener("click", () => sendToUnity("SetGoo", $("#test-goo-input").value));
    $("#btn-add-goo").addEventListener("click", () => sendToUnity("AddGoo", $("#test-goo-input").value));
    $$("[data-set-goo]").forEach((btn) =>
      btn.addEventListener("click", () => sendToUnity("SetGoo", btn.dataset.setGoo))
    );
    $$("[data-add-goo]").forEach((btn) =>
      btn.addEventListener("click", () => sendToUnity("AddGoo", btn.dataset.addGoo))
    );

    // Testes: Cuidados & Euforia
    const wireSlider = (id, lblId) => {
      const el = $(id);
      el.addEventListener("input", () => {
        careSlidersDirty = true;
        $(lblId).textContent = `${el.value}%`;
      });
    };
    wireSlider("#test-hunger", "#lbl-hunger");
    wireSlider("#test-fun", "#lbl-fun");
    wireSlider("#test-hygiene", "#lbl-hygiene");

    $("#btn-apply-care").addEventListener("click", () => {
      careSlidersDirty = false;
      sendToUnity(
        "SetCareValues",
        JSON.stringify({
          hunger: Number($("#test-hunger").value) / 100,
          fun: Number($("#test-fun").value) / 100,
          hygiene: Number($("#test-hygiene").value) / 100,
        })
      );
    });

    $$("[data-care-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        careSlidersDirty = false;
        const [h, f, hy] = btn.dataset.carePreset.split(",").map(Number);
        sendToUnity("SetCareValues", JSON.stringify({ hunger: h / 100, fun: f / 100, hygiene: hy / 100 }));
      });
    });

    $("#btn-clear-foods").addEventListener("click", () => sendToUnity("ClearActiveFoods"));
    $("#btn-euphoria-on").addEventListener("click", () =>
      sendToUnity("SetEuphoria", JSON.stringify({ active: true, adBoost: false, durationHours: -1 }))
    );
    $("#btn-euphoria-x4").addEventListener("click", () =>
      sendToUnity("SetEuphoria", JSON.stringify({ active: true, adBoost: true, durationHours: -1 }))
    );
    $("#btn-euphoria-off").addEventListener("click", () =>
      sendToUnity("SetEuphoria", JSON.stringify({ active: false, adBoost: false, durationHours: 0 }))
    );

    // Testes: Presente Voador
    ["#test-present-enabled", "#test-present-interval", "#test-present-mult", "#test-present-dur"].forEach((sel) => {
      $(sel).addEventListener("input", () => (presentInputsDirty = true));
      $(sel).addEventListener("change", () => (presentInputsDirty = true));
    });

    $("#btn-apply-present").addEventListener("click", () => {
      presentInputsDirty = false;
      const enabled = $("#test-present-enabled").checked;
      const intervalSeconds = Math.max(1, Number($("#test-present-interval").value) || 40);
      const bonusMultiplier = Math.max(1, Number($("#test-present-mult").value) || 500);
      const bonusDuration = Math.max(0.5, Number($("#test-present-dur").value) || 7);

      if (config && config.global) {
        config.global.presentEnabled = enabled;
        config.global.presentSpawnInterval = intervalSeconds;
        config.global.presentBonusMultiplier = bonusMultiplier;
        config.global.presentBonusDuration = bonusDuration;
        renderGlobalEditor();
        saveLocalDraft();
        setDirty(true);
      }
      sendToUnity(
        "SetPresentConfig",
        JSON.stringify({ enabled, intervalSeconds, bonusMultiplier, bonusDuration })
      );
    });

    $("#btn-spawn-present").addEventListener("click", () => sendToUnity("SpawnPresentNow"));

    // Testes: Anúncios & Reset 07h
    $("#btn-set-ad-step").addEventListener("click", () =>
      sendToUnity("SetAdNextReward", $("#test-ad-step").value)
    );
    $("#btn-trigger-daily-7h").addEventListener("click", () => sendToUnity("TriggerDailyReset7h"));

    // Resets granulares
    $$("[data-reset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cmd = btn.dataset.reset;
        if (cmd === "ResetPacksConfig" && defaultsConfig && config) {
          config.packs = deepClone(defaultsConfig.packs);
          renderPacksAndSkinsEditor();
          saveLocalDraft();
          setDirty(true);
        }
        sendToUnity(cmd);
      });
    });

    $("#btn-reset-balance-defaults").addEventListener("click", () => {
      if (!confirm("Restaurar TODOS os valores de balanceamento para o padrão original do Unity?")) return;
      if (defaultsConfig) {
        config = deepClone(defaultsConfig);
        renderAllEditors();
        saveLocalDraft();
        setDirty(true);
      }
      sendToUnity("ResetBalanceToDefaults");
    });

    $("#btn-reset-all-save").addEventListener("click", () => {
      if (!confirm("Zerar o save COMPLETO do jogador (gosma, cômodos, móveis, skins, stickers, anúncios)?")) return;
      sendToUnity("ResetAllSave");
    });
  }

  // =========================================================================
  // BOOT
  // =========================================================================
  document.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    loadOnlineBalanceJson();
    bootUnity();
  });
})();

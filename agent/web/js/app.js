import { api, openPaymentUrl } from "./api.js?v=1.0.179-r3";
import { displayVpnServers, normalizeSlot, selectedTitle } from "./servers.js";
import { promotionalPriceLabel } from "./promo-pricing.js";
import { applyPalette, palette } from "./theme.js?v=1.0.179-auto";
import { dockKind, formatExpireDate, hasVpnAccess, isUnlimitedLike, planLabel } from "./subscription.js";
import { mountToggleSnake, SNAKE_MIN_VISIBLE_MS, toggleMarkup } from "./toggle.js";
import { maskLog } from "./slang.js?v=1.0.179-auto";

let stopSnake = () => {};
const LOG_ENABLED = true;
const rememberedLogin = readRememberedLogin();

const state = {
  theme: null,
  mode: localStorage.getItem("sv-mode") || "light",
  view: "boot",
  tab: "login",
  step: "auth",
  email: rememberedLogin.email || "",
  password: rememberedLogin.password || "",
  referral: "",
  showPass: false,
  remember: readStorage(localStorage, "sv-remember") !== "0",
  forgotEmail: "",
  forgotSent: false,
  regDone: false,
  error: "",
  loading: false,
  splash: false,
  splashDone: false,
  splashLine: "",
  gateLine: "",
  channelReady: false,
  callInOn: false,
  callInWait: false,
  callInLine: "",
  ruDelivery: "waiting",
  session: null,
  profile: null,
  profileError: "",
  restoreAvailable: false,
  connected: false,
  connecting: false,
  disconnecting: false,
  menu: typeof window.matchMedia === "function" && window.matchMedia("(min-width: 861px)").matches,
  page: null,
  servers: null,
  serverPickPending: false,
  serverError: "",
  referralInfo: null,
  promoCode: "",
  promoMsg: "",
  copyMsg: "",
  shopTier: 3,
  showSubscriptionShop: false,
  paymentBusy: false,
  paymentChoice: null,
  paymentStatus: "idle",
  logText: "",
  logTimer: 0,
  logOpen: false,
  logCopied: false,
  lanUrl: "http://192.168.1.1.silent.vpn",
  lanIp: "192.168.1.1",
  routerName: "Keenetic",
  preview: false,
  dnsPreset: "server",
  dnsCustom: "",
  ruDirect: false,
  dnsMsg: "",
  live: false,
  pressed: false,
  installedVersion: "—",
  update: { phase: "idle" },
};

let updateRequest = false;
const UPDATE_BUSY = new Set(["queued", "checking", "downloading", "verifying", "installing"]);
const updateBusy = () => UPDATE_BUSY.has(state.update.phase);

function updateHtml() {
  const u = state.update;
  const p = ui();
  const colors = `background:${esc(p.updateBarBg || p.fg)};color:${esc(p.updateBarFg || p.bg)}`;
  if (u.phase === "available") return `<button class="dock-pay update-action" style="${colors}" data-act="update-start">${esc(state.theme?.update_bar_label_available || "Доступно обновление")} v${esc(u.version)}</button>`;
  if (updateBusy()) return `<button class="dock-pay update-action" style="${colors}" disabled role="status" aria-live="polite">${esc(u.detail || "Обновление…")}</button>`;
  if (u.phase === "done") return `<p class="hint update-progress" role="status">${esc(u.detail || "Обновление установлено")}</p><button class="dock-pay update-action" data-act="update-reload">Открыть обновлённую панель</button>`;
  if (u.phase === "error") return `<p class="err update-progress" role="status">${esc(u.detail)}</p><button class="dock-pay update-action" data-act="update-check">Повторить проверку обновления</button>`;
  return "";
}

async function checkUpdate(force = false) {
  if (updateRequest || updateBusy() || !api.updateCheck) return;
  updateRequest = true;
  try {
    const running = await api.updateStatus();
    state.update = UPDATE_BUSY.has(running.phase) || (!force && (running.phase === "error" || (running.phase === "done" && running.version !== state.installedVersion)))
      ? running : await api.updateCheck();
  } catch {
    // Offline checks must not hide the account or interrupt a running VPN.
    if (state.page === "about") state.update = {phase:"error",detail:"Не удалось проверить обновление. Повторите попытку."};
  } finally { updateRequest = false; render(); }
}

async function startUpdate() {
  if (updateBusy()) return;
  state.update = {phase:"queued", detail:"Подготовка обновления"};
  render();
  try { state.update = await api.updateStart(); }
  catch (e) { state.update = {phase:"error", detail:e.message || "Не удалось начать обновление"}; }
  render();
}

async function pollUpdate() {
  if (!updateBusy() || updateRequest || document.hidden || !api.updateStatus) return;
  updateRequest = true;
  try { state.update = await api.updateStatus(); }
  catch { /* uhttpd briefly restarts during installation; keep polling */ }
  finally { updateRequest = false; render(); }
}

const $app = document.getElementById("app");
const $chrome = document.getElementById("chrome");
const $studioUrl = document.getElementById("studioUrl");

function readStorage(storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}

function readRememberedLogin() {
  if (readStorage(localStorage, "sv-remember") !== "1") return {};
  try {
    const saved = JSON.parse(readStorage(localStorage, "sv-login") || "null");
    return typeof saved?.email === "string" && typeof saved?.password === "string"
      ? saved : {};
  } catch { return {}; }
}

function forgetRememberedLogin() {
  try {
    localStorage.removeItem("sv-login");
    localStorage.setItem("sv-remember", "0");
  } catch { /* private browser */ }
}

function savePanelSession(email, password) {
  try { localStorage.setItem("sv-remember", state.remember ? "1" : "0"); } catch { /* private browser */ }
  if (state.remember) {
    // Opt-in form credentials belong to this browser; router tokens are never stored here.
    try { localStorage.setItem("sv-login", JSON.stringify({ email, password })); } catch { /* private browser */ }
    try { localStorage.setItem("sv-panel-session", "1"); } catch { /* private browser */ }
  } else {
    forgetRememberedLogin();
    try { localStorage.removeItem("sv-panel-session"); } catch { /* private browser */ }
  }
  try { sessionStorage.setItem("sv-panel-session", "1"); } catch { /* private browser */ }
}

function clearPanelSession() {
  try { sessionStorage.removeItem("sv-panel-session"); } catch { /* private browser */ }
  try { localStorage.removeItem("sv-panel-session"); } catch { /* private browser */ }
}

/** Per-browser unlock only — other LAN devices must enter login/password. */
function canRestoreSession() {
  if (readStorage(sessionStorage, "sv-panel-session") === "1") return true;
  return readStorage(localStorage, "sv-remember") === "1" &&
    readStorage(localStorage, "sv-panel-session") === "1";
}

let sessionVersion = 0;
let serverPickVersion = 0;
let pricingVersion = 0;
let promoRequestVersion = 0;
let connectionVersion = 0;
let logVersion = 0;
let profileRequest = null;
let devicesVersion = 0;
let deviceMutation = false;

function loadProfile(version = sessionVersion, knownStatus = null) {
  if (profileRequest?.version === version && profileRequest.revision === devicesVersion && profileRequest.pricing === pricingVersion) return profileRequest.promise;
  const request = { version, revision: devicesVersion, pricing: pricingVersion };
  const connection = connectionVersion;
  request.promise = (async () => {
    try {
      const [profile, status] = await Promise.all([
        api.profile(), knownStatus ? Promise.resolve(knownStatus) : api.status().catch(() => null),
      ]);
      if (!profile?.email) throw new Error(detailText(profile?.detail) || "Не удалось загрузить аккаунт");
      if (version !== sessionVersion || request.revision !== devicesVersion || request.pricing !== pricingVersion) return false;
      if (status && connection === connectionVersion && !state.connecting && !state.disconnecting) {
        state.connected = !!status.connected;
      }
      const selfId = String(status?.device_id || "").trim();
      state.profile = {
        ...profile,
        // Same rule as PC/Android: server online for everyone; local tunnel also marks this router.
        devices: (profile.devices || []).map((device) => {
          const id = String(device?.id || "").trim();
          const isSelf = !!selfId && !!id && id === selfId;
          const serverOnline = device?.is_connected === true || device?.is_connected === 1 || device?.is_connected === "true";
          return {
            ...device,
            self: isSelf,
            is_connected: serverOnline || (isSelf && !!state.connected),
          };
        }),
      };
      state.profileError = "";
      return true;
    } finally {
      if (profileRequest === request) profileRequest = null;
    }
  })();
  profileRequest = request;
  return request.promise;
}

async function refreshProfile() {
  if (!state.session || state.loading || deviceMutation) return;
  const version = sessionVersion;
  try { await loadProfile(version); }
  catch (e) {
    if (version === sessionVersion) state.profileError = e.message || "Не удалось обновить сессии";
  }
  if (version === sessionVersion) render();
}

function ui() {
  return palette(state.theme, state.mode);
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function icon(name) {
  const icons = {
    router: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M7 10V4m10 6V4"/><rect x="3" y="10" width="18" height="11" rx="2"/><path d="M7 16h1m3 0h1m3 0h2"/></svg>',
    globe: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.5" ry="10"/><path d="M2 12h20"/></svg>',
    close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h14"/></svg>',
    menu: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    sun: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="5"/><g fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"><path d="M12 2.2v2.4M12 19.4v2.4M2.2 12h2.4M19.4 12h2.4M4.85 4.85l1.7 1.7M17.45 17.45l1.7 1.7M4.85 19.15l1.7-1.7M17.45 6.55l1.7-1.7"/></g></svg>',
    moon: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor"/><circle cx="16.2" cy="9.2" r="4.4" fill="var(--sv-bg)"/></svg>',
    x: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    chev: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
    eye: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 10.6A3 3 0 0 0 12 15a3 3 0 0 0 2.4-4.4M9.9 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-4.1 4.8M6.1 6.1A18 18 0 0 0 2 12s3.5 7 10 7c1.6 0 3-.3 4.3-.8"/></svg>',
    telegram: '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z"/></svg>',
  };
  return icons[name] || "";
}

function logoHtml(p, size) {
  if (p.logoUrl) {
    return `<img class="logo" src="${esc(p.logoUrl)}" alt="" width="${size}" height="${size}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'logo',textContent:'S'}))">`;
  }
  return `<div class="logo" aria-hidden="true">S</div>`;
}


function dnsMenuLabel() {
  if (state.dnsPreset !== "custom") return "Как на сервере";
  return (state.dnsCustom || "").trim() || "не задан";
}

function sessionKind(d) {
  if (d.self || d.platform === "keenetic" || /^keenetic/i.test(d.device_name || "")) return "Keenetic";
  const t = String(d.device_type || "").toLowerCase();
  if (t === "android") return "Android";
  if (t === "ios") return "iOS";
  if (t === "pc" || t === "windows") return "ПК";
  return d.device_type || "—";
}

function sessionRouterName(d) {
  if (d.router_name) return d.router_name;
  const raw = String(d.device_name || "").trim();
  if (/^keenetic\s+/i.test(raw)) return raw.replace(/^keenetic\s+/i, "");
  if (d.self) return state.routerName;
  if (raw && !["Android", "ПК", "PC", "iOS", "Windows", "Keenetic"].includes(raw)) return raw;
  return "";
}

let splashFrame = 0;

function splashView(p) {
  return `<div class="launch">${logoHtml(p, 72)}<div class="launch-name"><p class="launch-title" id="launchTitle">${esc(p.appTitle)}</p><div class="launch-track" id="launchTrack"><div class="launch-fill" id="launchFill"></div></div></div></div>`;
}

function stopSplashMotion() {
  if (splashFrame) cancelAnimationFrame(splashFrame);
  splashFrame = 0;
}

function ensureSplashMotion() {
  if (splashFrame) return;
  const title = document.getElementById("launchTitle");
  const track = document.getElementById("launchTrack");
  const fill = document.getElementById("launchFill");
  if (!title || !track || !fill || !fill.style) return;
  fill.style.animation = "none";
  let value = 0.02;
  let last = performance.now();
  const tick = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const target = state.splashDone ? 1 : 0.92;
    const rate = state.splashDone ? 3.2 : 0.55;
    value += (target - value) * (1 - Math.exp(-rate * dt));
    fill.style.width = `${value * 100}%`;
    if (!state.splashDone || value < 0.997) splashFrame = requestAnimationFrame(tick);
    else splashFrame = 0;
  };
  splashFrame = requestAnimationFrame(tick);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Config download. The launch bar is only for the first open, never after the login form. */
async function waitForConfigs() {
  const deadline = Date.now() + 90_000;
  try {
    await api.prepareStart();
    for (;;) {
      const status = await api.prepareStatus();
      if (!status || status.phase === "done" || status.phase === "error") return;
      if (Date.now() >= deadline) {
        try { await api.prepareCancel(); } catch { /* the config fetch may already be done */ }
        return;
      }
      await sleep(400);
    }
  } catch {
    try { await api.prepareCancel(); } catch { /* already idle */ }
  }
}

/** Logo and a title-width bar while the temporary VPN downloads configs. The menu stays hidden. */
async function runLaunchSplash() {
  state.splash = true;
  state.splashDone = false;
  stopSplashMotion();
  render();
  await waitForConfigs();
  state.splashDone = true;
  const fill = document.getElementById("launchFill");
  if (fill && fill.id === "launchFill") await sleep(450);
  state.splash = false;
  stopSplashMotion();
}

function render() {
  const p = ui();
  applyPalette(p);
  if (state.splash) {
    if (!$app.querySelector(".launch")) $app.innerHTML = splashView(p);
    ensureSplashMotion();
    return;
  }
  if (state.preview) {
    $chrome.hidden = false;
    $studioUrl.textContent = state.lanUrl;
    document.body.classList.add("has-chrome");
  } else {
    $chrome.hidden = true;
    document.body.classList.remove("has-chrome");
  }

  const oldLog = state.logOpen && $app.querySelector(".log-body");
  const scroll = oldLog && oldLog.scrollHeight - oldLog.scrollTop - oldLog.clientHeight > 12
    ? oldLog.scrollTop : null;
  if (!state.session) $app.innerHTML = loginView(p);
  else $app.innerHTML = mainView(p);
  const log = state.logOpen && $app.querySelector(".log-body");
  if (log) log.scrollTop = scroll ?? log.scrollHeight;
  bind();
  stopSnake();
  stopSnake = mountToggleSnake($app.querySelector("canvas.thumb-snake"), p.fg) || (() => {});
}

function loginView(p) {
  const t = state.theme || {};
  const remember = t.login_remember_me_label || "Запомнить меня";
  const forgot = t.login_forgot_password_label || "Забыли пароль?";
  const forgotTitle = t.login_forgot_title || "Восстановление пароля";
  const forgotHint = t.login_forgot_instruction || "Введите email — мы отправим ссылку для установки нового пароля.";
  const refLabel = t.register_referral_or_promo_label || "Промокод или реферальный код";
  const refHint = t.register_referral_or_promo_hint || "Необязательно. Введите промокод или код из реферальной ссылки.";

  let body = "";
  if (state.step === "forgot") {
    body = `
      <button class="back" data-act="auth">← Назад к входу</button>
      <h2 style="margin-bottom:8px;font-size:14px">${esc(forgotTitle)}</h2>
      <p class="hint" style="margin-bottom:14px">${esc(forgotHint)}</p>
      ${state.forgotSent
        ? `<p class="hint">Если email зарегистрирован, письмо отправлено.</p>`
        : `<p class="label">Email</p>
           <input class="field" type="email" data-bind="forgotEmail" value="${esc(state.forgotEmail || state.email)}" placeholder="you@example.com">
           ${state.error ? `<p class="err">${esc(state.error)}</p>` : ""}
           <button class="primary" data-act="forgot" ${state.loading || !authReady() ? "disabled" : ""}>${state.loading ? "…" : "Отправить письмо"}</button>`}
    `;
  } else if (state.regDone) {
    body = `
      <div class="center-msg">
        <p style="font-weight:500;font-size:14px">Подтвердите email</p>
        <p class="hint" style="margin-top:6px">Ссылка отправлена на ${esc(state.email)}</p>
        <p class="hint" style="margin-top:4px">Откройте письмо — после подтверждения войдите с того же роутера.</p>
        <button class="linkish" style="margin-top:16px" data-act="to-login">Войти</button>
      </div>`;
  } else {
    const submit = state.tab === "login" ? "login" : "register";
    const label = state.tab === "login" ? "Войти" : "Зарегистрироваться";
    const channel = state.preview
      ? { color: p.hint, text: "Preview · вход на живой Улей. Почта и пароль как в приложении (админ или обычный)." }
      : state.channelReady
        ? {
            color: p.green,
            text: state.connected
              ? "Канал готов. VPN на роутере включён."
              : "Канал готов. Войдите или зарегистрируйтесь.",
          }
        : { color: p.hint, text: "Канал ещё включается" };
    body = `
      <p class="status-line" style="color:${channel.color}">${esc(channel.text)}</p>
      <div class="tabs">
        <button class="tab ${state.tab === "login" ? "on" : ""}" data-act="tab-login">Войти</button>
        <button class="tab ${state.tab === "register" ? "on" : ""}" data-act="tab-reg">Регистрация</button>
      </div>
      <form data-act="${submit}">
        <p class="label">Email</p>
        <input class="field" type="email" name="username" autocomplete="username" data-bind="email" value="${esc(state.email)}" placeholder="you@example.com" required>
        <p class="label">Пароль</p>
        <div class="field-wrap">
          <input class="field" type="${state.showPass ? "text" : "password"}" name="password" autocomplete="${state.tab === "register" ? "new-password" : "current-password"}" data-bind="password" value="${esc(state.password)}" placeholder="••••••••" minlength="8" required>
          <button type="button" class="eye" data-act="eye">${state.showPass ? icon("eyeOff") : icon("eye")}</button>
        </div>
        ${state.tab === "register" ? `
          <p class="label">${esc(refLabel)}</p>
          <input class="field" data-bind="referral" value="${esc(state.referral)}" placeholder="${esc(refHint)}">
        ` : ""}
        <div class="row-between">
          <label class="check"><input type="checkbox" data-bind-check="remember" ${state.remember ? "checked" : ""}> ${esc(remember)}</label>
          <button type="button" class="linkish" data-act="forgot-open">${esc(forgot)}</button>
        </div>
        ${state.error ? `<p class="login-alert">${esc(state.error)}</p>` : ""}
        <button class="primary" type="submit" ${state.loading || !authReady() ? "disabled" : ""}>
          ${state.loading ? "…" : label}
        </button>
      </form>`;
  }

  return `
    <div class="login">
      <aside class="login-hero">
        ${p.homeBgUrl ? `<img class="hero-bg" src="${esc(p.homeBgUrl)}" alt="" onerror="this.remove()">` : ""}
        <div class="hero-copy">
          ${logoHtml(p, 56)}
          <div class="brand-name">${esc(p.appTitle)}</div>
          <div class="hero-host">${esc(state.lanUrl.replace("http://", ""))}</div>
        </div>
      </aside>
      <section class="login-pane">
        <div class="login-tools">
          <button type="button" class="log-btn call-in ${state.callInOn ? "on" : ""}" data-act="call-in">CALL IN</button>
          <button class="mode-btn" data-act="mode" title="Тема">${state.mode === "dark" ? icon("sun") : icon("moon")}</button>
          <button type="button" class="log-btn" data-act="log-open" title="Лог">Лог</button>
        </div>
        ${state.callInWait ? `<p class="hint call-in-line">${esc(state.callInLine || "Вход VK")}</p>` : ""}
        <div class="login-form">${body}${state.restoreAvailable ? `<button class="linkish" data-act="restore" ${state.loading ? "disabled" : ""}>Повторить загрузку аккаунта</button>` : ""}</div>
      </section>
    </div>
    ${logOverlay()}`;
}

function mainView(p) {
  const t = state.theme || {};
  const status = state.disconnecting
    ? "Отключение..."
    : state.connecting
      ? "Подключение..."
      : state.connected
        ? "Подключено"
        : "Отключено";
  const statusColor = state.connecting || state.disconnecting ? p.hint : state.connected ? p.green : p.hint;
  const busy = state.connecting || state.disconnecting;
  const visualOn = state.connected && !state.connecting && !state.disconnecting;
  const showSnake = state.connecting && !state.disconnecting;
  const email = state.profile?.email || state.session?.email || "—";
  const id = state.profile?.display_id || "—";
  const items = [
    [null, "Главная"],
    ["subscription", "Подписка"],
    ["exceptions", "Исключения"],
    ["dns", `DNS · ${dnsMenuLabel()}`],
    ["router", "Роутер"],
    ["servers", "Выбор сервера"],
    ["bonuses", t.menu_bonuses_label || "Бонусы"],
    ["devices", `Сессии (${sessionsBadge()})`],
    ["support", "Поддержка"],
    ["about", "О сервисе"],
  ];

  const home = `
    <div class="home">
      ${p.homeBgUrl ? `<img class="home-bg" src="${esc(p.homeBgUrl)}" alt="" onerror="this.remove()">` : ""}
      <div class="home-status" style="color:${statusColor}">${esc(status)}</div>
      ${toggleMarkup({ visualOn, showSnake, pressed: state.pressed })}
      ${state.error ? `<p class="err" style="text-align:center;padding:0 18px">${esc(state.error)}</p>` : ""}
    </div>
    <div class="dock">${updateHtml() || dockHtml(p)}</div>`;

  return `
    <div class="shell ${state.menu ? "menu-open" : ""}">
      ${state.menu ? '<button class="menu-scrim" data-act="menu-close" aria-label="Закрыть меню"></button>' : ""}
      <aside class="side ${state.menu ? "open" : ""}">
        <div class="side-head">
          <button class="mode-btn side-close" data-act="menu-close" aria-label="Закрыть меню" title="Закрыть меню">${icon("close")}</button>
          <div class="mail">${esc(email)}</div>
          <div class="meta">Аккаунт: ${esc(id)}</div>
          <div class="meta">Роутер · Keenetic</div>
        </div>
        <nav class="nav">
          ${items.map(([key, label]) => `
            <button class="nav-item ${(state.page || null) === key ? "on" : ""}" data-act="page" data-page="${key || ""}">
              <span>${esc(label)}</span><span class="chev">${icon("chev")}</span>
            </button>`).join("")}
          <button class="nav-item danger" data-act="logout">${state.loading ? "Выход…" : "Выйти"}</button>
        </nav>
      </aside>
      <main class="stage">
        <div class="topbar">
          ${state.page
            ? `<button class="mode-btn" data-act="page-back" aria-label="Назад" title="Назад">${icon("back")}</button>`
            : `<button class="mode-btn menu-toggle" data-act="menu" aria-label="Меню" title="Меню">${icon("menu")}</button>`}
          <div class="topbar-title">${esc(p.appTitle)}</div>
          <div class="topbar-end">
            <button class="mode-btn" data-act="mode" title="Тема">${state.mode === "dark" ? icon("sun") : icon("moon")}</button>
            ${LOG_ENABLED ? '<button type="button" class="log-btn" data-act="log-open" title="Лог">Лог</button>' : ""}
          </div>
        </div>
        ${state.page ? `<div class="page"><div class="page-inner">${pageInner(p, t)}</div></div>` : home}
      </main>
    </div>
    ${logOverlay()}`;
}

function pageInner(p, t) {
  const page = state.page;
  if (page === "subscription") return subscriptionPage(t);
  if (page === "exceptions") return exclusionsPage();
  if (page === "dns") return dnsPage();
  if (page === "router") return routerPage();
  if (page === "servers") return serversPage();
  if (page === "bonuses") return bonusesPage(t);
  if (page === "devices") return devicesPage();
  if (page === "support") return supportPage(t);
  if (page === "about") {
    return `<h2>Silent VPN</h2>
      <p class="hint" style="margin-top:8px">Версия ${esc(state.installedVersion)}</p>`;
  }
  return "";
}

function dockHtml(p) {
  const kind = dockKind(state.profile);
  const sub = state.profile?.subscription || {};
  if (kind === "test") {
    return `<div class="dock-title" style="color:#9333EA">Тестовый режим</div><div class="dock-sub">Безлимит</div>`;
  }
  if (kind === "unlimited") {
    return `<div class="dock-title" style="color:${p.green}">Бессрочно</div><div class="dock-sub">Полный доступ</div>`;
  }
  if (kind === "trial") {
    return `<div class="dock-title" style="color:#2563EB">Пробный период</div>
      <div class="dock-sub">осталось ${esc(sub.days_left ?? 0)} дн.</div>`;
  }
  if (kind === "paid") {
    const until = formatExpireDate(sub.expires_at);
    return `<div class="dock-title" style="color:${p.green}">Оплачено</div>
      ${until ? `<div class="dock-sub">до ${esc(until)}</div>` : ""}`;
  }
  if (kind === "pay") {
    return `<button type="button" class="dock-pay" data-act="page" data-page="subscription">Оформить подписку</button>`;
  }
  return "";
}

function sessionsBadge() {
  const p = state.profile || {};
  const count = p.devices_count ?? (p.devices || []).length ?? 0;
  if (p.is_admin || (p.max_devices ?? 3) <= 0) return `${count}/∞`;
  return `${count}/${p.max_devices ?? 3}`;
}

function subscriptionPage(t) {
  const profile = state.profile || {};
  const sub = profile.subscription || {};
  if (state.paymentStatus === "waiting") {
    return `<h2>${esc(t.payment_waiting_title || "Ждём подтверждения оплаты")}</h2>
      <p class="hint">${esc(t.payment_waiting_text || "Оплатите в браузере и вернитесь сюда.")}</p>
      <button class="primary" data-act="pay-cancel">Отмена</button>`;
  }
  if (state.paymentStatus === "completed") {
    return `<h2>${esc(t.payment_success_title || "Оплата прошла успешно")}</h2>
      <p class="hint">Подписка обновлена.</p><button class="primary" data-act="pay-cancel">Закрыть</button>`;
  }
  if (isUnlimitedLike(profile) || (sub.is_active && !state.showSubscriptionShop)) {
    return `<h2>Подписка активна</h2>
      <p class="hint">Тариф: ${esc(planLabel(sub.plan_type))}<br>
      ${isUnlimitedLike(profile) ? "Безлимитный доступ" : `Осталось: ${esc(sub.days_left ?? 0)} дней`}</p>
      ${!isUnlimitedLike(profile) ? `<button class="primary" data-act="pay-early">${esc(t.subscription_pay_early_label || "Оплатить заранее")}</button>` : ""}`;
  }
  if (state.paymentChoice) {
    return `<h2>Способ оплаты</h2>
      <button class="card-btn" data-act="pay-provider" data-provider="yumoney" style="background:#7040be;color:#fff">ЮMoney и карты</button>
      <button class="card-btn" data-act="pay-provider" data-provider="rollypay" style="background:#097461;color:#fff">СБП и криптовалюта</button>
      <button class="opt" data-act="pay-choice-cancel">Отмена</button>`;
  }
  const tier = state.shopTier === 5 ? 5 : 3;
  const plans = tier === 5
    ? [
      ["monthly_5", "Месяц", "330 ₽"],
      ["two_months_5", "2 месяца", "594 ₽"],
      ["quarterly_5", "3 месяца", "792 ₽"],
    ]
    : [
      ["monthly", "Месяц", "199 ₽"],
      ["two_months", "2 месяца", "359 ₽"],
      ["quarterly", "3 месяца", "478 ₽"],
    ];
  const label3 = t.subscription_tier_3_label || "3 устройства";
  const label5 = t.subscription_tier_5_label || "5 устройств";
  return `<h2>${esc(t.subscription_choose_tier_title || "Сколько устройств")}</h2>
    <div style="display:flex;gap:8px;margin:10px 0 16px">
      <button type="button" class="opt ${tier === 3 ? "on" : ""}" data-act="shop-tier" data-tier="3" style="flex:1">${esc(label3)}</button>
      <button type="button" class="opt ${tier === 5 ? "on" : ""}" data-act="shop-tier" data-tier="5" style="flex:1">${esc(label5)}</button>
    </div>
    <h2>${esc(t.subscription_choose_plan_title || "Выберите тариф")}</h2>
    ${plans.map(([id, label, price]) => `
      <button class="card-btn" data-act="pay" data-plan="${id}" ${state.paymentBusy ? "disabled" : ""}><span>${label}</span><span>${esc(promotionalPriceLabel(price, state.profile?.payment_previews?.[id]))}</span></button>
    `).join("")}
    <p class="hint" style="margin-top:10px">Оплата откроется в браузере. После оплаты вернитесь сюда.</p>
    ${state.error ? `<p class="err">${esc(state.error)}</p>` : ""}`;
}

function detailText(detail) {
  if (!detail) return "";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((x) => x.msg || x).filter(Boolean).join("; ");
  return String(detail);
}

function logLineClass(line) {
  if (/не включ|не получ|не уда|не откры|ошиб|нет ответа|HTTP [45]\d\d/i.test(line)) return "bad";
  if (/Подключено|получен|включён|напрямую|DNS|Конфиг/i.test(line)) return "ok";
  if (/Включается|Отключение|снят|^Потоки —|^Повторы транспорта —/i.test(line)) return "info";
  return "";
}

function logEntries(raw) {
  const rows = [];
  for (const line of String(raw || "").split("\n")) {
    const match = line.match(/^(\d\d:\d\d:\d\d)\s+/);
    const text = line.slice(match?.[0].length || 0).trim();
    if (!text || text === "Лог пуст") continue;
    const time = match?.[1] || "";
    const previous = rows[rows.length - 1];
    if (previous?.text === text) {
      previous.count++;
      previous.lastTime = time;
    } else {
      rows.push({ time, lastTime: time, text, count: 1 });
    }
  }
  return rows;
}

function logTime(row) {
  return row.lastTime && row.lastTime !== row.time ? row.time + "–" + row.lastTime : row.time;
}

function logTextForCopy(raw) {
  return logEntries(raw).map(row => {
    const time = logTime(row);
    const count = row.count > 1 ? " (×" + row.count + ")" : "";
    return (time ? time + " " : "") + maskLog(row.text) + count;
  }).join("\n");
}

function logOverlay() {
  if (!LOG_ENABLED || !state.logOpen) return "";
  const rows = logEntries(state.logText);
  const body = rows.length
    ? rows.map((row) => `<div class="log-row"><span class="log-time" title="${logTime(row)}">${row.time || "—"}</span>${row.count > 1 ? `<span class="log-count" aria-label="Повторы: ${row.count}">×${row.count}</span>` : ""}<span class="log-line ${logLineClass(row.text)}">${esc(maskLog(row.text))}</span></div>`).join("")
    : `<p class="log-empty">Лог пуст</p>`;
  return `<div class="log-mask" data-act="log-close">
    <div class="log-card" data-act="log-card">
      <div class="log-head">
        <div class="log-title">Лог VPN</div>
        <button type="button" class="log-act" data-act="log-copy">Копир.</button>
        <button type="button" class="log-act muted" data-act="log-clear">Очист.</button>
        <button type="button" class="log-act muted" data-act="log-close">Закрыть</button>
        ${state.logCopied ? `<div class="log-toast">Лог скопирован</div>` : ""}
      </div>
      <div class="log-body">${body}</div>
    </div>
  </div>`;
}

const LOG_API = (location.hostname === "127.0.0.1" || location.hostname === "localhost")
  ? "/silent/api"
  : "/cgi-bin/silent-api";

async function fetchLogText() {
  const res = await fetch(`${LOG_API}/log`, { credentials: "same-origin", cache: "no-store" });
  const text = await res.text();
  if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
  return text;
}

function routerPage() {
  return `<h2>Роутер</h2>
    <p class="hint" style="margin-bottom:12px">Веб-панель всегда открывается как адрес LAN + <strong>.silent.vpn</strong>. LuCI на голом IP не трогаем.</p>
    <p class="label">Адрес панели</p>
    <input class="field" readonly value="${esc(state.lanUrl)}">
    <p class="label">LAN IPv4</p>
    <input class="field" readonly value="${esc(state.lanIp)}">
    <p class="hint">Примеры: 192.168.1.1.silent.vpn, 192.168.0.1.silent.vpn, 10.0.0.1.silent.vpn</p>
    <p class="hint" style="margin-top:12px">Домашние устройства идут в туннель. Сам роутер остаётся в обычном интернете, поэтому панель и обход не гаснут. Если туннель упал, дом снова выходит напрямую.</p>`;
}

function serversPage() {
  const list = displayVpnServers(state.servers?.servers);
  const selected = state.servers?.selected_server;
  const locked = state.connected || state.connecting;
  return `<h2>Выбор сервера</h2>
    <p class="hint" style="margin-bottom:14px">Слоты 1–5 всегда на месте. Живые IP подтягиваются с Улья сами.</p>
    ${locked ? `<p class="hint" style="margin-bottom:12px">Переключение недоступно: VPN активен.</p>` : ""}
    ${state.serverPickPending ? '<p class="hint" role="status">Подтверждаем выбор сервера…</p>' : ""}
    ${state.serverError ? `<p class="err" role="alert">${esc(state.serverError)}</p>` : ""}
    ${list.map((s) => `
      <button class="opt ${s.key === selected ? "on" : ""}" data-act="server" data-key="${esc(s.key)}" ${locked || state.serverPickPending ? "disabled" : ""}>
        <span class="opt-dot"></span>
        <span>${esc(s.title)}</span>
      </button>`).join("")}`;
}

function bonusesPage(t) {
  const r = state.referralInfo || {};
  return `<h2>${esc(t.bonuses_title || t.menu_bonuses_label || "Бонусы")}</h2>
    <p class="hint" style="white-space:pre-line;margin-bottom:16px">${esc(t.bonuses_intro_text || "")}</p>
    <h2>${esc(t.bonuses_referral_title || "Ваша ссылка")}</h2>
    <p class="hint" style="margin-bottom:8px">${esc(t.bonuses_referral_hint || "Скопируйте и отправьте другу")}</p>
    <input class="field" readonly value="${esc(r.referral_link || "")}" placeholder="Загрузка…">
    <button class="primary" data-act="copy-ref">${esc(t.bonuses_copy_link_label || "Копировать ссылку")}</button>
    ${state.copyMsg ? `<p class="hint" style="margin:8px 0">${esc(state.copyMsg)}</p>` : ""}
    <h2 style="margin-top:20px">${esc(t.bonuses_promo_title || "Промокод")}</h2>
    <p class="hint" style="margin-bottom:8px">${esc(t.bonuses_promo_hint || "")}</p>
    <input class="field" data-bind="promoCode" value="${esc(state.promoCode)}" placeholder="Введите код">
    <button class="primary" data-act="promo">Проверить</button>
    ${state.promoMsg ? `<p class="hint" style="margin-top:8px">${esc(state.promoMsg)}</p>` : ""}`;
}

function devicesPage() {
  const devices = state.profile?.devices || [];
  return `<h2>Сессии</h2>
    <p class="hint" style="margin-bottom:12px">VPN онлайн: ${devices.filter((d) => d.is_connected).length} из ${state.profile?.devices_count || devices.length}</p>
    ${state.profileError ? `<p class="err">${esc(state.profileError)}. Показаны последние данные.</p>` : ""}
    ${devices.map((d) => {
      const kind = sessionKind(d);
      const extra = sessionRouterName(d);
      const id = esc(d.id || "");
      return `
      <div class="session">
        <span class="dot ${d.is_connected ? "on" : ""}"></span>
        <div class="session-body">
          <div style="font-size:14px;font-weight:500">${esc(kind)}${d.self ? ' <span class="hint">· это вы</span>' : ""}</div>
          ${extra ? `<div class="hint">${esc(extra)}</div>` : ""}
          <div class="hint" style="${d.is_connected ? `color:var(--sv-green)` : ""}">${d.is_connected ? "В сети" : "Не в сети"}</div>
        </div>
        ${id ? `
        <button type="button" class="session-act" data-act="device-rename" data-id="${id}" title="Подписать">✎</button>
        <button type="button" class="session-act" data-act="device-delete" data-id="${id}" data-self="${d.self ? "1" : "0"}" title="Удалить сессию">×</button>
        ` : ""}
      </div>`;
    }).join("") || `<p class="hint">Нет зарегистрированных устройств</p>`}`;
}

function supportPage(t) {
  const channel = t.telegram_channel_url || "https://t.me/silentvpn3";
  const support = t.support_url || "https://t.me/silentvpn3?direct";
  return `<h2>Поддержка</h2>
    <p class="hint" style="margin-bottom:16px">По вопросам обратитесь через Telegram.</p>
    <div class="tg-row">
      <a class="tg-tile" href="${esc(channel)}" target="_blank" rel="noreferrer">
        <span class="tg-ico">${icon("telegram")}</span>
        <span>Канал</span>
      </a>
      <a class="tg-tile" href="${esc(support)}" target="_blank" rel="noreferrer">
        <span class="tg-ico">${icon("telegram")}</span>
        <span>Поддержка</span>
      </a>
      <a class="tg-tile" href="https://silentvpn3.github.io/" target="_blank" rel="noopener noreferrer">
        <span class="tg-ico">${icon("globe")}</span>
        <span>Сайт</span>
      </a>
    </div>
    <div class="tg-row" style="margin-top:24px">
      <a class="tg-tile" href="https://silentvpn3.github.io/#openwrt" target="_blank" rel="noopener noreferrer">
        <span class="tg-ico">${icon("router")}</span>
        <span>Установка на роутер</span>
      </a>
    </div>`;
}

function dnsPage() {
  const locked = state.connected || state.connecting;
  return `<h2>DNS</h2>
    <p class="hint" style="margin-bottom:14px">Используйте рекомендуемый DNS или укажите свой. Применяется при следующем подключении VPN.</p>
    ${locked ? `<p class="hint" style="margin-bottom:12px">Смена недоступна, пока VPN включён.</p>` : ""}
    <button class="opt ${state.dnsPreset === "server" ? "on" : ""}" data-act="dns-preset" data-preset="server" ${locked ? "disabled" : ""}>
      <span class="opt-dot"></span>
      <span><strong>Как на сервере</strong><br><span class="hint">Рекомендуется</span></span>
    </button>
    <button class="opt ${state.dnsPreset === "custom" ? "on" : ""}" data-act="dns-preset" data-preset="custom" ${locked ? "disabled" : ""}>
      <span class="opt-dot"></span>
      <span><strong>Свой DNS</strong><br><span class="hint">до 3 адресов через запятую</span></span>
    </button>
    ${state.dnsPreset === "custom" ? `
      <input class="field" data-bind="dnsCustom" value="${esc(state.dnsCustom)}" placeholder="77.88.8.8, 1.1.1.1" ${locked ? "disabled" : ""}>
      <button class="primary" data-act="dns-save" ${locked ? "disabled" : ""}>Сохранить</button>
    ` : ""}
    ${state.dnsMsg ? `<p class="hint" style="margin-top:10px">${esc(state.dnsMsg)}</p>` : ""}`;
}

function ruDeliveryText() {
  if (state.ruDelivery === "received") return "Список получен";
  if (state.ruDelivery === "loading") return "Получаем список через VPN…";
  if (state.ruDelivery === "failed") return "Не удалось обновить список. Используется сохранённый; повторим автоматически.";
  return "Список будет получен после подключения VPN";
}

function exclusionsPage() {
  const received = state.ruDelivery === "received";
  const color = received ? (ui().dark ? ui().green : "#15803D") : ui().hint;
  return `<h2>Исключения</h2>
    <div class="switch-row">
      <div>
        <div style="font-size:14px;font-weight:500">Российские сервисы мимо VPN</div>
        <div class="hint">Для всех приложений. Остальной трафик — через VPN.</div>
      </div>
      <button class="mini-toggle ${state.ruDirect ? "on" : ""}" data-act="ru-direct" aria-pressed="${state.ruDirect}">
        <span class="mini-thumb"></span>
      </button>
    </div>
    ${state.ruDirect ? `<p class="hint ru-delivery" style="color:${color}">${esc(ruDeliveryText())}</p>` : ""}
    `;
}


function bind() {
  $app.querySelectorAll("[data-bind]").forEach((el) => {
    el.addEventListener("input", () => {
      state[el.dataset.bind] = el.value;
    });
  });
  $app.querySelectorAll("[data-bind-check]").forEach((el) => {
    el.addEventListener("change", () => {
      state[el.dataset.bindCheck] = el.checked;
      if (el.dataset.bindCheck === "remember" && !el.checked) forgetRememberedLogin();
    });
  });
  $app.querySelectorAll("[data-act]").forEach((el) => {
    const act = el.dataset.act;
    if (el.tagName === "FORM") {
      el.addEventListener("submit", (e) => {
        e.preventDefault();
        el.querySelectorAll("[data-bind]").forEach(input => {
          state[input.dataset.bind] = input.value;
        });
        void handle(act);
      });
    } else {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void handle(act, el);
      });
    }
  });
  const knob = $app.querySelector(".toggle");
  if (knob) {
    const setPressed = (on) => {
      if (state.connecting || state.disconnecting) return;
      if (state.pressed === on) return;
      state.pressed = on;
      knob.classList.toggle("pressed", on);
    };
    knob.addEventListener("pointerdown", () => setPressed(true));
    knob.addEventListener("pointerup", () => setPressed(false));
    knob.addEventListener("pointerleave", () => setPressed(false));
    knob.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        void handle("toggle");
      }
    });
  }
  ensureLogPoll();
}

async function handle(act, el) {
  try {
    if (act === "update-reload") { location.reload(); return; }
    if (act === "update-start") return startUpdate();
    if (act === "update-check") { if (updateBusy()) return; state.update = {phase:"idle"}; return checkUpdate(true); }
    if (updateBusy() && ["toggle", "logout", "server", "ru-direct", "dns-save", "dns-preset"].includes(act)) return;
    if (act === "mode") {
      state.mode = state.mode === "dark" ? "light" : "dark";
      localStorage.setItem("sv-mode", state.mode);
      render();
      return;
    }
    if (act === "tab-login") { state.tab = "login"; state.error = ""; state.regDone = false; render(); return; }
    if (act === "tab-reg") { state.tab = "register"; state.error = ""; render(); return; }
    if (act === "eye") { state.showPass = !state.showPass; render(); return; }
    if (act === "forgot-open") { state.step = "forgot"; state.error = ""; render(); return; }
    if (act === "auth" || act === "to-login") { state.step = "auth"; state.tab = "login"; state.regDone = false; render(); return; }
    if (act === "menu") { state.menu = !state.menu; render(); return; }
    if (act === "menu-close") { state.menu = false; render(); return; }
    if (act === "page") {
      state.page = el.dataset.page || null;
      state.menu = false;
      if (state.page === "bonuses") void loadReferral();
      if (state.page === "servers") void loadServers();
      if (state.page === "devices") await refreshProfile();
      if (state.page === "exceptions") await refreshExclusions();
      render();
      if (state.page === "exceptions") watchExclusions();
      return;
    }
    if (act === "page-back") { if (state.showSubscriptionShop) state.showSubscriptionShop = false; else { state.page = null; state.menu = true; } render(); return; }
    if (act === "pay-early") { state.shopTier = state.profile?.max_devices === 5 ? 5 : 3; state.showSubscriptionShop = true; render(); return; }
    if (act === "pay-cancel") { ++paymentPollVersion; state.paymentStatus = "idle"; state.showSubscriptionShop = false; render(); return; }
    if (act === "login") { await login(); return; }
    if (act === "restore") { await boot(); return; }
    if (act === "register") { await register(); return; }
    if (act === "forgot") { await forgot(); return; }
    if (act === "call-in") {
      state.logOpen = false;
      if (state.callInOn) await stopCallIn();
      else await beginCallIn();
      return;
    }
    if (act === "log-open") { state.logOpen = true; render(); void refreshLog(); return; }
    if (act === "log-close") { state.logOpen = false; render(); return; }
    if (act === "log-card") return;
    if (act === "log-copy") { await copyLog(); return; }
    if (act === "log-clear") { await clearLog(); return; }
    if (act === "logout") return logout();
    if (act === "device-rename") return renameDevice(el.dataset.id);
    if (act === "device-delete") return deleteDevice(el.dataset.id, el.dataset.self === "1");
    if (act === "toggle") return toggleVpn();
    if (act === "copy-ref") return copyRef();
    if (act === "promo") return checkPromo();
    if (act === "shop-tier") {
      state.shopTier = el.dataset.tier === "5" ? 5 : 3;
      render();
      return;
    }
    if (act === "pay") return pay(el.dataset.plan);
    if (act === "pay-provider" && state.paymentChoice) return pay(state.paymentChoice, el.dataset.provider);
    if (act === "pay-choice-cancel") { state.paymentChoice = null; render(); return; }
    if (act === "server") return pickServer(el.dataset.key);
    if (act === "dns-preset") return setDnsPreset(el.dataset.preset);
    if (act === "dns-save") return saveDns();
    if (act === "ru-direct") return toggleRuDirect();
  } catch (e) {
    state.error = e.message || String(e);
    state.loading = false;
    render();
  }
}

function authReady() {
  return state.preview || state.channelReady;
}

async function checkAuthChannel() {
  if (authReady()) return true;
  const version = sessionVersion;
  try {
    const status = await api.status();
    if (version !== sessionVersion) return false;
    noteChannel(status, null);
  } catch { return false; }
  return authReady();
}

function recoverAuthChannel(error) {
  if (state.preview || state.session || state.connected) return;
  if (!fetchDropped(error) && !(error.status >= 500) &&
      !/недоступен|Канал ещё включается|время ожидания|тайм.?аут/i.test(error.message || "")) return;
  state.channelReady = false;
  watchChannel(sessionVersion);
}

async function login() {
  if (!await checkAuthChannel()) return;
  if (!state.email.includes("@") || state.password.length < 8) {
    state.error = "Укажите email и пароль от 8 символов";
    render();
    return;
  }
  state.loading = true;
  const version = ++sessionVersion;
  state.error = "";
  render();
  try {
    const loginEmail = state.email;
    const loginPassword = state.password;
    const res = await api.login(loginEmail, loginPassword);
    if (version !== sessionVersion) return;
    const email = res?.profile?.email || "";
    if (res?.ok === false || !email) {
      throw new Error(detailText(res?.detail) || "Неверный email или пароль");
    }
    state.session = res;
    state.profile = res.profile;
    state.profileError = "";
    state.restoreAvailable = false;
    savePanelSession(loginEmail, loginPassword);
    state.password = "";
    applyExtras(res);
    state.connected = !!res.connected;
    if (res.theme) state.theme = res.theme;
    if (res.live != null) state.live = !!res.live;
    state.loading = false;
    render();
    void waitForConfigs();
    void hydrateAfterAuth();
  } catch (e) {
    if (version !== sessionVersion) return;
    recoverAuthChannel(e);
    state.error = e.message || "Неверный email или пароль";
    state.session = null;
    state.profile = null;
  } finally {
    if (version === sessionVersion) {
      state.loading = false;
      render();
    }
  }
}

function skipEmailConfirmation(themeSkip, requiredFlag) {
  if (themeSkip) return true;
  if (requiredFlag === false) return true;
  if (typeof requiredFlag === "string" && requiredFlag.trim().toLowerCase() === "false") return true;
  return false;
}

async function register() {
  if (!await checkAuthChannel()) return;
  state.loading = true;
  state.error = "";
  render();
  try {
    const data = await api.register(state.email, state.password, state.referral);
    if (skipEmailConfirmation(state.theme && state.theme.skip_email_confirmation, data && data.email_confirmation_required)) {
      await login();
      return;
    }
    state.regDone = true;
  } catch (e) {
    recoverAuthChannel(e);
    state.error = e.message || "Не удалось зарегистрироваться";
  } finally {
    state.loading = false;
    render();
  }
}

async function forgot() {
  if (!await checkAuthChannel()) return;
  state.loading = true;
  state.error = "";
  render();
  try {
    await api.forgot(state.forgotEmail || state.email);
    state.forgotSent = true;
  } catch (e) {
    recoverAuthChannel(e);
    state.error = e.message || "Не удалось отправить письмо";
  } finally {
    state.loading = false;
    render();
  }
}

async function renameDevice(id) {
  if (!id || deviceMutation) return;
  const current = (state.profile?.devices || []).find((d) => d.id === id);
  const initial = sessionRouterName(current || {}) || "";
  const name = window.prompt("Имя сессии", initial);
  if (name == null) return;
  const trimmed = String(name).trim().slice(0, 64);
  if (!trimmed) return;
  const version = sessionVersion;
  deviceMutation = true;
  devicesVersion++;
  try {
    await api.renameDevice(id, trimmed);
    if (version !== sessionVersion) return;
    devicesVersion++;
    deviceMutation = false;
    if (state.profile?.devices) state.profile.devices = state.profile.devices.map(d => d.id === id ? {...d, device_name:trimmed} : d);
    await refreshProfile();
  } catch (e) {
    if (version !== sessionVersion) return;
    state.profileError = e.message || "Не удалось переименовать";
    render();
  } finally {
    deviceMutation = false;
  }
}

async function deleteDevice(id, isSelf) {
  if (!id || deviceMutation) return;
  const msg = isSelf
    ? "Удалить эту сессию и выйти из аккаунта на роутере? VPN при этом не отключится."
    : "Удалить эту сессию?";
  if (!window.confirm(msg)) return;
  const version = sessionVersion;
  deviceMutation = true;
  devicesVersion++;
  try {
    await api.deleteDevice(id);
    if (version !== sessionVersion) return;
    devicesVersion++;
    deviceMutation = false;
    if (state.profile?.devices) {
      state.profile.devices = state.profile.devices.filter(d => d.id !== id);
      state.profile.devices_count = state.profile.devices.length;
      state.profile.connected_count = state.profile.devices.filter(d => d.is_connected).length;
    }
    if (isSelf) {
      await logout();
      return;
    }
    await refreshProfile();
  } catch (e) {
    if (version !== sessionVersion) return;
    state.profileError = e.message || "Не удалось удалить сессию";
    render();
  } finally {
    deviceMutation = false;
  }
}

let callInWatch = 0;
let callInPopup = null;

async function pollCallIn(watch) {
  if (watch !== callInWatch) return;
  try { if (typeof api.vkWait === "function") await api.vkWait(); } catch { /* the login window is still open */ }
  if (watch !== callInWatch) return;
  let res = null;
  try { res = await api.callInStatus(); } catch { res = null; }
  if (watch !== callInWatch) return;
  if (res && res.on) {
    state.callInOn = true;
    state.callInWait = !res.ready;
    state.callInLine = res.detail || "Вход VK";
    if (res.ready) {
      state.channelReady = true;
      try { callInPopup && callInPopup.close(); } catch { /* the window can already be gone */ }
      render();
      return;
    }
    render();
  } else if (callInPopup && callInPopup.closed) {
    state.callInOn = false;
    state.callInWait = false;
    state.callInLine = "";
    render();
    return;
  }
  const timer = setTimeout(() => { void pollCallIn(watch); }, 1000);
  if (timer && typeof timer.unref === "function") timer.unref();
}

async function beginCallIn() {
  state.callInOn = true;
  state.callInWait = true;
  state.callInLine = "Вход VK";
  state.callInUrl = "/cgi-bin/silent-api/vk";
  state.error = "";
  state.logOpen = false;
  render();
  const watch = ++callInWatch;
  try { callInPopup = window.open(state.callInUrl, "sv-call-in", "popup,width=480,height=760"); }
  catch { callInPopup = null; }
  await pollCallIn(watch);
}

async function stopCallIn() {
  ++callInWatch;
  state.callInOn = false;
  state.callInWait = false;
  state.callInLine = "";
  state.logOpen = false;
  state.error = "";
  render();
  try { await api.callInOff(); }
  catch (e) {
    state.error = e.message || "CALL IN не выключился";
    render();
  }
}

async function logout() {
  ++sessionVersion;
  state.servers = null;
  state.serverPickPending = false;
  state.serverError = "";
  clearPanelSession();
  ++paymentPollVersion;
  state.paymentStatus = "idle";
  state.paymentChoice = null;
  state.showSubscriptionShop = false;
  state.loading = true;
  render();
  let stillConnected = state.connected;
  try {
    const res = await api.logout();
    if (res && typeof res.connected === "boolean") stillConnected = res.connected;
  } catch { /* keep going — VPN must stay up even if CGI fails */ }
  try {
    const st = await api.status();
    if (typeof st.connected === "boolean") stillConnected = !!st.connected;
  } catch { /* ignore */ }
  state.session = null;
  state.profile = null;
  const saved = readRememberedLogin();
  state.email = saved.email || "";
  state.password = saved.password || "";
  state.showPass = false;
  state.tab = "login";
  state.step = "auth";
  state.error = "";
  state.profileError = "";
  state.restoreAvailable = false;
  state.connected = stillConnected;
  state.channelReady = stillConnected;
  state.menu = false;
  state.page = null;
  state.live = false;
  state.loading = false;
  render();
  if (!state.channelReady) watchChannel(sessionVersion);
}

function fetchDropped(error) {
  const text = String(error?.message || error || "");
  return text === "Failed to fetch" || text === "Load failed" || text === "NetworkError when attempting to fetch resource.";
}

function routerRequestInterrupted(error) {
  return fetchDropped(error) || error?.name === "AbortError" || error?.name === "TimeoutError" ||
    [502, 503, 504].includes(error?.status);
}

/** Tunnel setup restarts DNS and the firewall, which resets this request. */
async function readTunnel(wantConnected) {
  const statusTimeout = 45000;
  let deadline = Date.now() + statusTimeout;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const status = await api.status();
      if (typeof status?.connected === "boolean" || status?.connecting === true) {
        last = status;
        if (wantConnected) {
          if (status.connected || (!status.connecting && status.connect_error)) return status;
          if (status.connecting) deadline = Date.now() + statusTimeout;
        } else if (status.connected === false && !status.connecting) {
          return status;
        }
      }
    } catch (error) {
      if (!routerRequestInterrupted(error)) throw error;
    }
    await sleep(700);
  }
  return last;
}

async function toggleVpn() {
  if (state.connecting || state.disconnecting || state.serverPickPending) return;
  if (!state.connected && !hasVpnAccess(state.profile)) {
    state.page = "subscription";
    render();
    return;
  }
  ++connectionVersion;
  if (state.connected) {
    state.disconnecting = true;
    render();
    try {
      let dropped = false;
      try { await api.disconnect(); }
      catch (error) {
        if (!fetchDropped(error)) throw error;
        dropped = true;
      }
      if (dropped) {
        const status = await readTunnel(false);
        state.connected = !!(status && status.connected);
        state.error = state.connected ? "Не удалось полностью снять туннель" : "";
      } else {
        state.connected = false;
        state.error = "";
      }
    } catch (e) {
      state.error = e.message || "Не удалось снять туннель";
    } finally {
      state.disconnecting = false;
      render();
    }
    return;
  }
  state.connecting = true;
  state.error = "";
  ++logVersion;
  state.logText = "";
  render();
  const started = Date.now();
  try {
    try { await api.connect(); }
    catch (error) { if (!routerRequestInterrupted(error)) throw error; }
    const status = await readTunnel(true);
    const snakeMs = typeof SNAKE_MIN_VISIBLE_MS === "number" ? SNAKE_MIN_VISIBLE_MS : 0;
    const wait = Math.max(0, snakeMs - (Date.now() - started));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    state.connected = !!(status && status.connected);
    if (state.connected) state.error = "";
    else if (!status || status.connecting) state.error = "Роутер перестал отвечать. Проверьте связь с панелью и откройте лог VPN.";
    else state.error = status.connect_error || "Роутер не подтвердил подключение. Откройте лог VPN.";
  } catch (e) {
    state.error = fetchDropped(e) ? "Связь с панелью прервана. Проверьте лог VPN." : (e.message || "Не удалось получить состояние VPN.");
    state.connected = false;
  } finally {
    state.connecting = false;
    render();
    if (state.logOpen) void refreshLog();
  }
}

async function refreshLog() {
  if (!LOG_ENABLED || (!state.logOpen && !state.logTimer)) return;
  const version = logVersion;
  try {
    const text = await fetchLogText();
    if (version !== logVersion) return;
    if (text !== state.logText) {
      state.logText = text;
      if (state.logOpen) render();
    }
  } catch (e) {
    if (version !== logVersion) return;
    state.logText = e.message || String(e);
    if (state.logOpen) render();
  }
}

async function copyLog() {
  const text = logTextForCopy(state.logText) || "(пусто)";
  const area = document.createElement("textarea");
  area.value = text;
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
  state.logCopied = true;
  render();
  setTimeout(() => {
    state.logCopied = false;
    if (state.logOpen) render();
  }, 1500);
}

async function clearLog() {
  const response = await fetch(`${LOG_API}/log-clear`, {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: "{}",
  });
  if (!response.ok) {
    state.logText += `\nОшибка очистки журнала (HTTP ${response.status})`;
    render();
    return;
  }
  ++logVersion;
  state.logText = "";
  await refreshLog();
}

function ensureLogPoll() {
  if (!LOG_ENABLED || !state.logOpen) {
    if (state.logTimer) {
      clearInterval(state.logTimer);
      state.logTimer = 0;
    }
    return;
  }
  if (state.logTimer) return;
  state.logTimer = setInterval(() => { void refreshLog(); }, 2000);
}

async function loadReferral() {
  try { state.referralInfo = await api.referral(); render(); } catch { /* ignore */ }
}

async function loadServers() {
  const version = sessionVersion;
  const pickVersion = serverPickVersion;
  const current = () => version === sessionVersion && pickVersion === serverPickVersion && !state.serverPickPending;
  if (!current()) return;
  try {
    const raw = await api.servers();
    if (!current()) return;
    state.serverError = applyServerPayload(raw) ? "" : "Не удалось получить выбор сервера";
  } catch (e) {
    if (!current()) return;
    state.serverError = e.message || "Не удалось получить выбор сервера";
  }
  if (state.page === "servers") render();
}

function applyServerPayload(raw) {
  const selected = normalizeSlot(raw?.selected_server);
  if (!/^server[1-9]\d*$/.test(selected)) return false;
  const servers = displayVpnServers(raw.servers || state.servers?.servers);
  state.servers = {
    ...(raw || {}),
    servers,
    selected_server: selected,
    selected_title: selectedTitle(selected, servers),
  };
  return true;
}

function applyExtras(payload) {
  if (!payload) return;
  if (payload.version) state.installedVersion = payload.version;
  if (payload.lan_url) state.lanUrl = payload.lan_url;
  if (payload.lan_ip) state.lanIp = payload.lan_ip;
  if (payload.router_name) state.routerName = payload.router_name;
  if (payload.dns_preset) state.dnsPreset = payload.dns_preset;
  if (payload.dns_custom != null) state.dnsCustom = payload.dns_custom;
  if (payload.ru_direct != null) state.ruDirect = !!payload.ru_direct;
  if (payload.live != null) state.live = !!payload.live;
  if (payload.servers || payload.selected_server) applyServerPayload(payload.servers ? payload : { servers: payload.servers, selected_server: payload.selected_server });
}

async function hydrateAfterAuth() {
  await loadServers();
  try {
    const dns = await api.dns();
    state.dnsPreset = dns.preset || "server";
    state.dnsCustom = dns.custom || "";
  } catch { /* keep */ }
  try {
    const ex = await api.exclusions();
    state.ruDirect = !!ex.ru_direct;
    if (ex.delivery) state.ruDelivery = ex.delivery;
  } catch { /* keep */ }
}

async function setDnsPreset(preset) {
  state.dnsPreset = preset;
  state.dnsMsg = "";
  if (preset === "server") {
    await api.setDns("server", state.dnsCustom);
    state.dnsMsg = "Будет как на сервере, со следующего подключения";
  }
  render();
}

async function saveDns() {
  await api.setDns("custom", state.dnsCustom);
  state.dnsPreset = "custom";
  state.dnsMsg = "Сохранено. Применится при следующем подключении";
  render();
}

async function refreshExclusions() {
  try {
    const ex = await api.exclusions();
    state.ruDirect = !!ex.ru_direct;
    state.ruDelivery = ex.delivery || "waiting";
  } catch { /* the switch stays as it was */ }
}

function watchExclusions() {
  if (state.page !== "exceptions" || !state.ruDirect || state.ruDelivery === "received") return;
  const timer = setTimeout(async () => {
    if (state.page !== "exceptions") return;
    await refreshExclusions();
    if (state.page === "exceptions") render();
    watchExclusions();
  }, 2000);
  if (timer && typeof timer.unref === "function") timer.unref();
}

async function toggleRuDirect() {
  state.ruDirect = !state.ruDirect;
  if (!state.ruDirect) state.ruDelivery = "waiting";
  render();
  try {
    const res = await api.setRuDirect(state.ruDirect);
    if (res && res.delivery) state.ruDelivery = res.delivery;
    render();
    watchExclusions();
  } catch {
    state.ruDirect = !state.ruDirect;
    render();
  }
}

async function copyRef() {
  const link = state.referralInfo?.referral_link;
  if (!link) { await loadReferral(); return; }
  try {
    await navigator.clipboard.writeText(link);
    state.copyMsg = "Ссылка скопирована";
  } catch {
    state.copyMsg = "Не удалось скопировать";
  }
  render();
}

async function checkPromo() {
  const version = sessionVersion;
  const request = ++promoRequestVersion;
  try {
    const res = await api.promo(state.promoCode);
    if (version !== sessionVersion || request !== promoRequestVersion) return;
    pricingVersion++;
    if (state.profile) state.profile = { ...state.profile, payment_previews: {} };
    await loadProfile(version);
    if (version !== sessionVersion || request !== promoRequestVersion) return;
    state.promoMsg = res.discount_percent != null ? `Скидка ${res.discount_percent}%` : (res.detail || "Ок");
  } catch (e) {
    if (version !== sessionVersion || request !== promoRequestVersion) return;
    state.promoMsg = e.message || "Не найден";
  }
  render();
}

async function pay(plan, provider) {
  if (state.paymentBusy) return;
  state.paymentBusy = true;
  if (provider) state.paymentChoice = null;
  state.error = "";
  render();
  try {
    if (!provider && state.profile?.subscription?.is_active) {
      const cached = state.profile.payment_previews?.[plan];
      const age = Date.now() - Date.parse(cached?.calculated_at || "");
      const preview = cached && age >= 0 && age <= 300_000 ? cached : await api.previewPayment(plan);
      if (!preview.message) throw new Error(preview.detail || "Не удалось получить расчёт продления");
      if (!window.confirm(preview.message + "\n\nПерейти к оплате?")) return;
    }
    if (!provider) {
      const options = await api.paymentProvider();
      if (options.providers?.includes("yumoney") && options.providers.includes("rollypay")) {
        state.paymentChoice = plan;
        return;
      }
    }
    const res = await api.pay(plan, provider);
    openPaymentUrl(res.url);
    if (!res.label) throw new Error("Нет номера платежа");
    state.paymentStatus = "waiting";
    void pollPayment(res.label, ++paymentPollVersion);
  } catch (e) {
    state.error = e.message || "Не удалось открыть оплату";
    render();
  } finally {
    state.paymentBusy = false;
    render();
  }
}

let paymentPollVersion = 0;
async function pollPayment(label, version) {
  const deadline = Date.now() + 10 * 60 * 1000;
  while (version === paymentPollVersion && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 4000));
    if (version !== paymentPollVersion) return;
    try {
      const result = await api.paymentStatus(label);
      if (version !== paymentPollVersion) return;
      if (result.status === "completed" && result.subscription_applied !== false) {
        const fresh = await api.profile();
        if (version !== paymentPollVersion) return;
        if (!fresh?.is_admin && (!fresh?.subscription?.is_active ||
          ["trial", "test"].includes(fresh.subscription.plan_type) ||
          (result.plan_type && fresh.subscription.plan_type !== result.plan_type))) continue;
        state.profile = fresh;
        state.paymentStatus = "completed";
        state.showSubscriptionShop = false;
        render();
        return;
      }
      if (["failed", "expired", "cancelled"].includes(result.status)) {
        state.paymentStatus = "idle";
        state.error = "Платёж не подтверждён. Попробуйте снова.";
        render();
        return;
      }
    } catch { /* temporary network loss does not confirm a payment */ }
  }
  if (version === paymentPollVersion) {
    state.paymentStatus = "idle";
    state.error = "Не дождались оплаты. Если уже оплатили — обновите подписку позже.";
    render();
  }
}

async function pickServer(key) {
  if (state.serverPickPending || state.connected || state.connecting) return;
  const version = sessionVersion;
  ++serverPickVersion;
  state.serverPickPending = true;
  state.serverError = "";
  render();
  try {
    const res = await api.pickServer(key);
    if (version !== sessionVersion) return;
    if (normalizeSlot(res?.selected_server) !== key || !applyServerPayload(res)) {
      state.serverError = "Не удалось подтвердить выбор сервера";
    }
  } catch (e) {
    if (version === sessionVersion) state.serverError = e.message || "Не удалось подтвердить выбор сервера";
  } finally {
    if (version === sessionVersion) {
      state.serverPickPending = false;
      render();
    }
  }
}

function noteChannel(status, gate) {
  if ((gate && gate.ready) || (status && (status.channel || status.connected))) state.channelReady = true;
  if (status && typeof status.connected === "boolean") state.connected = !!status.connected;
}

let channelTimer;
let gatePending = null;

// A failed launch needs a new /gate request. A slow launch only needs status polls.
function requestGate() {
  if (!gatePending) {
    gatePending = Promise.resolve().then(() => api.gate?.())
      .catch(err => ({ ready: false, line: err.message }))
      .finally(() => { gatePending = null; });
  }
  return gatePending;
}

function watchChannel(version, polls = 2, interval = 2) {
  const active = () => version === sessionVersion && !authReady() && !state.session;
  if (!active()) return;
  clearTimeout(channelTimer);
  channelTimer = setTimeout(async () => {
    if (!active()) return;
    let status;
    try { status = await api.status(); } catch { /* router may be restarting */ }
    if (!active()) return;
    noteChannel(status, null);
    if (state.channelReady) { render(); return; }
    if (--polls <= 0 && !gatePending && !status?.connecting) {
      interval = Math.min(interval * 2, 16);
      polls = interval;
      void requestGate().then(gate => {
        if (!active()) return;
        noteChannel(null, gate);
        if (state.channelReady) render();
      });
    }
    watchChannel(version, polls, interval);
  }, 2000);
  channelTimer?.unref?.();
}

async function boot() {
  const version = ++sessionVersion;
  state.channelReady = false;
  state.loading = true;
  state.error = "";
  state.splash = true;
  state.splashDone = false;
  state.splashLine = "Включается временный канал";
  render();
  const host = location.hostname;
  state.preview = host === "127.0.0.1" || host === "localhost";
  // The bar is the open animation. A stuck gate must not keep it on the screen.
  let gate = null;
  let gateDone = false;
  let status = null;
  let statusDone = false;
  const gateRun = (async () => {
    gate = await requestGate();
    gateDone = true;
    if (version !== sessionVersion) return;
    state.gateLine = gate?.line || (gate?.ready ? "временный канал включён" : "временный канал не включился");
    noteChannel(null, gate);
    if (!state.splash) render();
  })();
  (async () => {
    try { status = await api.status(); } catch { status = {}; }
    statusDone = true;
  })();
  await sleep(0);
  // The bar is only the open. Config and a stuck request finish behind the menu.
  for (let i = 0; i < 25 && !(statusDone && gateDone); i++) await sleep(100);
  if (version !== sessionVersion) return;
  if (!status) status = {};
  try {
    if (status.theme) state.theme = status.theme;
    applyExtras(status);
    // Tunnel may stay up after panel logout; never auto-enter from shared router tokens alone.
    noteChannel(status, null);
    if (status.session && canRestoreSession()) {
      state.restoreAvailable = true;
      state.session = status.session;
      state.password = "";
      if (!authReady() && !gateDone) await gateRun;
      if (version !== sessionVersion) return;
      noteChannel(status, gate);
      if (!await loadProfile(version, status)) return;
      await hydrateAfterAuth();
      await waitForConfigs();
      state.restoreAvailable = false;
    } else {
      state.session = null;
      state.profile = null;
      state.servers = null;
    }
  } catch (e) {
    if (version !== sessionVersion) return;
    state.session = null;
    state.profile = null;
    state.error = e.message || "Не удалось загрузить аккаунт";
    try { state.theme = await api.theme(); } catch { state.theme = {}; }
  }
  if (version !== sessionVersion) return;
  state.splashDone = true;
  state.splash = false;
  stopSplashMotion();
  state.loading = false;
  if (!state.theme) {
    try { state.theme = await api.theme(); } catch { state.theme = {}; }
  }
  render();
  watchChannel(version);
}

// Refresh only while the list is visible; never accumulate parallel CGI requests.
setInterval(() => {
  if (!document.hidden && ["devices", "subscription", "bonuses"].includes(state.page)) void refreshProfile();
}, 30_000);
setInterval(() => { void pollUpdate(); }, 2_000);
setInterval(() => { if (!document.hidden && state.session) void checkUpdate(); }, 15 * 60_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.session) void refreshProfile();
});
window.addEventListener("focus", () => {
  if (!document.hidden && state.session) void refreshProfile();
});

boot().then(() => { void checkUpdate(); });

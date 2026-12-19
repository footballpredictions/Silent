const host = location.hostname;
const isPreview = host === "127.0.0.1" || host === "localhost";
const API = isPreview ? "/silent/api" : "/cgi-bin/silent-api";

async function send(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { detail: text || res.statusText };
  }
  if (!res.ok || data.ok === false) {
    const err = new Error(
      formatDetail(data.detail) ||
      (res.status === 401 ? "Неверный email или пароль" : "") ||
      data.error ||
      `HTTP ${res.status}`
    );
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function channelRequest(path, options, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await send(path, { ...options, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

function formatDetail(detail) {
  if (!detail) return "";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((x) => x.msg || x).filter(Boolean).join("; ");
  return String(detail);
}

export const api = {
  updateCheck: () => send("/update-check", { cache: "no-store" }),
  updateStatus: () => send("/update-status", { cache: "no-store" }),
  updateStart: () => send("/update-start", { method: "POST", body: "{}" }),
  status: () => channelRequest("/status", {}, 10000),
  theme: () => send("/theme"),
  login: (email, password) => send("/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  register: (email, password, referral_or_promo) =>
    send("/register", { method: "POST", body: JSON.stringify({ email, password, referral_or_promo }) }),
  forgot: (email) => send("/forgot", { method: "POST", body: JSON.stringify({ email }) }),
  logout: () => send("/logout", { method: "POST", body: "{}" }),
  gate: () => channelRequest("/gate", { method: "POST", body: "{}" }, 65000),
  callIn: (token) => send("/call-in", { method: "POST", body: JSON.stringify({ token }) }),
  callInOff: () => send("/call-in", { method: "POST", body: JSON.stringify({ on: false }) }),
  callInStatus: () => send("/call-in", { cache: "no-store" }),
  vkWait: () => send("/vk-wait", { cache: "no-store" }),
  prepareStart: () => send("/prepare", { method: "POST", body: "{}" }),
  prepareStatus: () => send("/prepare-status", { cache: "no-store" }),
  prepareCancel: () => send("/prepare-cancel", { method: "POST", body: "{}" }),
  connect: () => send("/connect", { method: "POST", body: "{}" }),
  disconnect: () => send("/disconnect", { method: "POST", body: "{}" }),
  renameDevice: (id, name) =>
    send("/device-rename", { method: "POST", body: JSON.stringify({ id, name }) }),
  deleteDevice: (id) =>
    send("/device-delete", { method: "POST", body: JSON.stringify({ id }) }),
  profile: () => send("/profile"),
  servers: () => send("/servers"),
  pickServer: (key) => send("/server", { method: "POST", body: JSON.stringify({ key }) }),
  referral: () => send("/referral"),
  promo: (code) => send("/promo", { method: "POST", body: JSON.stringify({ code }) }),
  paymentProvider: () => send("/pay-provider"),
  pay: (plan_type, provider) => send("/pay", { method: "POST", body: JSON.stringify({ plan_type, provider }) }),
  previewPayment: (plan_type) => send("/pay-preview", { method: "POST", body: JSON.stringify({ plan_type }) }),
  paymentStatus: (label) => send("/pay-status", { method: "POST", body: JSON.stringify({ label }) }),
  dns: () => send("/dns"),
  setDns: (preset, custom) => send("/dns", { method: "POST", body: JSON.stringify({ preset, custom }) }),
  exclusions: () => send("/exclusions"),
  setRuDirect: (enabled) => send("/exclusions", { method: "POST", body: JSON.stringify({ ru_direct: !!enabled }) }),
  log: async () => {
    const res = await fetch(`${API}/log`, { credentials: "same-origin", cache: "no-store" });
    const text = await res.text();
    if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
    return text;
  },
};

/** Like Android PaymentBrowser: no website Referer (YuMoney binds QuickPay to the site). */
export function openPaymentUrl(url) {
  const href = String(url || "").trim();
  if (!href.startsWith("https://yoomoney.ru/quickpay/") && !href.startsWith("https://pay.rollypay.io/pay/")) {
    throw new Error("Сервер не вернул ссылку на оплату");
  }
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.referrerPolicy = "no-referrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const QRCode = require("qrcode");
const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage, Raw } = require("telegram/events");
const { Client: WhatsAppClient, LocalAuth } = require("whatsapp-web.js");

const ROOT = __dirname;
const DATA = path.join(ROOT, "data");
fs.mkdirSync(DATA, { recursive: true });
const telegramChatsPath = path.join(DATA, "telegram-chats.json");

function readTelegramChatLinks() {
  try {
    const parsed = JSON.parse(fs.readFileSync(telegramChatsPath, "utf8"));
    if (!Array.isArray(parsed)) throw new Error("telegram-chats.json deve conter uma lista de links.");
    return [...new Set(parsed.map(value => String(value).trim()).filter(Boolean))];
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

const telegramChatLinks = readTelegramChatLinks();
const logPath = path.join(DATA, "monitor.log");
const recentLogs = [];
const MAX_RECENT_LOGS = 200;

try {
  if (fs.existsSync(logPath)) {
    const lines = fs.readFileSync(logPath, "utf8").trim().split(/\r?\n/);
    for (const line of lines.slice(-MAX_RECENT_LOGS)) {
      try { recentLogs.push(JSON.parse(line)); } catch {}
    }
  }
} catch (err) {
  console.error("Não foi possível carregar o histórico de logs:", err.message);
}

function logEvent(level, event, details = {}) {
  const entry = { at: new Date().toISOString(), level, event, ...details };
  recentLogs.push(entry);
  if (recentLogs.length > MAX_RECENT_LOGS) recentLogs.shift();

  const line = JSON.stringify(entry);
  console.log(line);
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 1024 * 1024) {
      fs.writeFileSync(logPath, "", "utf8");
    }
    fs.appendFileSync(logPath, `${line}\n`, "utf8");
  } catch (err) {
    console.error("Não foi possível gravar monitor.log:", err.message);
  }
}

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));

// Armazenamento JSON sem dependências nativas: evita compilação C++ no Windows.
const alertsPath = path.join(DATA, "alerts.json");
function readAlerts() {
  try {
    const parsed = JSON.parse(fs.readFileSync(alertsPath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
let alerts = readAlerts();
function saveAlerts() {
  fs.writeFileSync(alertsPath, JSON.stringify(alerts, null, 2), "utf8");
}

const settingsPath = path.join(DATA, "settings.json");
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath, "utf8")); }
  catch { return { keywords: ["Ryzen 7 5800X3D"], whatsappNumber: "" }; }
}
let settings = readSettings();
function saveSettings() {
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf8");
}

let telegramClient = null;
let telegramCode = null;
let telegramStatus = "disconnected";
let telegramError = "";
let telegramAccountPhone = "";
let whatsappClient = null;
let whatsappStatus = "starting";
let whatsappQr = null;
let whatsappError = "";
let whatsappAccountPhone = "";
let whatsappLastDelivery = { status: "idle", error: "", at: null };
let sendingPendingAlerts = false;
let monitorStarted = false;
let telegramPollingTimer = null;
let pollingTelegramChats = false;
const monitoredTelegramChats = [];
const processingTelegramMessages = new Set();

function normalizeNumber(value) {
  return String(value || "").replace(/\D/g, "");
}

function formatPhoneNumber(value) {
  const digits = normalizeNumber(value);
  return digits ? `+${digits}` : "";
}

async function updateTelegramAccountPhone() {
  try {
    const account = await telegramClient.getMe();
    telegramAccountPhone = formatPhoneNumber(account.phone);
    logEvent("info", "Número da conta Telegram identificado.", {
      numberAvailable: Boolean(telegramAccountPhone)
    });
  } catch (err) {
    telegramAccountPhone = "";
    logEvent("warn", "Não foi possível identificar o número da conta Telegram.", {
      error: err.message
    });
  }
}

async function updateWhatsAppAccountPhone() {
  const wid = whatsappClient && whatsappClient.info && whatsappClient.info.wid;
  if (!wid) {
    whatsappAccountPhone = "";
    return;
  }
  if (wid.server === "lid") {
    try {
      const [identity] = await whatsappClient.getContactLidAndPhone([wid._serialized]);
      whatsappAccountPhone = formatPhoneNumber(identity && identity.pn && identity.pn.split("@")[0]);
    } catch (err) {
      whatsappAccountPhone = "";
      logEvent("warn", "Não foi possível resolver o LID para o número da conta WhatsApp.", {
        error: err.message
      });
    }
    return;
  }
  whatsappAccountPhone = formatPhoneNumber(wid.user);
}

function normalizeKeywordText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/\s+/g, "");
}

function getPublicTelegramUsername(reference) {
  const value = String(reference || "").trim();
  const url = new URL(value.includes("://") ? value : `https://t.me/${value.replace(/^@/, "")}`);
  if (!["t.me", "www.t.me", "telegram.me", "www.telegram.me"].includes(url.hostname.toLowerCase())) {
    throw new Error("Use um link público t.me ou um @username do Telegram.");
  }

  const username = url.pathname.split("/").filter(Boolean)[0];
  if (!username || username.startsWith("+") || username.toLowerCase() === "joinchat" || username.toLowerCase() === "c") {
    throw new Error("Esse endereço não é um username público de conversa.");
  }
  return username.replace(/^@/, "");
}

async function sendPendingWhatsAppAlerts() {
  if (sendingPendingAlerts) {
    logEvent("debug", "Fila WhatsApp já está sendo processada.");
    return;
  }
  const target = normalizeNumber(settings.whatsappNumber);
  if (!alerts.some(a => a.whatsapp_status === "pending")) return;
  if (!target || !whatsappClient || whatsappStatus !== "ready") {
    const reason = !target ? "Número de destino não configurado." : `WhatsApp não está pronto (status: ${whatsappStatus}).`;
    whatsappLastDelivery = {
      status: "pending",
      error: reason,
      at: null
    };
    logEvent("warn", "Alertas aguardando envio pelo WhatsApp.", {
      reason,
      pendingCount: alerts.filter(a => a.whatsapp_status === "pending").length
    });
    return;
  }

  sendingPendingAlerts = true;
  logEvent("info", "Iniciando envio da fila WhatsApp.", {
    pendingCount: alerts.filter(a => a.whatsapp_status === "pending").length
  });
  try {
    while (whatsappClient && whatsappStatus === "ready") {
      const alert = alerts.find(a => a.whatsapp_status === "pending");
      if (!alert) break;

      logEvent("info", "Enviando alerta ao WhatsApp.", { alertId: alert.id });
      const linkLine = alert.message_url
        ? `\nLink: ${alert.message_url}`
        : "\nLink: não disponível para esta conversa";
      const text = `🔔 PALAVRA-CHAVE ENCONTRADA\n\nCorrespondência: ${alert.keyword}\nConversa: ${alert.group_name}\nHorário: ${new Date(alert.created_at).toLocaleString("pt-BR")}\n\nMensagem original:\n${alert.message}${linkLine}`;
      try {
        await whatsappClient.sendMessage(`${target}@c.us`, text);
        alert.whatsapp_status = "sent";
        alert.whatsapp_error = "";
        whatsappLastDelivery = { status: "sent", error: "", at: new Date().toISOString() };
        logEvent("info", "Alerta enviado ao WhatsApp.", { alertId: alert.id });
      } catch (err) {
        alert.whatsapp_status = "failed";
        alert.whatsapp_error = err.message;
        whatsappLastDelivery = { status: "failed", error: err.message, at: new Date().toISOString() };
        logEvent("error", "Falha ao enviar alerta para o WhatsApp.", { alertId: alert.id, error: err.message });
      }
      saveAlerts();
    }
  } catch (err) {
    logEvent("error", "Erro ao processar a fila WhatsApp.", { error: err.message });
    throw err;
  } finally {
    sendingPendingAlerts = false;
  }
}

async function processTelegramMessage(message, source = "event") {
  if (!message) {
    logEvent("warn", "Evento Telegram recebido sem mensagem.", { source });
    return true;
  }

  const peer = message.peerId;
  const peerId = peer && (peer.userId || peer.chatId || peer.channelId);
  const messageId = String(message.id || "");
  const processingKey = `${String(message.chatId || peerId || "unknown")}:${messageId}`;
  if (processingTelegramMessages.has(processingKey)) return true;
  processingTelegramMessages.add(processingKey);

  try {
    const messageText = (message.message || "").trim();
    const hasMedia = Boolean(message.media && !(message.media instanceof Api.MessageMediaEmpty));
    const mediaType = hasMedia ? message.media.className : "";
    logEvent("info", "Mensagem recebida do Telegram.", {
      source,
      outgoing: Boolean(message.out),
      hasText: Boolean(messageText),
      textLength: messageText.length,
      peerType: peer && peer.className,
      mediaType,
      messageId
    });
    if (message.out) {
      logEvent("debug", "Mensagem própria ignorada.", { messageId });
      return true;
    }

    if (!messageText && !mediaType) {
      logEvent("debug", "Mensagem sem texto ignorada.", { messageId });
      return true;
    }
    const body = messageText || "[Mensagem com mídia sem texto]";

    const keywords = (settings.keywords || []).filter(Boolean);
    const matchAll = keywords.includes("*");
    const normalizedBody = normalizeKeywordText(body);
    const matched = matchAll
      ? "Todas as mensagens (teste)"
      : keywords.find(k => normalizedBody.includes(normalizeKeywordText(k)));
    if (!matched) {
      logEvent("info", "Mensagem sem correspondência de palavra-chave.", {
        messageId,
        keywordsCount: keywords.length,
        matchAll
      });
      return true;
    }

    let chat = null;
    try {
      chat = await telegramClient.getEntity(peer);
    } catch (err) {
      const missingEntity = String(err.message).includes("Could not find the input entity");
      logEvent("warn", "Entidade da conversa Telegram indisponível; continuando com dados da mensagem.", {
        messageId,
        peerType: peer && peer.className,
        error: missingEntity ? "Entidade não encontrada no cache local." : err.message
      });
    }

    const peerType = peer && peer.className;
    const chatName = chat ? [chat.firstName, chat.lastName].filter(Boolean).join(" ") : "";
    const fallbackName = peerType === "PeerUser" ? "Conversa privada" : "Conversa do Telegram";
    const groupName = (chat && (chat.title || chatName || chat.username)) || fallbackName;
    const chatId = String(message.chatId || (chat && chat.id) || peerId || "unknown");
    const username = chat && chat.username;
    let messageUrl = "";
    if (username) messageUrl = `https://t.me/${username}/${messageId}`;
    else if (String(chatId).startsWith("-100")) {
      messageUrl = `https://t.me/c/${String(chatId).slice(4)}/${messageId}`;
    }

    const createdAt = new Date((message.date || Math.floor(Date.now() / 1000)) * 1000).toISOString();
    const duplicate = alerts.some(a =>
      a.telegram_chat_id === chatId && a.telegram_message_id === messageId
    );
    if (duplicate) {
      logEvent("warn", "Alerta duplicado ignorado.", { messageId, peerType });
      return true;
    }

    alerts.unshift({
      id: Date.now(),
      created_at: createdAt,
      group_name: groupName,
      keyword: matched,
      message: body,
      message_url: messageUrl,
      telegram_chat_id: chatId,
      telegram_message_id: messageId,
      whatsapp_status: "pending",
      whatsapp_error: ""
    });
    alerts = alerts.slice(0, 500);
    saveAlerts();
    logEvent("info", "Correspondência encontrada e alerta salvo.", {
      alertId: alerts[0].id,
      messageId,
      peerType,
      source,
      whatsappStatus: whatsappStatus,
      destinationConfigured: Boolean(normalizeNumber(settings.whatsappNumber))
    });
    await sendPendingWhatsAppAlerts();
    return true;
  } catch (err) {
    logEvent("error", "Erro ao processar mensagem do Telegram.", {
      messageId,
      source,
      error: err.message
    });
    return false;
  } finally {
    processingTelegramMessages.delete(processingKey);
  }
}

async function pollMonitoredTelegramChats() {
  if (pollingTelegramChats || !telegramClient || telegramStatus !== "connected") return;
  pollingTelegramChats = true;
  try {
    for (const monitoredChat of monitoredTelegramChats) {
      try {
        const messages = await telegramClient.getMessages(monitoredChat.inputEntity, {
          limit: 100,
          minId: monitoredChat.lastMessageId
        });
        const newMessages = Array.from(messages)
          .filter(message => Number(message.id) > monitoredChat.lastMessageId)
          .sort((a, b) => Number(a.id) - Number(b.id));

        for (const message of newMessages) {
          logEvent("info", "Nova mensagem encontrada na consulta periódica do canal.", {
            channel: monitoredChat.username,
            messageId: String(message.id)
          });
          const processed = await processTelegramMessage(message, "poll");
          if (!processed) break;
          monitoredChat.lastMessageId = Number(message.id);
        }
      } catch (err) {
        logEvent("error", "Falha ao consultar canal monitorado.", {
          channel: monitoredChat.username,
          error: err.message
        });
      }
    }
  } finally {
    pollingTelegramChats = false;
  }
}

async function startTelegramChatPolling() {
  if (telegramPollingTimer) clearInterval(telegramPollingTimer);
  monitoredTelegramChats.length = 0;

  for (const reference of telegramChatLinks) {
    try {
      const username = getPublicTelegramUsername(reference);
      const entity = await telegramClient.getEntity(username);
      if (!entity || !["Channel", "Chat"].includes(entity.className)) {
        throw new Error("O link não aponta para um grupo ou canal.");
      }
      const inputEntity = await telegramClient.getInputEntity(entity);
      const latestMessages = await telegramClient.getMessages(inputEntity, { limit: 1 });
      const lastMessageId = latestMessages.length ? Number(latestMessages[0].id) : 0;
      monitoredTelegramChats.push({ username, inputEntity, lastMessageId });
      logEvent("info", "Canal adicionado à consulta periódica.", {
        channel: username,
        entityType: entity.className,
        lastMessageId
      });
    } catch (err) {
      logEvent("error", "Não foi possível preparar o canal para consulta periódica.", {
        reference,
        error: err.message
      });
    }
  }

  if (!monitoredTelegramChats.length) {
    logEvent("warn", "Nenhum canal configurado para consulta periódica.");
    return;
  }

  await pollMonitoredTelegramChats();
  telegramPollingTimer = setInterval(() => {
    void pollMonitoredTelegramChats();
  }, 10000);
  logEvent("info", "Consulta periódica de canais iniciada.", {
    channelCount: monitoredTelegramChats.length,
    intervalSeconds: 10
  });
}

function stopTelegramChatPolling() {
  if (telegramPollingTimer) clearInterval(telegramPollingTimer);
  telegramPollingTimer = null;
  monitoredTelegramChats.length = 0;
}

async function startTelegramMonitor() {
  if (!telegramClient || monitorStarted) {
    logEvent("warn", "Monitor Telegram não iniciado.", {
      clientAvailable: Boolean(telegramClient),
      alreadyStarted: monitorStarted
    });
    return;
  }
  monitorStarted = true;
  logEvent("info", "Monitor Telegram iniciado.");
  telegramClient.addEventHandler((update) => {
    const message = update.message && typeof update.message === "object" ? update.message : update;
    const text = typeof update.message === "string" ? update.message : message.message || "";
    logEvent("debug", "Atualização bruta de mensagem recebida do Telegram.", {
      updateType: update.className || update.constructor.name,
      peerType: message.peerId && message.peerId.className,
      messageId: String(message.id || ""),
      hasText: Boolean(text),
      textLength: text.length
    });
  }, new Raw({
    types: [
      Api.UpdateNewMessage,
      Api.UpdateNewChannelMessage,
      Api.UpdateShortMessage,
      Api.UpdateShortChatMessage
    ]
  }));
  logEvent("info", "Rastreador de atualizações brutas Telegram registrado.");
  telegramClient.addEventHandler(event => processTelegramMessage(event.message), new NewMessage({}));

  try {
    const dialogs = await telegramClient.getDialogs({ limit: 500 });
    const channelCount = dialogs.filter(dialog =>
      dialog.entity && dialog.entity.className === "Channel"
    ).length;
    logEvent("info", "Cache de conversas Telegram carregado.", {
      dialogCount: dialogs.length,
      channelCount
    });
  } catch (err) {
    logEvent("error", "Não foi possível carregar o cache de conversas Telegram.", {
      error: err.message
    });
  }

  await startTelegramChatPolling();
}

function createTelegramClient(session = "") {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH;
  if (!apiId || !apiHash) throw new Error("Configure TELEGRAM_API_ID e TELEGRAM_API_HASH no arquivo .env.");
  return new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
    autoReconnect: true
  });
}

async function initWhatsApp() {
  logEvent("info", "Inicializando cliente WhatsApp.");
  try {
    whatsappClient = new WhatsAppClient({
      authStrategy: new LocalAuth({ dataPath: path.join(DATA, "whatsapp-session") }),
      puppeteer: { headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] }
    });

    whatsappClient.on("qr", async qr => {
      try {
        whatsappQr = await QRCode.toDataURL(qr);
        whatsappStatus = "qr";
        logEvent("info", "WhatsApp aguardando leitura do QR Code no painel.");
      } catch (err) {
        whatsappStatus = "error";
        whatsappError = err.message;
        logEvent("error", "Falha ao gerar QR Code do WhatsApp.", { error: err.message });
      }
    });
    whatsappClient.on("authenticated", () => {
      whatsappStatus = "authenticated";
      whatsappQr = null;
      logEvent("info", "WhatsApp autenticado; aguardando inicialização.");
    });
    whatsappClient.on("ready", async () => {
      whatsappStatus = "ready";
      whatsappQr = null;
      whatsappError = "";
      await updateWhatsAppAccountPhone();
      logEvent("info", "WhatsApp pronto para envio.");
      void sendPendingWhatsAppAlerts();
    });
    whatsappClient.on("auth_failure", msg => {
      whatsappStatus = "error";
      whatsappError = String(msg);
      logEvent("error", "Falha de autenticação do WhatsApp.", { error: whatsappError });
    });
    whatsappClient.on("disconnected", reason => {
      whatsappStatus = "disconnected";
      logEvent("warn", "WhatsApp desconectado.", { reason: String(reason) });
    });

    await whatsappClient.initialize();
  }
  catch (err) {
    whatsappStatus = "error";
    whatsappError = err.message;
    logEvent("error", "Falha ao iniciar WhatsApp.", { error: err.message });
  }
}

app.get("/api/status", (_req, res) => {
  res.json({
    telegram: { status: telegramStatus, error: telegramError, accountPhone: telegramAccountPhone },
    whatsapp: { status: whatsappStatus, qr: whatsappQr, error: whatsappError, accountPhone: whatsappAccountPhone },
    whatsappLastDelivery,
    settings
  });
});

app.post("/api/settings", (req, res) => {
  const keywords = Array.isArray(req.body.keywords)
    ? req.body.keywords.map(v => String(v).trim()).filter(Boolean)
    : [];
  settings.keywords = [...new Set(keywords)];
  settings.whatsappNumber = normalizeNumber(req.body.whatsappNumber);
  saveSettings();
  for (const alert of alerts) {
    if (alert.whatsapp_status === "failed") {
      alert.whatsapp_status = "pending";
      alert.whatsapp_error = "";
    }
  }
  saveAlerts();
  void sendPendingWhatsAppAlerts();
  res.json({ ok: true, settings });
});

app.post("/api/telegram/send-code", async (req, res) => {
  try {
    const phoneNumber = String(req.body.phoneNumber || "").trim();
    if (!phoneNumber) return res.status(400).json({ error: "Informe o telefone com código do país." });

    logEvent("info", "Solicitando código de acesso ao Telegram.");
    if (telegramClient) {
      stopTelegramChatPolling();
      monitorStarted = false;
      try { await telegramClient.disconnect(); } catch {}
    }
    telegramAccountPhone = "";
    telegramClient = createTelegramClient();
    await telegramClient.connect();
    const sent = await telegramClient.sendCode(
      { apiId: Number(process.env.TELEGRAM_API_ID), apiHash: process.env.TELEGRAM_API_HASH },
      phoneNumber
    );
    telegramCode = { phoneNumber, phoneCodeHash: sent.phoneCodeHash };
    telegramStatus = "awaiting_code";
    logEvent("info", "Código de acesso do Telegram solicitado.");
    res.json({ ok: true, message: "Código solicitado. Confira o Telegram (ou SMS, conforme sua conta)." });
  } catch (err) {
    telegramStatus = "error";
    telegramError = err.message;
    logEvent("error", "Falha ao solicitar código do Telegram.", { error: err.message });
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/telegram/verify-code", async (req, res) => {
  try {
    if (!telegramClient || !telegramCode) return res.status(400).json({ error: "Solicite um código primeiro." });
    const code = String(req.body.code || "").trim();
    if (!code) return res.status(400).json({ error: "Informe o código recebido." });

    logEvent("info", "Validando código de acesso do Telegram.");
    try {
      await telegramClient.invoke(new Api.auth.SignIn({
        phoneNumber: telegramCode.phoneNumber,
        phoneCodeHash: telegramCode.phoneCodeHash,
        phoneCode: code
      }));
    } catch (err) {
      if (err.errorMessage === "SESSION_PASSWORD_NEEDED" || err.message.includes("SESSION_PASSWORD_NEEDED")) {
        const password = String(req.body.password || "");
        if (!password) return res.status(200).json({ needsPassword: true, message: "Sua conta exige a senha de verificação em duas etapas." });
        await telegramClient.signInWithPassword(
          { apiId: Number(process.env.TELEGRAM_API_ID), apiHash: process.env.TELEGRAM_API_HASH },
          { password: async () => password }
        );
      } else {
        throw err;
      }
    }

    const session = telegramClient.session.save();
    fs.writeFileSync(path.join(DATA, "telegram.session"), session, "utf8");
    telegramStatus = "connected";
    telegramError = "";
    telegramCode = null;
    await updateTelegramAccountPhone();
    logEvent("info", "Telegram autenticado.");
    await startTelegramMonitor();
    res.json({ ok: true, message: "Telegram conectado e monitoramento iniciado." });
  } catch (err) {
    telegramStatus = "error";
    telegramError = err.message;
    logEvent("error", "Falha ao autenticar Telegram.", { error: err.message });
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/alerts", (_req, res) => {
  res.json(alerts.slice(0, 100));
});

app.get("/api/logs", (_req, res) => {
  res.json(recentLogs.slice(-100).reverse());
});

app.post("/api/whatsapp/test", async (_req, res) => {
  const target = normalizeNumber(settings.whatsappNumber);
  if (!target) {
    const error = "Configure e salve o número de destino do WhatsApp antes do teste.";
    logEvent("error", "Teste de envio WhatsApp não iniciado.", { reason: error });
    return res.status(400).json({ error });
  }
  if (!whatsappClient || whatsappStatus !== "ready") {
    const error = `WhatsApp não está pronto (status: ${whatsappStatus}).`;
    logEvent("warn", "Teste de envio WhatsApp não iniciado.", { reason: error });
    return res.status(503).json({ error });
  }

  logEvent("info", "Iniciando teste direto de envio WhatsApp.");
  try {
    await whatsappClient.sendMessage(
      `${target}@c.us`,
      `Teste do TelegramWhatsAppMonitor: envio realizado em ${new Date().toLocaleString("pt-BR")}.`
    );
    logEvent("info", "Teste direto enviado ao WhatsApp.");
    res.json({ ok: true, message: "Mensagem de teste enviada ao número salvo." });
  } catch (err) {
    logEvent("error", "Falha no teste direto de envio WhatsApp.", { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/telegram/disconnect", async (_req, res) => {
  try {
    stopTelegramChatPolling();
    if (telegramClient) await telegramClient.disconnect();
    telegramClient = null;
    monitorStarted = false;
    telegramStatus = "disconnected";
    telegramAccountPhone = "";
    try { fs.unlinkSync(path.join(DATA, "telegram.session")); } catch {}
    logEvent("info", "Sessão Telegram desconectada pelo painel.");
    res.json({ ok: true });
  } catch (err) {
    logEvent("error", "Falha ao desconectar Telegram.", { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

async function restoreTelegram() {
  const sessionFile = path.join(DATA, "telegram.session");
  if (!fs.existsSync(sessionFile)) {
    logEvent("warn", "Nenhuma sessão Telegram salva; conecte pelo painel.");
    return;
  }
  try {
    logEvent("info", "Tentando restaurar sessão Telegram.");
    telegramClient = createTelegramClient(fs.readFileSync(sessionFile, "utf8"));
    await telegramClient.connect();
    if (await telegramClient.checkAuthorization()) {
      telegramStatus = "connected";
      await updateTelegramAccountPhone();
      await startTelegramMonitor();
      logEvent("info", "Sessão Telegram restaurada.");
    } else {
      telegramStatus = "disconnected";
      logEvent("warn", "Sessão Telegram sem autorização.");
    }
  } catch (err) {
    telegramStatus = "error";
    telegramError = err.message;
    logEvent("error", "Não foi possível restaurar Telegram.", { error: err.message });
  }
}

let shuttingDown = false;
let server;

async function shutdownServer() {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent("info", "Encerrando servidor solicitado pelo controlador da bandeja.");
  stopTelegramChatPolling();

  const shutdownTimeout = setTimeout(() => {
    logEvent("error", "Tempo limite ao encerrar o servidor.");
    process.exit(1);
  }, 15000);
  shutdownTimeout.unref();

  const serverClosed = new Promise((resolve, reject) => {
    server.close(err => err ? reject(err) : resolve());
  });

  if (telegramClient) {
    try {
      await telegramClient.disconnect();
    } catch (err) {
      logEvent("error", "Falha ao desconectar Telegram durante o encerramento.", { error: err.message });
    }
    telegramClient = null;
  }

  if (whatsappClient) {
    try {
      await whatsappClient.destroy();
    } catch (err) {
      logEvent("error", "Falha ao encerrar WhatsApp durante o encerramento.", { error: err.message });
    }
    whatsappClient = null;
  }

  try {
    await serverClosed;
    clearTimeout(shutdownTimeout);
    process.exit(0);
  } catch (err) {
    clearTimeout(shutdownTimeout);
    logEvent("error", "Falha ao fechar o servidor HTTP.", { error: err.message });
    process.exit(1);
  }
}

server = app.listen(Number(process.env.PORT || 3000), "127.0.0.1", async () => {
  logEvent("info", "Servidor iniciado.", {
    port: Number(process.env.PORT || 3000),
    telegramApiConfigured: Boolean(process.env.TELEGRAM_API_ID && process.env.TELEGRAM_API_HASH),
    keywordCount: (settings.keywords || []).length,
    whatsappDestinationConfigured: Boolean(normalizeNumber(settings.whatsappNumber))
  });
  if (shuttingDown) return;
  await restoreTelegram();
  if (!shuttingDown) await initWhatsApp();
});

process.on("SIGINT", shutdownServer);
process.on("SIGTERM", shutdownServer);

if (process.env.TWM_TRAY_CONTROL === "1") {
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", command => {
    if (command.trim() === "stop") void shutdownServer();
  });
  process.stdin.on("end", () => void shutdownServer());
}

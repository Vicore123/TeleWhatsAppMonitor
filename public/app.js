const $ = id => document.getElementById(id);
let activeSettings = {keywords:[],whatsappNumber:""};
async function api(url, options={}) {
  const response = await fetch(url, { headers: {"Content-Type":"application/json"}, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Falha na solicitação");
  return data;
}
function setDot(id, status) {
  $(id).className = "dot " + (["connected","ready"].includes(status) ? "good" : status === "error" ? "bad" : "");
}
function labelStatus(status) {
  return ({connected:"Conectado",ready:"Conectado",authenticated:"Autenticado",disconnected:"Desconectado",awaiting_code:"Aguardando código",qr:"Aguardando QR Code",starting:"Iniciando",error:"Erro"})[status] || status;
}
function renderActiveKeywords(keywords) {
  $("active-keywords").innerHTML = keywords.length
    ? keywords.map(keyword => `<span class="keyword-chip">${escapeHtml(keyword)}</span>`).join("")
    : '<span class="muted">Nenhuma palavra-chave ativa.</span>';
}
function renderAccountNumber(id, number, status) {
  const connected = status === "connected" || status === "ready";
  $(id).textContent = number
    ? `${connected ? "Número conectado" : "Último número conectado"}: ${number}`
    : "Número da conta não identificado";
}
async function refreshStatus() {
  try {
    const s = await api("/api/status");
    $("tg-status").textContent = labelStatus(s.telegram.status);
    $("wa-status").textContent = labelStatus(s.whatsapp.status);
    setDot("tg-dot", s.telegram.status); setDot("wa-dot", s.whatsapp.status);
    $("tg-error").textContent = s.telegram.error || "";
    $("wa-error").textContent = s.whatsapp.error || (s.whatsappLastDelivery.status === "failed" ? s.whatsappLastDelivery.error : "");
    const delivery = s.whatsappLastDelivery;
    const deliveryLabels = {sent:"Último alerta enviado ao WhatsApp",pending:"Alerta aguardando o WhatsApp",failed:"Falha no envio do último alerta"};
    $("wa-delivery").textContent = deliveryLabels[delivery.status] || "";
    renderAccountNumber("tg-number", s.telegram.accountPhone, s.telegram.status);
    renderAccountNumber("wa-number", s.whatsapp.accountPhone, s.whatsapp.status);
    $("overall").textContent = s.telegram.status === "connected" && s.whatsapp.status === "ready" ? "Monitor pronto" : "Configuração pendente";
    activeSettings = {
      keywords: s.settings.keywords || [],
      whatsappNumber: s.settings.whatsappNumber || ""
    };
    renderActiveKeywords(activeSettings.keywords);
    if (document.activeElement !== $("phone")) {
      $("phone").value = activeSettings.whatsappNumber;
    }
    $("keyword-count").textContent = activeSettings.keywords.length;
    if (s.whatsapp.qr) { $("wa-qr").src = s.whatsapp.qr; $("wa-qr").hidden = false; $("wa-instructions").textContent = "Escaneie este QR Code pelo WhatsApp."; }
    else { $("wa-qr").hidden = true; $("wa-instructions").textContent = s.whatsapp.status === "ready" ? "WhatsApp conectado e pronto para receber alertas." : "Aguardando QR Code ou conexão."; }
  } catch(e) { $("overall").textContent = "Servidor indisponível"; }
}
async function refreshAlerts() {
  const rows = await api("/api/alerts");
  const deliveryLabels = {sent:"Enviado ao WhatsApp",pending:"Aguardando WhatsApp",failed:"Falha no envio"};
  $("alerts").innerHTML = rows.length ? rows.map(a => `<article class="alert"><div class="alert-top"><span>${escapeHtml(a.group_name)}</span><span>${new Date(a.created_at).toLocaleString("pt-BR")}</span></div><strong>${escapeHtml(a.keyword)}</strong><p>${escapeHtml(a.message)}</p>${deliveryLabels[a.whatsapp_status] ? `<p class="muted">${deliveryLabels[a.whatsapp_status]}${a.whatsapp_error ? `: ${escapeHtml(a.whatsapp_error)}` : ""}</p>` : ""}${a.message_url ? `<a href="${a.message_url}" target="_blank" rel="noopener">Abrir mensagem no Telegram ↗</a>` : ""}</article>`).join("") : '<p class="muted">Nenhuma oferta encontrada ainda.</p>';
}
async function refreshLogs() {
  try {
    const rows = await api("/api/logs");
    $("logs").innerHTML = rows.length ? rows.map(log => {
      const details = Object.fromEntries(Object.entries(log).filter(([key]) => !["at", "level", "event"].includes(key)));
      return `<article class="log-entry"><time>${escapeHtml(new Date(log.at).toLocaleString("pt-BR"))}</time><strong class="${log.level === "error" ? "log-error" : log.level === "warn" ? "log-warn" : ""}">${escapeHtml(log.level.toUpperCase())}</strong><span>${escapeHtml(log.event)}</span><code>${escapeHtml(JSON.stringify(details))}</code></article>`;
    }).join("") : '<p class="muted">Nenhum evento registrado.</p>';
  } catch(e) {
    $("logs").textContent = `Não foi possível carregar os logs: ${e.message}`;
  }
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
$("save-keywords").onclick = async () => {
  try {
    const result = await api("/api/settings", {method:"POST",body:JSON.stringify({
      keywords:$("keywords").value.split("\n").map(x=>x.trim()).filter(Boolean),
      whatsappNumber:activeSettings.whatsappNumber
    })});
    activeSettings = {...activeSettings, keywords:result.settings.keywords};
    $("keywords").value = "";
    $("keywords-result").textContent = "Palavras-chave atualizadas.";
    $("keyword-count").textContent = activeSettings.keywords.length;
    renderActiveKeywords(activeSettings.keywords);
  } catch(e) { $("keywords-result").textContent = e.message; }
};
$("save-whatsapp").onclick = async () => {
  try {
    const result = await api("/api/settings", {method:"POST",body:JSON.stringify({
      keywords:activeSettings.keywords,
      whatsappNumber:$("phone").value
    })});
    activeSettings = {
      keywords:result.settings.keywords,
      whatsappNumber:result.settings.whatsappNumber
    };
    $("whatsapp-settings-result").textContent = "Número de destino atualizado.";
    $("phone").value = activeSettings.whatsappNumber;
  } catch(e) { $("whatsapp-settings-result").textContent = e.message; }
};
$("test-whatsapp").onclick = async () => {
  $("test-whatsapp-result").textContent = "Enviando teste...";
  try {
    const result = await api("/api/whatsapp/test", {method:"POST",body:"{}"});
    $("test-whatsapp-result").textContent = result.message;
    await refreshLogs();
  } catch(e) {
    $("test-whatsapp-result").textContent = e.message;
    await refreshLogs();
  }
};
$("send-code").onclick = async () => {
  try { const r = await api("/api/telegram/send-code",{method:"POST",body:JSON.stringify({phoneNumber:$("tg-phone").value})}); $("tg-result").textContent = r.message; refreshStatus(); }
  catch(e) { $("tg-result").textContent = e.message; }
};
$("verify-code").onclick = async () => {
  try {
    const r = await api("/api/telegram/verify-code",{method:"POST",body:JSON.stringify({code:$("tg-code").value,password:$("tg-password").value})});
    $("tg-result").textContent = r.message;
    if (r.needsPassword) $("tg-result").textContent += " Informe a senha de duas etapas e confirme novamente.";
    await refreshStatus();
  } catch(e) { $("tg-result").textContent = e.message; }
};
$("refresh").onclick = refreshAlerts;
$("refresh-logs").onclick = refreshLogs;
refreshStatus(); refreshAlerts(); refreshLogs();
setInterval(refreshStatus, 4000);
setInterval(refreshAlerts, 12000);
setInterval(refreshLogs, 4000);
import { derive, freshSalt, seal, unseal, checkEnvelope } from "./vault-crypto.js";

const $ = selector => document.querySelector(selector);
const vaultKey = "pauta-vault-v1";
const studioKey = "pauta-creator-v1:personal";
const vaultType = "pauta-local";
const backupType = "pauta-backup";
const groups = ["accounts", "platforms", "campaigns", "deliveries", "payments"];
const services = [...$("#credential").elements.service.options].map(o => o.value);
let session, pending, editing, timer, busy = false;
const status = message => { $("#status").textContent = message; };

function resetEditor() {
  editing = null;
  const form = $("#credential");
  form.reset();
  form.elements.password.type = "password";
  $("#reveal").textContent = "Mostrar senha";
  form.hidden = true;
}

function lock() {
  session = pending = null;
  clearTimeout(timer);
  resetEditor();
  for (const form of document.forms) form.reset();
  $("#entries").replaceChildren();
  $("#credential").elements.instagram.replaceChildren();
  $("#counts").textContent = "";
  $("#preview").hidden = $("#private").hidden = $("#lock").hidden = true;
  $("#gate").hidden = false;
  const exists = localStorage.getItem(vaultKey) !== null;
  $("#confirm-label").hidden = exists;
  $("#gate").elements.confirm.required = !exists;
  $("#gate-title").textContent = exists ? "Acessar logins" : "Configurar este dispositivo";
  $("#hint").textContent = exists ? "Digite seu PIN para consultar ou editar." :
    "Escolha um PIN de 8 a 32 dígitos. Em outro dispositivo, configure um novo PIN e restaure seu arquivo de backup.";
  $("#enter").textContent = exists ? "Desbloquear" : "Criar PIN";
  status("");
}
function activity() {
  if (session) {
    clearTimeout(timer);
    timer = setTimeout(() => { lock(); status("Bloqueado após 5 minutos sem atividade."); }, 300000);
  }
}

function renderEntries() {
  const list = $("#entries");
  list.replaceChildren();
  for (const item of session.entries) {
    const row = document.createElement("div");
    row.className = "row";
    const description = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = item.service + (item.handle ? " · " + item.handle : "");
    const email = document.createElement("p");
    const instagram = session.entries.find(i => i.id === item.instagram);
    email.textContent = [item.email, item.phone].filter(Boolean).join(" · ") + (instagram ? " · Instagram principal: " + (instagram.handle || instagram.email || instagram.phone) : "");
    description.append(title, email);
    const edit = document.createElement("button");
    edit.textContent = "Ver ou editar";
    edit.onclick = () => openEditor(item);
    row.append(description, edit);
    list.append(row);
  }
  if (!list.childElementCount) list.textContent = "Nenhum login cadastrado.";
}

function fields() {
  const form = $("#credential");
  $("#ig-label").hidden = form.elements.service.value !== "Facebook";
  const mailbox = form.elements.service.value === "E-mail";
  $("#handle-label").hidden = $("#phone-label").hidden = mailbox;
  form.elements.email.required = mailbox;
}
function openEditor(item) {
  resetEditor();
  editing = item?.id;
  const form = $("#credential");
  form.elements.instagram.replaceChildren(new Option("Sem vínculo", ""));
  for (const ig of session.entries.filter(i => i.service === "Instagram" && i.id !== editing)) {
    form.elements.instagram.add(new Option(ig.handle || ig.email || ig.phone, ig.id));
  }
  if (item) for (const name of ["service","handle","email","phone","password","instagram"]) {
    form.elements[name].value = item[name] ?? "";
  }
  form.hidden = false;
  fields();
  form.elements.service.focus();
}

function studioData(raw) {
  return raw === null ? Object.fromEntries(groups.map(g => [g, []])) : JSON.parse(raw);
}
function validate(snapshot) {
  const invalid = () => { throw Error("Conteúdo de backup inválido."); };
  const entries = snapshot?.entries;
  if (!Array.isArray(entries)) invalid();
  const ids = new Set();
  for (const item of entries) {
    if (!item || !services.includes(item.service) ||
        ["id","email","handle","password","instagram"].some(k => typeof item[k] !== "string") ||
        (item.phone !== undefined && typeof item.phone !== "string") ||
        !item.id || ids.has(item.id)) invalid();
    ids.add(item.id);
  }
  if (entries.some(i => i.instagram && (i.service !== "Facebook" ||
      !entries.some(g => g.service === "Instagram" && g.id === i.instagram)))) invalid();
  const studio = snapshot.studio;
  for (const group of groups) {
    if (!Array.isArray(studio?.[group])) invalid();
    const seen = new Set();
    for (const record of studio[group]) {
      if (typeof record?.id !== "string" || !record.id || seen.has(record.id)) invalid();
      seen.add(record.id);
      for (const [k,v] of Object.entries(record)) {
        if (k === "accounts" && group === "platforms") {
          if (!Array.isArray(v) || v.some(id => typeof id !== "string")) invalid();
        } else if (k === "fee" || k === "amount") {
          if (!Number.isSafeInteger(v) || v < 0) invalid();
        } else if (typeof v !== "string") invalid();
      }
    }
  }
  for (const row of [...studio.deliveries, ...studio.payments]) {
    if (!studio.campaigns.some(c => c.id === row.campaign)) invalid();
  }
}

function run(action) {
  return async event => {
    event?.preventDefault();
    if (busy) return;
    busy = true;
    try { await action(); }
    catch (error) {
      status(error.name === "OperationError" ? "PIN ou senha incorreta, ou arquivo danificado." :
        error instanceof SyntaxError ? "Arquivo inválido ou incompleto." : error.message);
    } finally { busy = false; }
  };
}

// Serialize snapshot changes across vault tabs. Verify revisions again after crypto awaits.
async function writeVault(current, entries, restore) {
  const encrypted = JSON.stringify(await seal(current.key, current.salt, vaultType, entries));
  await navigator.locks.request(vaultKey, () => {
    if (localStorage.getItem(vaultKey) !== current.raw ||
        (current.raw !== null && session !== current)) throw Error("O cofre mudou. Desbloqueie novamente.");
    if (restore && localStorage.getItem(studioKey) !== restore.raw) throw Error("O estúdio mudou. Confira o backup novamente.");
    if (restore) localStorage.setItem(studioKey, JSON.stringify(restore.studio));
    try { localStorage.setItem(vaultKey, encrypted); }
    catch (e) {
      if (restore) {
        if (restore.raw === null) localStorage.removeItem(studioKey);
        else localStorage.setItem(studioKey, restore.raw);
      }
      throw e;
    }
    current.raw = encrypted;
    current.entries = entries;
  });
}

$("#gate").onsubmit = run(async () => {
  const form = $("#gate");
  const pin = form.elements.pin.value;
  const raw = localStorage.getItem(vaultKey);
  if (!raw && pin !== form.elements.confirm.value) throw Error("Os PINs precisam coincidir.");
  const box = raw && JSON.parse(raw);
  if (box) checkEnvelope(box, vaultType);
  const salt = box ? box.salt : freshSalt();
  const key = await derive(pin, salt, true, !box);
  const current = { raw, key, salt, entries: box ? await unseal(key, box) : [] };
  if (!box) await writeVault(current, []);
  if (localStorage.getItem(vaultKey) !== current.raw) throw Error("O cofre mudou. Tente novamente.");
  session = current;
  form.reset();
  form.hidden = true;
  $("#private").hidden = $("#lock").hidden = false;
  renderEntries(); activity(); status("");
});
$("#credential").onsubmit = run(async () => {
  const current = session;
  const values = Object.fromEntries(new FormData($("#credential")));
  if (values.service !== "Facebook") values.instagram = "";
  values.phone = values.phone.trim();
  if (values.service === "E-mail") {
    values.handle = "";
    values.phone = "";
  }
  if (!values.email && !values.phone) throw Error("Informe o e-mail ou o telefone de login.");
  if (values.service !== "Instagram" && current.entries.some(i => i.instagram === editing)) {
    throw Error("Remova primeiro o vínculo na conta do Facebook.");
  }
  const item = {...values, id: editing || crypto.randomUUID()};
  const entries = editing ? current.entries.map(i => i.id === editing ? item : i) : [...current.entries, item];
  await writeVault(current, entries);
  resetEditor(); renderEntries(); status("Login salvo.");
});
$("#backup").onsubmit = run(async () => {
  const current = session;
  const form = $("#backup");
  if (form.elements.pass.value !== form.elements.confirm.value) throw Error("As senhas do backup precisam coincidir.");
  const snapshot = { entries: current.entries, studio: studioData(localStorage.getItem(studioKey)) };
  validate(snapshot);
  const salt = freshSalt();
  const key = await derive(form.elements.pass.value, salt);
  const box = await seal(key, salt, backupType, snapshot);
  if (session !== current) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(box)], {type:"application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "pauta-estudio-" + new Date().toISOString().slice(0,10) + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  form.reset(); status("Backup gerado. Guarde o arquivo e a senha.");
});
$("#restore").onsubmit = run(async () => {
  const current = session;
  pending = null;
  $("#preview").hidden = true;
  const form = $("#restore");
  const file = form.elements.file.files[0];
  if (file.size > 32 * 1024 * 1024) throw Error("Arquivo acima de 32 MB.");
  const box = JSON.parse(await file.text());
  checkEnvelope(box, backupType);
  const key = await derive(form.elements.pass.value, box.salt);
  const snapshot = await unseal(key, box);
  validate(snapshot);
  if (session !== current) return;
  pending = {...snapshot, raw: localStorage.getItem(studioKey)};
  $("#counts").textContent = "Arquivo conferido: " + snapshot.entries.length + " login(s), " +
    snapshot.studio.campaigns.length + " campanha(s) e " + snapshot.studio.payments.length + " recebimento(s).";
  $("#preview").hidden = false;
  form.reset(); status("");
});
$("#apply").onclick = run(async () => {
  if (!session || !pending) return;
  await writeVault(session, pending.entries, pending);
  lock(); status("Backup restaurado. Use o PIN deste dispositivo.");
});
$("#discard").onclick = () => { pending = null; $("#preview").hidden = true; };
$("#lock").onclick = lock;
$("#add").onclick = () => openEditor();
$("#cancel").onclick = resetEditor;
$("#credential").elements.service.onchange = fields;
$("#reveal").onclick = () => {
  const input = $("#credential").elements.password;
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("#reveal").textContent = show ? "Ocultar senha" : "Mostrar senha";
};
for (const event of ["keydown","pointerdown","input"]) document.addEventListener(event, activity);
window.addEventListener("pagehide", lock);
window.addEventListener("pageshow", e => { if (e.persisted) lock(); });
window.addEventListener("storage", e => { if (e.key === vaultKey || e.key === null) lock(); });
lock();

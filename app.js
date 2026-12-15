import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot,
  serverTimestamp, Timestamp, collection, query, where, limit, getDocs,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ------------------------------------------------------------------ */
/*  Setup                                                              */
/* ------------------------------------------------------------------ */
const $ = (s) => document.querySelector(s);
const DAY_MS = 24 * 60 * 60 * 1000;
const COLLECTION = "spaces";
const clientId = crypto.randomUUID();

const el = {
  lobby: $("#lobby"), workspace: $("#workspace"),
  createBtn: $("#createBtn"), joinForm: $("#joinForm"), keyInput: $("#keyInput"), lobbyMsg: $("#lobbyMsg"),
  keyDisplay: $("#keyDisplay"), copyKey: $("#copyKey"), copyLink: $("#copyLink"),
  expiry: $("#expiry"), status: $("#status"), deleteBtn: $("#deleteBtn"), leaveBtn: $("#leaveBtn"),
  editor: $("#editor"), toolbar: $("#toolbar"),
  paneNotes: $("#pane-notes"), paneCode: $("#pane-code"),
  lang: $("#langSelect"), code: $("#code"), hl: $("#hl"), gutter: $("#gutter"), codeMeta: $("#codeMeta"),
  beautify: $("#beautifyBtn"), tabBtn: $("#tabBtn"), copyCode: $("#copyCode"), clearCode: $("#clearCode"),
  toast: $("#toast"),
  modal: $("#modal"), modalTitle: $("#modalTitle"), modalText: $("#modalText"),
  modalOk: $("#modalOk"), modalCancel: $("#modalCancel"),
  sizeBtn: $("#sizeBtn"), sizeMenu: $("#sizeMenu"), fsBtn: $("#fsBtn"), fsExit: $("#fsExit"),
};

let db = null;
try {
  if (firebaseConfig.apiKey.startsWith("YOUR_")) throw new Error("not-configured");
  db = getFirestore(initializeApp(firebaseConfig));
} catch (e) {
  showLobbyMsg("Firebase isn't configured yet. Fill in firebase-config.js (see README).");
}

let ref = null, key = null, unsub = null, tickTimer = null;
let lastNotes = "", lastCode = "", lastLang = "javascript";
let notesTimer = null, codeTimer = null, expiresAtMs = 0, leaving = false;

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */
function showLobbyMsg(msg) { el.lobbyMsg.textContent = msg; el.lobbyMsg.hidden = !msg; }

let toastTimer;
function toast(msg, isError = false) {
  el.toast.textContent = msg;
  el.toast.className = "toast" + (isError ? " error" : "");
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.toast.hidden = true), 2600);
}

/* Themed replacement for window.confirm(); resolves true/false */
function confirmDialog({ title, text, okLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    el.modalTitle.textContent = title;
    el.modalText.textContent = text;
    el.modalOk.textContent = okLabel;
    el.modalOk.className = "btn " + (danger ? "danger-fill" : "primary");
    el.modal.hidden = false;
    el.modalCancel.focus();                       // safe default

    const done = (val) => {
      el.modal.hidden = true;
      el.modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey, true);
      el.modalOk.onclick = el.modalCancel.onclick = null;
      if (prev instanceof HTMLButtonElement) prev.focus();
      resolve(val);
    };
    const onBackdrop = (e) => { if (e.target === el.modal) done(false); };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); done(false); }
      else if (e.key === "Tab") {                 // keep focus inside the dialog
        const [first, last] = [el.modalCancel, el.modalOk];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (![first, last].includes(document.activeElement)) { e.preventDefault(); first.focus(); }
      }
    };
    el.modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey, true);
    el.modalOk.onclick = () => done(true);
    el.modalCancel.onclick = () => done(false);
  });
}

function setStatus(state) {
  const labels = { live: "Live", saving: "Saving…", offline: "Offline", error: "Sync error" };
  el.status.dataset.state = state;
  el.status.querySelector("span").textContent = labels[state];
}

function generateKey() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alike chars
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}
const normalizeKey = (s) => s.trim().toUpperCase().replace(/\s+/g, "");
const validKey = (k) => /^[A-Z0-9-]{8,64}$/.test(k);

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch { toast("Couldn't copy — select and copy manually", true); }
}

/* ------------------------------------------------------------------ */
/*  Sanitizer (remote HTML is untrusted)                               */
/* ------------------------------------------------------------------ */
const ALLOWED = new Set(["B","STRONG","I","EM","U","S","STRIKE","BR","DIV","P","UL","OL","LI","H1","H2","H3","BLOCKQUOTE","HR"]);
const DROP = new Set(["SCRIPT","STYLE","IFRAME","OBJECT","EMBED","LINK","META","SVG","MATH","TEMPLATE"]);

function sanitize(html) {
  const tpl = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
  const clean = (node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) continue;                    // text
      if (child.nodeType !== 1) { child.remove(); continue; } // comments etc.
      if (DROP.has(child.tagName)) { child.remove(); continue; }
      clean(child);
      if (ALLOWED.has(child.tagName)) {
        for (const a of Array.from(child.attributes)) child.removeAttribute(a.name);
      } else {
        child.replaceWith(...child.childNodes);              // unwrap unknown tags
      }
    }
  };
  clean(tpl);
  return tpl.innerHTML;
}

/* caret preservation when applying remote updates */
function getCaretOffset(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(sel.anchorNode, sel.anchorOffset);
  return pre.toString().length;
}
function setCaretOffset(root, offset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = offset, node;
  while ((node = walker.nextNode())) {
    if (remaining <= node.length) {
      const r = document.createRange();
      r.setStart(node, remaining); r.collapse(true);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      return;
    }
    remaining -= node.length;
  }
  const r = document.createRange(); r.selectNodeContents(root); r.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
}

/* ------------------------------------------------------------------ */
/*  Expired-space cleanup (replaces Firestore TTL; no billing needed)  */
/* ------------------------------------------------------------------ */
// Rules only allow listing spaces that are already expired, so this can't
// reveal active keys. Runs whenever the app opens or a space is left.
async function cleanupExpired() {
  if (!db) return;
  try {
    // bound is 5 min in the past to stay safely below server time despite clock skew
    const bound = Timestamp.fromMillis(Date.now() - 5 * 60 * 1000);
    const q = query(collection(db, COLLECTION), where("expiresAt", "<=", bound), limit(25));
    const snap = await getDocs(q);
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  } catch (e) {
    console.warn("Expired-space cleanup skipped:", e.code || e);
  }
}

/* ------------------------------------------------------------------ */
/*  Create / join / leave                                              */
/* ------------------------------------------------------------------ */
async function createSpace() {
  if (!db) return showLobbyMsg("Firebase isn't configured yet. Fill in firebase-config.js.");
  showLobbyMsg("");
  el.createBtn.disabled = true;
  try {
    const newKey = generateKey();
    await setDoc(doc(db, COLLECTION, newKey), {
      notes: "", code: "", codeLang: "javascript",
      notesBy: clientId, codeBy: clientId,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + DAY_MS),
    });
    await openSpace(newKey);
  } catch (e) {
    console.error(e);
    showLobbyMsg("Couldn't create the space. Check your Firebase config and Firestore rules.");
  } finally { el.createBtn.disabled = false; }
}

async function joinSpace(rawKey) {
  if (!db) return showLobbyMsg("Firebase isn't configured yet. Fill in firebase-config.js.");
  const k = normalizeKey(rawKey);
  if (!validKey(k)) return showLobbyMsg("That doesn't look like a valid access key.");
  showLobbyMsg("");
  try {
    const snap = await getDoc(doc(db, COLLECTION, k));
    if (!snap.exists() || snap.data().expiresAt.toMillis() <= Date.now()) throw { code: "not-found" };
    await openSpace(k);
  } catch (e) {
    if (e.code === "permission-denied" || e.code === "not-found") {
      // expired spaces are unreadable per rules; clean up if still present
      deleteDoc(doc(db, COLLECTION, k)).catch(() => {});
      showLobbyMsg("No active space found for that key. It may have expired (24h without edits).");
    } else {
      console.error(e);
      showLobbyMsg("Couldn't reach the server. Check your connection and try again.");
    }
  }
}

async function openSpace(k) {
  key = k; leaving = false;
  ref = doc(db, COLLECTION, k);
  lastNotes = lastCode = ""; lastLang = "javascript";
  el.editor.innerHTML = ""; el.code.value = ""; updateGutter();
  el.keyDisplay.textContent = k;
  el.lobby.hidden = true; el.workspace.hidden = false;
  history.replaceState(null, "", "#" + k);
  setStatus(navigator.onLine ? "live" : "offline");

  unsub = onSnapshot(ref, onSnapshotData, (err) => {
    console.error(err);
    if (err.code === "permission-denied") leaveSpace("This space has expired or was deleted.");
    else setStatus("error");
  });
  clearInterval(tickTimer);
  tickTimer = setInterval(tick, 15000);
}

function leaveSpace(message) {
  if (leaving) return; leaving = true;
  setFullscreen(false);
  unsub && unsub(); unsub = null;
  clearInterval(tickTimer);
  clearTimeout(notesTimer); clearTimeout(codeTimer); notesTimer = codeTimer = null;
  ref = null; key = null;
  history.replaceState(null, "", location.pathname + location.search);
  el.workspace.hidden = true; el.lobby.hidden = false;
  el.keyInput.value = "";
  showLobbyMsg(message || "");
  cleanupExpired();
}

async function deleteSpace() {
  if (!ref) return;
  const ok = await confirmDialog({
    title: "Delete this space?",
    text: "This permanently deletes the text and code for everyone who has the key. This can't be undone.",
    okLabel: "Delete space", danger: true,
  });
  if (!ok) return;
  try { await deleteDoc(ref); leaveSpace("Space deleted."); }
  catch { toast("Couldn't delete the space", true); }
}

/* ------------------------------------------------------------------ */
/*  Realtime sync                                                      */
/* ------------------------------------------------------------------ */
function onSnapshotData(snap) {
  if (!snap.exists()) {
    if (!snap.metadata.fromCache) leaveSpace("This space was deleted or has expired.");
    return;
  }
  if (snap.metadata.hasPendingWrites) return;          // our own optimistic echo
  const d = snap.data();
  expiresAtMs = d.expiresAt.toMillis();
  setStatus(navigator.onLine ? "live" : "offline");
  updateExpiryLabel();

  // Notes
  if (typeof d.notes === "string" && d.notes !== lastNotes) {
    lastNotes = d.notes;
    if (!notesTimer) {                                  // don't clobber text being typed
      const caret = document.activeElement === el.editor ? getCaretOffset(el.editor) : null;
      el.editor.innerHTML = sanitize(d.notes);
      if (caret !== null) setCaretOffset(el.editor, caret);
    }
  }
  // Code
  if (typeof d.code === "string" && d.code !== lastCode) {
    lastCode = d.code;
    if (!codeTimer) {
      const { selectionStart: s, selectionEnd: e } = el.code;
      el.code.value = d.code;
      if (document.activeElement === el.code) el.code.setSelectionRange(Math.min(s, d.code.length), Math.min(e, d.code.length));
      updateGutter();
    }
  }
  if (d.codeLang && d.codeLang !== lastLang) {
    lastLang = d.codeLang;
    el.lang.value = d.codeLang;
    renderHighlight();
  }
}

async function write(fields) {
  if (!ref) return;
  expiresAtMs = Date.now() + DAY_MS; // any text change resets the 24h timer
  try {
    await updateDoc(ref, {
      ...fields,
      updatedAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(expiresAtMs),
    });
    if (!notesTimer && !codeTimer) setStatus(navigator.onLine ? "live" : "offline");
    updateExpiryLabel();
  } catch (e) {
    console.error(e);
    if (e.code === "permission-denied" || e.code === "not-found") leaveSpace("This space has expired or was deleted.");
    else setStatus("error");
  }
}

function scheduleNotesSave() {
  setStatus("saving");
  clearTimeout(notesTimer);
  notesTimer = setTimeout(async () => {
    notesTimer = null;
    const html = sanitize(el.editor.innerHTML);
    if (html === lastNotes) return setStatus("live");
    lastNotes = html;
    await write({ notes: html, notesBy: clientId });
  }, 450);
}

function scheduleCodeSave(extra = {}) {
  setStatus("saving");
  clearTimeout(codeTimer);
  codeTimer = setTimeout(async () => {
    codeTimer = null;
    const text = el.code.value;
    if (text === lastCode && !extra.codeLang) return setStatus("live");
    lastCode = text;
    await write({ code: text, codeBy: clientId, ...extra });
  }, 450);
}

/* ------------------------------------------------------------------ */
/*  Expiry                                                             */
/* ------------------------------------------------------------------ */
function updateExpiryLabel() {
  const left = expiresAtMs - Date.now();
  if (left <= 0) { el.expiry.textContent = "Expired"; return; }
  const h = Math.floor(left / 3600000), m = Math.floor((left % 3600000) / 60000);
  el.expiry.textContent = `Auto-deletes in ${h}h ${m}m if idle`;
  el.expiry.classList.toggle("soon", left < 3600000);
}
async function tick() {
  updateExpiryLabel();
  if (ref && expiresAtMs && Date.now() >= expiresAtMs) {
    try { await deleteDoc(ref); } catch {}
    leaveSpace("This space expired after 24 hours without changes and was deleted.");
  }
}

/* ------------------------------------------------------------------ */
/*  Rich-text editor                                                   */
/* ------------------------------------------------------------------ */
// keep the text selection/keyboard when tapping toolbar buttons (mouse + touch)
["mousedown", "pointerdown"].forEach((t) => el.toolbar.addEventListener(t, (e) => e.preventDefault()));
el.toolbar.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-cmd]");
  if (!b) return;
  el.editor.focus();
  document.execCommand(b.dataset.cmd, false, b.dataset.val || null);
  scheduleNotesSave();
  refreshToolbarState();
});
el.editor.addEventListener("input", scheduleNotesSave);
el.editor.addEventListener("paste", (e) => {   // paste as plain text → no foreign styles
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData("text/plain");
  document.execCommand("insertText", false, text);
});
el.editor.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); document.execCommand("insertLineBreak"); }
});

function refreshToolbarState() {
  el.toolbar.querySelectorAll("button[data-cmd]").forEach((b) => {
    const c = b.dataset.cmd;
    if (["bold", "italic", "underline", "strikeThrough", "insertUnorderedList", "insertOrderedList"].includes(c)) {
      let on = false; try { on = document.queryCommandState(c); } catch {}
      b.classList.toggle("on", on);
    }
  });
}
document.addEventListener("selectionchange", () => {
  if (document.activeElement === el.editor) refreshToolbarState();
});

/* ------------------------------------------------------------------ */
/*  Code snippet box                                                   */
/* ------------------------------------------------------------------ */
const HLJS_LANG = {
  cpp: "cpp", java: "java", python: "python", javascript: "javascript", typescript: "typescript",
  json: "json", html: "xml", css: "css", scss: "scss", markdown: "markdown", yaml: "yaml",
};
const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function renderHighlight() {
  const code = el.code.value, lang = HLJS_LANG[el.lang.value];
  let html;
  if (window.hljs && lang && code.length < 150000) {
    try { html = window.hljs.highlight(code, { language: lang, ignoreIllegals: true }).value; }
    catch { html = escapeHtml(code); }
  } else {
    html = escapeHtml(code);                 // plain / too large / highlighter not loaded
  }
  el.hl.innerHTML = html + "\n";             // trailing newline keeps heights identical
  el.hl.scrollTop = el.code.scrollTop;
  el.hl.scrollLeft = el.code.scrollLeft;
}

function updateGutter() {
  const lines = el.code.value.split("\n").length;
  el.gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
  el.codeMeta.textContent = `${lines} line${lines === 1 ? "" : "s"} · ${el.code.value.length} chars`;
  renderHighlight();
}
el.code.addEventListener("input", () => { updateGutter(); scheduleCodeSave(); });
el.code.addEventListener("scroll", () => {
  el.gutter.scrollTop = el.code.scrollTop;
  el.hl.scrollTop = el.code.scrollTop;
  el.hl.scrollLeft = el.code.scrollLeft;
});
el.code.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {                       // indent instead of leaving the box
    e.preventDefault();
    el.code.setRangeText("  ", el.code.selectionStart, el.code.selectionEnd, "end");
    el.code.dispatchEvent(new Event("input"));
  }
});
// phone keyboards have no Tab key, so offer a button
el.tabBtn.addEventListener("click", () => {
  el.code.focus();
  el.code.setRangeText("  ", el.code.selectionStart, el.code.selectionEnd, "end");
  el.code.dispatchEvent(new Event("input"));
});

el.lang.addEventListener("change", () => {
  lastLang = el.lang.value;
  renderHighlight();
  scheduleCodeSave({ codeLang: el.lang.value });
});

const PRETTIER = {
  javascript: { parser: "babel", plugins: ["babel", "estree"] },
  typescript: { parser: "typescript", plugins: ["typescript", "estree"] },
  json: { parser: "json", plugins: ["babel", "estree"] },
  html: { parser: "html", plugins: ["html", "postcss", "babel", "estree"] },
  css: { parser: "css", plugins: ["postcss"] },
  scss: { parser: "scss", plugins: ["postcss"] },
  markdown: { parser: "markdown", plugins: ["markdown"] },
  yaml: { parser: "yaml", plugins: ["yaml"] },
};

/* --- C++ / Java (clang-format) and Python (Ruff), WebAssembly, loaded on first use --- */
const WASM_LANGS = new Set(["cpp", "java", "python"]);
const wasmLoaders = {};

async function loadClang() {
  const m = await import("https://cdn.jsdelivr.net/npm/@wasm-fmt/clang-format@23.1.7/clang-format-web.js");
  await m.default();
  const style = JSON.stringify({ BasedOnStyle: "Google", IndentWidth: 4, ColumnLimit: 100 });
  return (src, lang) => m.format(src, lang === "java" ? "Main.java" : "main.cpp", style);
}
async function loadRuff() {
  const m = await import("https://esm.sh/@wasm-fmt/ruff_fmt@0.17.7/web");
  await m.default("https://cdn.jsdelivr.net/npm/@wasm-fmt/ruff_fmt@0.17.7/ruff_fmt_bg.wasm");
  return (src) => m.format(src, "main.py", { indent_style: "space", indent_width: 4, line_width: 88 });
}
async function loadFormatter(lang) {
  const kind = lang === "python" ? "ruff" : "clang";
  wasmLoaders[kind] ??= (kind === "ruff" ? loadRuff() : loadClang()).catch((e) => { delete wasmLoaders[kind]; throw e; });
  const fn = await wasmLoaders[kind];
  return (src) => fn(src, lang);
}

/* Fallback if the WebAssembly formatter can't load (offline / blocked CDN) */
function braceIndent(src) {
  let depth = 0, inBlock = false;
  return src.split("\n").map((raw) => {
    const line = raw.trim();
    if (!line) return "";
    const startedInBlock = inBlock;
    let open = 0, close = 0, lead = 0, seenOther = false, str = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i], n = line[i + 1];
      if (inBlock) { if (c === "*" && n === "/") { inBlock = false; i++; } continue; }
      if (str) { if (c === "\\") i++; else if (c === str) str = null; continue; }
      if (c === "/" && n === "/") break;
      if (c === "/" && n === "*") { inBlock = true; i++; seenOther = true; continue; }
      if (c === '"' || c === "'") { str = c; seenOther = true; continue; }
      if (c === "{") { open++; seenOther = true; }
      else if (c === "}") { close++; if (!seenOther) lead++; }
      else if (!" \t);,".includes(c)) seenOther = true;
    }
    let level = Math.max(0, depth - lead);
    if (/^(public|private|protected)\s*:/.test(line)) level = Math.max(0, level - 1);
    depth = Math.max(0, depth + open - close);
    const pad = "    ".repeat(level) + (startedInBlock && line.startsWith("*") ? " " : "");
    return pad + line;
  }).join("\n");
}
function basicFormat(lang, src) {
  let s = src.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  if (lang === "cpp" || lang === "java") s = braceIndent(s);
  else s = s.replace(/\t/g, lang === "python" ? "    " : "  ");
  return s.trim() + "\n";
}

async function beautifyCode() {
  const src = el.code.value;
  if (!src.trim()) return toast("Nothing to format yet");
  const lang = el.lang.value;
  const cfg = PRETTIER[lang];
  let out, basicOnly = false;
  if (WASM_LANGS.has(lang)) {
    let fmt;
    try {
      toast("Loading formatter…");
      fmt = await loadFormatter(lang);
    } catch (e) {
      console.warn("WASM formatter unavailable, using basic mode", e);
      fmt = null; basicOnly = true;
    }
    try { out = fmt ? fmt(src) : basicFormat(lang, src); }
    catch (e) {
      console.error(e);
      const first = String(e?.message || e).split("\n")[0].slice(0, 90);
      return toast(`Can't format: ${first || "syntax error"}`, true);
    }
  } else if (!cfg) {
    out = basicFormat(lang, src);
  } else {
    if (!window.prettier || !window.prettierPlugins) return toast("Formatter is still loading — try again", true);
    try {
      out = await window.prettier.format(src, {
        parser: cfg.parser,
        plugins: cfg.plugins.map((p) => window.prettierPlugins[p]),
        tabWidth: 2, printWidth: 80, singleQuote: false,
      });
    } catch (e) {
      console.error(e);
      const line = e.loc?.start?.line;
      return toast(`Can't format: ${line ? `syntax error on line ${line}` : "invalid " + el.lang.value + " code"}`, true);
    }
  }
  el.code.value = out;
  updateGutter();
  scheduleCodeSave();
  toast(basicOnly ? "Formatted (basic mode — full formatter couldn't load)" : "Formatted ✓");
}
el.beautify.addEventListener("click", beautifyCode);
el.copyCode.addEventListener("click", () => copyText(el.code.value, "Code copied"));
el.clearCode.addEventListener("click", async () => {
  if (!el.code.value) return;
  const ok = await confirmDialog({
    title: "Clear the code box?",
    text: "This removes the code for everyone in this space.",
    okLabel: "Clear", danger: true,
  });
  if (!ok) return;
  el.code.value = ""; updateGutter(); scheduleCodeSave();
});

/* ------------------------------------------------------------------ */
/*  Text size + full-screen (view-only) mode                           */
/* ------------------------------------------------------------------ */
const SIZES = { xs: 0.75, s: 0.875, m: 1, l: 1.25, xl: 1.5 };   // very small … very large

function applySize(key, persist) {
  if (!SIZES[key]) key = "m";
  document.documentElement.style.setProperty("--scale", SIZES[key]);
  el.sizeMenu.querySelectorAll("[data-size]").forEach((b) => {
    const on = b.dataset.size === key;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
  });
  if (persist) { try { localStorage.setItem("livepad.size", key); } catch {} }
}
function setSizeMenu(open) {
  el.sizeMenu.hidden = !open;
  el.sizeBtn.setAttribute("aria-expanded", String(open));
}
{ let saved = null; try { saved = localStorage.getItem("livepad.size"); } catch {} applySize(saved, false); }

el.sizeBtn.addEventListener("click", () => setSizeMenu(el.sizeMenu.hidden));
el.sizeMenu.addEventListener("click", (e) => {
  const b = e.target.closest("[data-size]");
  if (!b) return;
  applySize(b.dataset.size, true);
  setSizeMenu(false);
});
document.addEventListener("pointerdown", (e) => {
  if (!el.sizeMenu.hidden && !e.target.closest(".size-wrap")) setSizeMenu(false);
});

// Full screen = everything hidden except the content; nothing can be edited or switched.
// Live sync keeps running because the Firestore listener is untouched.
let fullscreen = false;
function setFullscreen(on) {
  if (on === fullscreen) return;
  if (on && !ref) return;
  fullscreen = on;
  el.workspace.classList.toggle("fs", on);
  el.editor.contentEditable = on ? "false" : "true";
  el.code.readOnly = on;
  if (on) {
    setSizeMenu(false);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();   // drops the keyboard
  }
  // also hide the browser's own bars where the browser allows it (not on iPhone Safari)
  try {
    if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    } else if (!on && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  } catch {}
}
el.fsBtn.addEventListener("click", () => setFullscreen(true));
el.fsExit.addEventListener("click", () => setFullscreen(false));
// leaving native full screen with the system gesture / Esc / back also leaves our mode
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && fullscreen) setFullscreen(false); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!el.sizeMenu.hidden) setSizeMenu(false);
  else if (fullscreen) setFullscreen(false);
});

/* ------------------------------------------------------------------ */
/*  Tabs, lobby wiring, connectivity                                   */
/* ------------------------------------------------------------------ */
document.querySelectorAll(".tab").forEach((t) =>
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    el.paneNotes.hidden = t.dataset.tab !== "notes";
    el.paneCode.hidden = t.dataset.tab !== "code";
    (t.dataset.tab === "notes" ? el.editor : el.code).focus();
  })
);

el.createBtn.addEventListener("click", createSpace);
el.joinForm.addEventListener("submit", (e) => { e.preventDefault(); joinSpace(el.keyInput.value); });
el.copyKey.addEventListener("click", () => key && copyText(key, "Key copied"));
el.copyLink.addEventListener("click", () => key && copyText(`${location.origin}${location.pathname}#${key}`, "Share link copied"));
el.leaveBtn.addEventListener("click", async () => {
  const ok = await confirmDialog({
    title: "Leave this space?",
    text: "Everything stays saved. You can rejoin any time with the access key, until the space expires.",
    okLabel: "Leave",
  });
  if (ok) leaveSpace("");
});
el.deleteBtn.addEventListener("click", deleteSpace);

// Keep the workspace exactly as tall as the visible area, so the on-screen keyboard
// never hides the editor (iOS Safari doesn't shrink the layout viewport).
if (window.visualViewport) {
  const fit = () => {
    document.documentElement.style.setProperty("--vvh", window.visualViewport.height + "px");
    window.scrollTo(0, 0);
  };
  window.visualViewport.addEventListener("resize", fit);
  fit();
}

window.addEventListener("online", () => ref && setStatus("live"));
window.addEventListener("offline", () => ref && setStatus("offline"));

window.addEventListener("hashchange", () => {
  const k = normalizeKey(location.hash.slice(1));
  if (k && k !== key && validKey(k)) joinSpace(k);
});
cleanupExpired();
const initial = normalizeKey(location.hash.slice(1));
if (initial && validKey(initial) && db) joinSpace(initial);
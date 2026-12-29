import * as pdfjsLib from "./vendor/pdf.min.mjs";
import { PDFDocument, rgb } from "./vendor/pdf-lib.esm.js";
import { ContinuousReader } from "./reader.js";

const pdfAssets = new URL("./vendor/", import.meta.url);
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", pdfAssets).href;

const $ = (id) => document.getElementById(id);
const clamp = (value, minimum, maximum) =>
  Math.min(maximum, Math.max(minimum, value));
const deepCopy = (value) => JSON.parse(JSON.stringify(value));
const makeId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `item-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.15;
const STUDIO_RELEASE_TAG_URL = "https://github.com/swaponmahmud/cloudcore-pdf-studio/releases/tag/v";
const RELEASE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

const DEFAULT_PROFILE = Object.freeze({
  name: "CloudCoreSoft",
  website: "https://cloudcoresoft.com/",
  logo: "",
  signature: "",
});

const TOOL_IDS = {
  select: "toolSelect",
  region: "toolRegion",
  text: "toolText",
  image: "toolImage",
  whiteout: "toolWhiteout",
  highlight: "toolHighlight",
  draw: "toolDraw",
  signature: "toolSignature",
  company: "toolCompany",
  website: "toolWebsite",
};

const state = {
  originalBytes: null,
  fileName: "document.pdf",
  pdf: null,
  pageNumber: 1,
  zoom: 1.15,
  rotation: 0,
  mode: "reader",
  pageSizes: {},
  overlays: {},
  selectedId: null,
  activeTool: "select",
  region: null,
  regionMoveUrl: null,
  textRuns: [],
  history: [],
  future: [],
  renderToken: 0,
  activeRenderTask: null,
  thumbnailToken: 0,
  textCache: new Map(),
  searchQuery: "",
  dirty: false,
  busy: false,
  hasDigitalSignature: false,
  profile: loadProfile(),
  signatureData: loadLocal("cloudcore-pdf-signature", ""),
};

let signatureDrawing = false;
let signatureDirty = false;
let signatureLastPoint = null;
let pendingProfileLogo = "";
let pendingProfileSignature = "";
let printJob = null;
let pdfPrinterReady = false;
let pdfPrinterRequest = null;
let cancelRegionGesture = null;
let reader;
let searchRevision = 0;
const regionImages = new Map();

function loadLocal(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function saveLocal(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Unable to store ${key}`, error);
  }
}

function loadProfile() {
  try {
    const raw = localStorage.getItem("cloudcore-pdf-profile");
    return raw ? { ...DEFAULT_PROFILE, ...JSON.parse(raw) } : { ...DEFAULT_PROFILE };
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}

function setStatus(message, tone = "") {
  const status = $("statusText");
  if (!status) return;
  status.textContent = message;
  status.dataset.tone = tone;
  status.title = message;
}

function setBusy(busy, message = "") {
  state.busy = busy;
  document.body.classList.toggle("is-busy", busy);
  document.body.setAttribute("aria-busy", String(busy));
  if (message) setStatus(message, busy ? "working" : "");
  updateFileButtons();
  updateUndoRedoButtons();
  syncRegionPanel();
}

function isEditing() {
  return state.mode === "edit";
}

function updateFileButtons() {
  const unavailable = !state.pdf || state.busy || Boolean(printJob);
  $("openBtn").disabled = state.busy || Boolean(printJob);
  $("saveBtn").disabled = unavailable || !isEditing();
  $("printBtn").disabled = unavailable;
  $("editModeButton").disabled = unavailable;
}

function setMode(mode) {
  state.mode = mode;
  document.body.dataset.mode = mode;
  $("editModeButton").setAttribute("aria-pressed", String(isEditing()));
  $("editModeLabel").textContent = isEditing() ? "Reader Mode" : "Edit Mode";
  state.selectedId = null;
  activateTool("select", false);
  updateFileButtons();
  updateUndoRedoButtons();
}

async function toggleMode() {
  if (!state.pdf || state.busy || printJob) return;
  const mode = isEditing() ? "reader" : "edit";
  const pageNumber = state.pageNumber;
  if (mode === "edit") state.rotation = 0;
  setMode(mode);
  showEmptyState(false);
  if (mode === "edit") {
    reader.hide();
    $("workspace").scrollTo(0, 0);
    await renderCurrentPage();
  } else {
    state.renderToken += 1;
    void cancelActivePageRender();
    reader.show(pageNumber, state.zoom, state.rotation, state.searchQuery);
  }
  if (state.mode === mode) setStatus(mode === "reader" ? "Reader Mode" : "Edit Mode. Choose a tool to edit the PDF.");
}

async function runBusy(message, task) {
  if (state.busy) return null;
  setBusy(true, message);
  try {
    return await task();
  } catch (error) {
    console.error(error);
    setStatus(humanizeError(error), "error");
    return null;
  } finally {
    setBusy(false);
  }
}

function humanizeError(error) {
  const text = String(error?.message ?? error ?? "Unknown error");
  if (/password/i.test(text)) return "The PDF could not be opened with that password.";
  if (/encrypted/i.test(text)) return "Could not export this encrypted PDF.";
  if (/invalid pdf|format/i.test(text)) return "This PDF is invalid or damaged.";
  return `Could not complete the action. ${text}`;
}

const pageCountLabel = (count) => `${count.toLocaleString("en-US")} ${count === 1 ? "page" : "pages"}`;

function pageObjects(pageNumber = state.pageNumber) {
  const key = String(pageNumber);
  state.overlays[key] ??= [];
  return state.overlays[key];
}

function findObject(id = state.selectedId) {
  if (!id) return null;
  for (const objects of Object.values(state.overlays)) {
    const found = objects.find((item) => item.id === id);
    if (found) return found;
  }
  return null;
}

function snapshot() {
  return JSON.stringify(state.overlays);
}

function resetHistory() {
  state.history = [snapshot()];
  state.future = [];
  updateUndoRedoButtons();
}

function pushHistory() {
  const next = snapshot();
  if (state.history.at(-1) === next) return;
  state.history.push(next);
  if (state.history.length > 24) state.history.shift();
  state.future = [];
  for (const [id, url] of regionImages) {
    if (state.history.some((entry) => entry.includes(`"regionImageId":"${id}"`))) continue;
    URL.revokeObjectURL(url);
    regionImages.delete(id);
  }
  state.dirty = true;
  updateUndoRedoButtons();
}

function restoreSnapshot(serialized) {
  clearRegion();
  state.overlays = JSON.parse(serialized);
  state.selectedId = null;
  renderOverlays();
  syncProperties();
}

function undo() {
  if (!isEditing() || state.history.length < 2 || state.busy) return;
  state.future.push(state.history.pop());
  restoreSnapshot(state.history.at(-1));
  state.dirty = true;
  updateUndoRedoButtons();
  setStatus("Last change undone.");
}

function redo() {
  if (!isEditing() || !state.future.length || state.busy) return;
  const next = state.future.pop();
  state.history.push(next);
  restoreSnapshot(next);
  state.dirty = true;
  updateUndoRedoButtons();
  setStatus("Last change reapplied.");
}

function updateUndoRedoButtons() {
  const unavailable = !isEditing() || state.busy;
  $("undoBtn").disabled = unavailable || state.history.length < 2;
  $("redoBtn").disabled = unavailable || !state.future.length;
}

function showEmptyState(show) {
  const empty = $("emptyState");
  const viewport = $("pageViewport");
  if (empty) empty.hidden = !show;
  if (viewport) viewport.hidden = show || !isEditing();
  document.body.classList.toggle("has-document", !show);
}

async function confirmAction(title, message, acceptText = "Continue") {
  const modal = $("confirmModal");
  if (!modal || !$("confirmAccept") || !$("confirmCancel")) {
    return globalThis.confirm(message);
  }

  $("confirmTitle").textContent = title;
  $("confirmMessage").textContent = message;
  $("confirmAccept").textContent = acceptText;
  openModal(modal);

  return new Promise((resolve) => {
    const accept = () => finish(true);
    const cancel = () => finish(false);
    const cancelDialog = (event) => {
      event.preventDefault();
      finish(false);
    };
    const finish = (answer) => {
      $("confirmAccept").removeEventListener("click", accept);
      $("confirmCancel").removeEventListener("click", cancel);
      modal.removeEventListener("cancel", cancelDialog);
      closeModal(modal);
      resolve(answer);
    };
    $("confirmAccept").addEventListener("click", accept);
    $("confirmCancel").addEventListener("click", cancel);
    modal.addEventListener("cancel", cancelDialog);
  });
}

function openModal(modal) {
  if (!modal) return;
  modal.hidden = false;
  modal.classList.add("is-open");
  if (typeof modal.showModal === "function" && !modal.open) modal.showModal();
}

function closeModal(modal) {
  if (!modal) return;
  modal.classList.remove("is-open");
  if (typeof modal.close === "function" && modal.open) modal.close();
  modal.hidden = true;
}

async function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("File read failed"));
    reader.readAsDataURL(file);
  });
}

async function loadPdfFile(file) {
  if (!file || state.busy || printJob) return;
  if (!(await confirmPdfReplacement())) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await loadPdfBytes(bytes, file.name || "document.pdf");
}

function confirmPdfReplacement() {
  return !state.dirty || confirmAction(
    "Unsaved changes",
    "Opening another PDF will discard your unsaved changes.",
    "Open new PDF",
  );
}

async function loadPdfBytes(bytes, name) {
  await runBusy("Opening PDF…", async () => {
    state.renderToken += 1;
    state.thumbnailToken += 1;
    // PDF.js can fetch these files from its worker, whose base URL differs from the page's.
    const loadingTask = pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: new URL("cmaps/", pdfAssets).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("standard_fonts/", pdfAssets).href,
      wasmUrl: new URL("wasm/", pdfAssets).href,
    });
    loadingTask.onPassword = (updatePassword, reason) => {
      const password = globalThis.prompt(
        reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD
          ? "Incorrect password. Try again."
          : "Enter the password for this PDF.",
      );
      if (password === null) loadingTask.destroy();
      else updatePassword(password);
    };

    const pdf = await loadingTask.promise;
    const previousPdf = state.pdf;
    reader.hide();
    await cancelActivePageRender();
    state.originalBytes = bytes.slice();
    state.fileName = name;
    state.pdf = pdf;
    state.pageNumber = 1;
    state.zoom = 1.15;
    state.rotation = 0;
    state.pageSizes = {};
    state.overlays = {};
    state.selectedId = null;
    state.textCache.clear();
    state.textRuns = [];
    for (const url of regionImages.values()) URL.revokeObjectURL(url);
    regionImages.clear();
    state.searchQuery = "";
    state.hasDigitalSignature = detectDigitalSignature(bytes);
    state.dirty = false;
    setMode("reader");
    resetHistory();
    showEmptyState(false);
    if ($("searchInput")) $("searchInput").value = "";
    await reader.open(pdf, state.zoom);
    reader.show(1, state.zoom, state.rotation, state.searchQuery);
    updateNavigation();
    if (previousPdf) void previousPdf.loadingTask.destroy().catch(console.warn);
    void renderThumbnails();
    setStatus(
      `Opened ${name} · ${pageCountLabel(pdf.numPages)}${
        state.hasDigitalSignature ? " · May contain a digital signature" : ""
      }`,
      state.hasDigitalSignature ? "warning" : "success",
    );
  });
}

function detectDigitalSignature(bytes) {
  try {
    const decoder = new TextDecoder("latin1");
    const chunkSize = 4 * 1024 * 1024;
    const overlap = 96;
    for (let offset = 0; offset < bytes.length; offset += chunkSize - overlap) {
      const sample = decoder.decode(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
      if (/\/ByteRange\s*\[|\/Type\s*\/Sig\b/.test(sample)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function renderCurrentPage(zoomAnchor = null) {
  if (!state.pdf || !isEditing()) return;
  const token = ++state.renderToken;
  await cancelActivePageRender();
  if (token !== state.renderToken) return;
  const page = await state.pdf.getPage(state.pageNumber);
  if (token !== state.renderToken) return;

  const baseViewport = page.getViewport({ scale: 1, rotation: 0 });
  const rotation = state.rotation;
  const viewport = page.getViewport({ scale: state.zoom, rotation });
  state.pageSizes[String(state.pageNumber)] = {
    width: baseViewport.width,
    height: baseViewport.height,
  };

  const canvas = $("pdfCanvas");
  const overlayLayer = $("overlayLayer");
  const textHitLayer = $("textHitLayer");
  if (!canvas || !overlayLayer || !textHitLayer) return;

  const pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 2);
  canvas.width = Math.ceil(viewport.width * pixelRatio);
  canvas.height = Math.ceil(viewport.height * pixelRatio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  overlayLayer.style.width = `${baseViewport.width * state.zoom}px`;
  overlayLayer.style.height = `${baseViewport.height * state.zoom}px`;
  const [originX, originY] = viewport.convertToViewportPoint(...baseViewport.convertToPdfPoint(0, 0));
  overlayLayer.style.transformOrigin = "top left";
  overlayLayer.style.transform = `translate(${originX}px, ${originY}px) rotate(${rotation}deg)`;
  textHitLayer.style.width = `${viewport.width}px`;
  textHitLayer.style.height = `${viewport.height}px`;
  overlayLayer.style.zIndex = "3";
  textHitLayer.style.zIndex = "2";
  if (zoomAnchor) restoreZoomAnchor(canvas, zoomAnchor);

  const context = canvas.getContext("2d", { alpha: false });
  const renderTask = page.render({
    canvasContext: context,
    viewport,
    transform: pixelRatio === 1 ? null : [pixelRatio, 0, 0, pixelRatio, 0, 0],
  });
  state.activeRenderTask = renderTask;
  try {
    await renderTask.promise;
  } catch (error) {
    if (error?.name === "RenderingCancelledException") return;
    throw error;
  } finally {
    if (state.activeRenderTask === renderTask) state.activeRenderTask = null;
  }
  if (token !== state.renderToken) return;

  await renderTextHitLayer(page, viewport, baseViewport, token);
  renderOverlays();
  updateNavigation();
}

async function cancelActivePageRender() {
  const active = state.activeRenderTask;
  if (!active) return;
  state.activeRenderTask = null;
  active.cancel();
  try {
    await active.promise;
  } catch (error) {
    if (error?.name !== "RenderingCancelledException") throw error;
  }
}

async function renderTextHitLayer(page, viewport, baseViewport, token) {
  const layer = $("textHitLayer");
  if (!layer) return;
  layer.replaceChildren();
  const textContent = await page.getTextContent();
  if (token !== state.renderToken) return;
  state.textCache.set(state.pageNumber, textContent.items.map((item) => item.str).join(" "));
  const query = state.searchQuery.trim().toLocaleLowerCase();
  state.textRuns = [];

  for (const item of textContent.items) {
    if (!item.str?.trim()) continue;
    const baseTransform = pdfjsLib.Util.transform(baseViewport.transform, item.transform);
    const baseHeight = Math.max(4, Math.hypot(baseTransform[2], baseTransform[3]));
    const baseWidth = Math.max(3, Math.abs(item.width));
    state.textRuns.push({
      x: baseTransform[4], y: baseTransform[5] - baseHeight, w: baseWidth, h: baseHeight,
      text: item.str, fontSize: Math.max(8, baseHeight * 0.9),
    });
    const [left, bottom] = baseViewport.convertToPdfPoint(baseTransform[4], baseTransform[5]);
    const [right, top] = baseViewport.convertToPdfPoint(baseTransform[4] + baseWidth, baseTransform[5] - baseHeight);
    const [x1, y1] = viewport.convertToViewportPoint(left, bottom);
    const [x2, y2] = viewport.convertToViewportPoint(right, top);
    const hit = document.createElement("button");
    hit.type = "button";
    hit.className = "text-hit";
    if (query && item.str.toLocaleLowerCase().includes(query)) hit.classList.add("search-hit", "is-match");
    hit.style.position = "absolute";
    hit.style.left = `${Math.min(x1, x2)}px`;
    hit.style.top = `${Math.min(y1, y2)}px`;
    hit.style.width = `${Math.abs(x2 - x1)}px`;
    hit.style.height = `${Math.abs(y2 - y1)}px`;
    hit.style.padding = "0";
    hit.style.border = "0";
    hit.style.background = "transparent";
    hit.title = `Replace text: ${item.str}`;
    hit.setAttribute("aria-label", `Replace text: ${item.str}`);
    hit.addEventListener("click", () => {
      if (!isEditing() || state.activeTool !== "text" || state.rotation !== 0) return;
      const object = {
        id: makeId(),
        type: "text",
        x: baseTransform[4],
        y: baseTransform[5] - baseHeight,
        w: Math.max(50, baseWidth),
        h: Math.max(baseHeight * 1.45, 24),
        text: item.str,
        fontSize: Math.round(Math.max(8, baseHeight * 0.9) * 10) / 10,
        color: "#111827",
        background: "#ffffff",
        opacity: 1,
        cover: true,
      };
      addObject(object, "An editable overlay was placed over the original text.");
      const content = $("propContent");
      if (content) {
        content.focus();
        content.select?.();
      }
    });
    layer.append(hit);
  }
  syncTextHitInteraction();
}

function syncTextHitInteraction() {
  const layer = $("textHitLayer");
  if (!layer) return;
  const active = isEditing() && state.activeTool === "text" && state.rotation === 0;
  layer.inert = !active;
  layer.style.pointerEvents = "none";
  layer.style.zIndex = active ? "4" : "2";
  layer.querySelectorAll(".text-hit").forEach((hit) => {
    hit.style.pointerEvents = active ? "auto" : "none";
  });
}

function updateZoomControls() {
  $("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
  $("zoomOutBtn").disabled = !state.pdf || state.zoom <= MIN_ZOOM;
  $("zoomInBtn").disabled = !state.pdf || state.zoom >= MAX_ZOOM;
}

async function changeZoom(amount, pointer = null) {
  if (!state.pdf || state.busy || printJob) return;
  const nextZoom = clamp(Math.round((state.zoom + amount) * 1000) / 1000, MIN_ZOOM, MAX_ZOOM);
  if (state.zoom === nextZoom) return;
  if (!isEditing()) {
    state.zoom = nextZoom;
    reader.setView(state.zoom, state.rotation, pointer);
    updateZoomControls();
    return;
  }

  const canvas = $("pdfCanvas");
  const bounds = canvas.getBoundingClientRect();
  const zoomAnchor = pointer && bounds.width && bounds.height ? {
    clientX: pointer.clientX,
    clientY: pointer.clientY,
    x: clamp((pointer.clientX - bounds.left) / bounds.width, 0, 1),
    y: clamp((pointer.clientY - bounds.top) / bounds.height, 0, 1),
  } : null;

  state.zoom = nextZoom;
  updateZoomControls();
  try {
    await renderCurrentPage(zoomAnchor);
  } catch (error) {
    setStatus(humanizeError(error), "error");
  }
}

function restoreZoomAnchor(canvas, anchor) {
  const workspace = $("workspace");
  const bounds = canvas.getBoundingClientRect();
  workspace.scrollLeft += bounds.left + bounds.width * anchor.x - anchor.clientX;
  workspace.scrollTop += bounds.top + bounds.height * anchor.y - anchor.clientY;
}

function handleWorkspaceWheel(event) {
  if (!event.ctrlKey || !state.pdf || !event.deltaY) return;
  const { deltaMode, deltaY } = event;
  event.preventDefault();
  const steps = deltaMode === WheelEvent.DOM_DELTA_PIXEL ? Math.min(Math.abs(deltaY) / 100, 2) : 1;
  void changeZoom(-Math.sign(deltaY) * steps * ZOOM_STEP, event);
}

function updateNavigation() {
  const pages = state.pdf?.numPages ?? 0;
  if ($("documentName")) $("documentName").textContent = state.pdf ? state.fileName : "No PDF open";
  if ($("documentMeta")) {
    $("documentMeta").textContent = state.pdf
      ? `${pageCountLabel(pages)} · Local file`
      : "Open a PDF to see its details";
  }
  if ($("pageNumberInput")) {
    $("pageNumberInput").value = state.pageNumber;
    $("pageNumberInput").max = pages || 1;
  }
  if ($("pageCount")) $("pageCount").textContent = pages.toLocaleString("en-US");
  if ($("pageCountSidebar")) {
    $("pageCountSidebar").textContent = pages ? pageCountLabel(pages) : "No PDF open";
  }
  updateZoomControls();
  if ($("prevPageBtn")) $("prevPageBtn").disabled = !state.pdf || state.pageNumber <= 1;
  if ($("nextPageBtn")) $("nextPageBtn").disabled = !state.pdf || state.pageNumber >= pages;
  if ($("pageNumberInput")) $("pageNumberInput").disabled = !state.pdf;
  if ($("rotateBtn")) $("rotateBtn").disabled = !state.pdf;
  if ($("searchInput")) $("searchInput").disabled = !state.pdf;
  updateFileButtons();
  document.title = state.pdf ? `${state.fileName} — CloudCore PDF Studio` : "CloudCore PDF Studio";
}

async function goToPage(pageNumber) {
  if (!state.pdf) return;
  const target = clamp(Math.trunc(Number(pageNumber)) || 1, 1, state.pdf.numPages);
  if (target !== state.pageNumber) {
    clearRegion();
    state.textRuns = [];
  }
  state.pageNumber = target;
  state.selectedId = null;
  if (isEditing()) {
    await renderCurrentPage();
  } else {
    reader.jumpTo(target);
    updateNavigation();
  }
  syncProperties();
  updateThumbnailSelection(target);
}

function updateThumbnailSelection(pageNumber) {
  document.querySelectorAll(".thumbnail-item").forEach((item) => {
    const current = Number(item.dataset.page) === pageNumber;
    item.classList.toggle("is-current", current);
    item.classList.toggle("is-active", current);
    if (current) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

function onReaderPageChanged(pageNumber) {
  if (isEditing() || pageNumber === state.pageNumber) return;
  state.pageNumber = pageNumber;
  updateNavigation();
  updateThumbnailSelection(pageNumber);
}

async function renderThumbnails() {
  if (!state.pdf || !$("thumbnailList")) return;
  const token = ++state.thumbnailToken;
  const list = $("thumbnailList");
  list.replaceChildren();
  for (let pageNumber = 1; pageNumber <= state.pdf.numPages; pageNumber += 1) {
    if (token !== state.thumbnailToken) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thumbnail-item";
    button.dataset.page = String(pageNumber);
    button.classList.toggle("is-current", pageNumber === state.pageNumber);
    button.classList.toggle("is-active", pageNumber === state.pageNumber);
    if (pageNumber === state.pageNumber) button.setAttribute("aria-current", "page");
    button.setAttribute("aria-label", `Page ${pageNumber}`);
    const canvas = document.createElement("canvas");
    const label = document.createElement("span");
    label.className = "thumbnail-number";
    label.textContent = pageNumber.toLocaleString("en-US");
    button.append(label, canvas);
    button.addEventListener("click", () => void goToPage(pageNumber));
    list.append(button);

    try {
      const page = await state.pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 0.2 });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    } catch (error) {
      console.warn(`Thumbnail ${pageNumber} failed`, error);
    }
    if (pageNumber % 4 === 0) await new Promise(requestAnimationFrame);
  }
}

function currentPageSize() {
  return state.pageSizes[String(state.pageNumber)] ?? { width: 595, height: 842 };
}

function addObject(object, message = "Change added.") {
  if (!state.pdf || !isEditing() || state.busy) return null;
  const size = currentPageSize();
  object.x = clamp(Number(object.x) || 0, 0, Math.max(0, size.width - 8));
  object.y = clamp(Number(object.y) || 0, 0, Math.max(0, size.height - 8));
  object.w = clamp(Number(object.w) || 80, 8, Math.max(8, size.width - object.x));
  object.h = clamp(Number(object.h) || 30, 8, Math.max(8, size.height - object.y));
  return commitObject(object, message);
}

function commitObject(object, message) {
  object.opacity ??= 1;
  pageObjects().push(object);
  state.selectedId = object.id;
  pushHistory();
  activateTool("select", false);
  setStatus(message, "success");
  return object;
}

function renderOverlays() {
  const layer = $("overlayLayer");
  if (!layer) return;
  cancelRegionGesture?.();
  if ($("editCount")) {
    const count = Object.values(state.overlays).reduce((total, objects) => total + objects.length, 0);
    $("editCount").textContent = `${count.toLocaleString("en-US")} ${count === 1 ? "edit" : "edits"}`;
  }
  layer.inert = !isEditing();
  layer.replaceChildren();
  if (!state.pdf) return;
  if (isEditing() && state.rotation !== 0) {
    layer.style.visibility = "hidden";
    return;
  }
  layer.style.visibility = "visible";
  for (const object of pageObjects()) {
    if (object.sourceRect) layer.append(createSourceCover(object.sourceRect));
    layer.append(createObjectElement(object));
  }
  renderRegionMarquee();
}

function createSourceCover(rect) {
  const cover = document.createElement("div");
  cover.style.position = "absolute";
  cover.style.backgroundColor = "white";
  cover.style.pointerEvents = "none";
  cover.setAttribute("aria-hidden", "true");
  applyElementPosition(cover, rect);
  return cover;
}

function createObjectElement(object) {
  const element = document.createElement("div");
  element.className = `overlay-object overlay-item edit-object overlay-${object.type}`;
  element.dataset.id = object.id;
  element.tabIndex = state.activeTool === "region" ? -1 : 0;
  if (state.activeTool === "region") element.style.pointerEvents = "none";
  element.setAttribute("role", "button");
  element.setAttribute("aria-label", overlayLabel(object));
  element.style.position = "absolute";
  element.style.boxSizing = "border-box";
  element.style.minWidth = "0";
  element.style.minHeight = "0";
  element.style.cursor = state.activeTool === "select" ? "move" : "default";
  applyElementPosition(element, object);
  element.classList.toggle("is-selected", object.id === state.selectedId);
  if (object.id === state.selectedId) {
    element.style.outline = "2px solid #2563eb";
    element.style.outlineOffset = "2px";
  }

  const content = document.createElement("div");
  content.className = "overlay-content";
  content.style.width = "100%";
  content.style.height = "100%";
  content.style.overflow = "hidden";
  content.style.boxSizing = "border-box";
  content.style.pointerEvents = "none";
  paintObjectContent(content, object);
  element.append(content);

  if (object.id === state.selectedId) {
    const handle = document.createElement("span");
    handle.className = "resize-handle";
    handle.setAttribute("aria-hidden", "true");
    Object.assign(handle.style, {
      position: "absolute",
      width: "12px",
      height: "12px",
      right: "-7px",
      bottom: "-7px",
      borderRadius: "3px",
      border: "2px solid white",
      background: "#2563eb",
      cursor: "nwse-resize",
      pointerEvents: "auto",
    });
    handle.addEventListener("pointerdown", (event) => startObjectGesture(event, object, element, "resize"));
    element.append(handle);
  }

  element.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".resize-handle")) return;
    startObjectGesture(event, object, element, "move");
  });
  element.addEventListener("dblclick", () => {
    if (object.type !== "text") return;
    selectObject(object.id);
    $("propContent")?.focus();
    $("propContent")?.select?.();
  });
  element.addEventListener("keydown", (event) => {
    if (event.key === "Enter") selectObject(object.id);
  });
  return element;
}

function applyElementPosition(element, object) {
  element.style.left = `${object.x * state.zoom}px`;
  element.style.top = `${object.y * state.zoom}px`;
  element.style.width = `${object.w * state.zoom}px`;
  element.style.height = `${object.h * state.zoom}px`;
  element.style.opacity = String(object.opacity ?? 1);
}

function overlayLabel(object) {
  const labels = {
    text: "Editable text",
    image: "Image",
    whiteout: "Cover rectangle",
    highlight: "Highlight",
    draw: "Drawing",
  };
  return labels[object.type] ?? "PDF edit";
}

function paintObjectContent(content, object) {
  if (object.type === "text") {
    content.textContent = object.text || "";
    content.dir = "auto";
    content.style.whiteSpace = "pre-wrap";
    content.style.wordBreak = "break-word";
    content.style.fontFamily = '"Noto Sans Bengali", "Nirmala UI", sans-serif';
    content.style.fontSize = `${(object.fontSize || 16) * state.zoom}px`;
    content.style.lineHeight = "1.28";
    content.style.color = object.color || "#111827";
    content.style.background = normalizeBackground(object.background);
    content.style.padding = object.cover ? `${2 * state.zoom}px` : "0";
  } else if (object.type === "image") {
    const image = document.createElement("img");
    image.src = regionImages.get(object.regionImageId) ?? object.src;
    image.alt = object.alt || "PDF image";
    image.style.width = "100%";
    image.style.height = "100%";
    image.style.objectFit = object.regionImageId ? "fill" : "contain";
    image.draggable = false;
    content.append(image);
  } else if (object.type === "whiteout" || object.type === "highlight") {
    content.style.background = object.color || (object.type === "whiteout" ? "#ffffff" : "#fde047");
  } else if (object.type === "draw") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${object.w} ${object.h}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.width = "100%";
    svg.style.height = "100%";
    const polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    polyline.setAttribute("points", object.points.map((point) => `${point.x},${point.y}`).join(" "));
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", object.color || "#dc2626");
    polyline.setAttribute("stroke-width", String(object.lineWidth || 2));
    polyline.setAttribute("stroke-linecap", "round");
    polyline.setAttribute("stroke-linejoin", "round");
    svg.append(polyline);
    content.append(svg);
  }
}

function normalizeBackground(value) {
  if (!value || value === "transparent" || value === "#00000000") return "transparent";
  return value;
}

function startObjectGesture(event, object, element, mode) {
  if (!isEditing() || state.activeTool !== "select" || state.busy) return;
  if (state.rotation !== 0) {
    state.rotation = 0;
    setStatus("Page rotation reset for editing.");
    void renderCurrentPage();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  state.selectedId = object.id;
  syncProperties();
  element.style.outline = "2px solid #2563eb";
  element.style.outlineOffset = "2px";
  const startX = event.clientX;
  const startY = event.clientY;
  const original = { x: object.x, y: object.y, w: object.w, h: object.h };
  const size = currentPageSize();

  const move = (moveEvent) => {
    const deltaX = (moveEvent.clientX - startX) / state.zoom;
    const deltaY = (moveEvent.clientY - startY) / state.zoom;
    if (mode === "move") {
      positionObject(object, original.x + deltaX, original.y + deltaY, size);
    } else {
      object.w = clamp(original.w + deltaX, 8, Math.max(8, size.width - object.x));
      object.h = clamp(original.h + deltaY, 8, Math.max(8, size.height - object.y));
    }
    applyElementPosition(element, object);
  };
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", end);
    document.removeEventListener("pointercancel", end);
    pushHistory();
    renderOverlays();
    syncProperties();
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", end, { once: true });
  document.addEventListener("pointercancel", end, { once: true });
}

function positionObject(object, x, y, size) {
  if (object.regionImageId) {
    const visibleWidth = Math.min(8, object.w, size.width);
    const visibleHeight = Math.min(8, object.h, size.height);
    object.x = clamp(x, visibleWidth - object.w, size.width - visibleWidth);
    object.y = clamp(y, visibleHeight - object.h, size.height - visibleHeight);
  } else {
    object.x = clamp(x, 0, Math.max(0, size.width - object.w));
    object.y = clamp(y, 0, Math.max(0, size.height - object.h));
  }
}

function selectObject(id) {
  if (!isEditing() || state.activeTool === "region") return;
  state.selectedId = id;
  renderOverlays();
  syncProperties();
}

function deselectObject() {
  state.selectedId = null;
  renderOverlays();
  syncProperties();
}

function syncProperties() {
  const object = findObject();
  const panel = $("propertiesPanel");
  if (panel) {
    panel.classList.toggle("has-selection", Boolean(object));
    panel.dataset.selectionType = object?.type ?? "none";
  }
  if ($("noSelectionState")) $("noSelectionState").hidden = Boolean(object || state.region);
  if ($("propertyFields")) $("propertyFields").hidden = !object;
  if ($("selectionKind")) $("selectionKind").textContent = object ? overlayLabel(object) : state.region ? "Selected area" : "No selection";
  syncRegionPanel();
  const content = $("propContent");
  const fontSize = $("propFontSize");
  const color = $("propColor");
  const background = $("propBackground");
  const opacity = $("propOpacity");
  if (content) {
    content.disabled = object?.type !== "text";
    content.value = object?.type === "text" ? object.text ?? "" : "";
  }
  if (fontSize) {
    fontSize.disabled = object?.type !== "text";
    fontSize.value = object?.type === "text" ? Math.round((object.fontSize ?? 16) * 10) / 10 : 16;
  }
  if (color) {
    color.disabled = !object || !["text", "whiteout", "highlight", "draw"].includes(object.type);
    color.value = object?.color && /^#[0-9a-f]{6}$/i.test(object.color) ? object.color : "#111827";
  }
  if (background) {
    background.disabled = object?.type !== "text";
    background.value = object?.type === "text" && /^#[0-9a-f]{6}$/i.test(object.background ?? "")
      ? object.background
      : "#ffffff";
  }
  if (opacity) {
    opacity.disabled = !object;
    opacity.value = object ? Math.round((object.opacity ?? 1) * 100) : 100;
  }
  for (const id of [
    "deleteObjectBtn",
    "duplicateObjectBtn",
    "bringForwardBtn",
    "sendBackwardBtn",
  ]) {
    if ($(id)) $(id).disabled = !object;
  }
}

function updateSelected(mutator, record = true) {
  if (!isEditing() || state.busy) return;
  const object = findObject();
  if (!object) return;
  mutator(object);
  renderOverlays();
  if (record) pushHistory();
}

function deleteSelected() {
  if (!isEditing() || state.busy || !state.selectedId) return;
  for (const key of Object.keys(state.overlays)) {
    const index = state.overlays[key].findIndex((item) => item.id === state.selectedId);
    if (index >= 0) {
      const { sourceRect } = state.overlays[key][index];
      if (sourceRect) state.overlays[key][index] = makeRegionCover(sourceRect);
      else state.overlays[key].splice(index, 1);
      state.selectedId = null;
      pushHistory();
      renderOverlays();
      syncProperties();
      setStatus("Selected item deleted.");
      return;
    }
  }
}

function duplicateSelected() {
  const object = findObject();
  if (!object) return;
  const copy = deepCopy(object);
  delete copy.sourceRect;
  copy.id = makeId();
  copy.x += 12;
  copy.y += 12;
  addObject(copy, "Selected item duplicated.");
}

function moveZ(direction) {
  if (!isEditing() || state.busy) return;
  const objects = pageObjects();
  const index = objects.findIndex((item) => item.id === state.selectedId);
  if (index < 0) return;
  const [object] = objects.splice(index, 1);
  if (direction === "front") objects.push(object);
  else objects.unshift(object);
  pushHistory();
  renderOverlays();
}

function activateTool(tool, announce = true) {
  if (tool !== "select" && (!isEditing() || state.busy)) return;
  if (tool !== state.activeTool || !isEditing()) clearRegion();
  state.activeTool = tool;
  document.body.classList.toggle("tool-text-active", tool === "text");
  document.body.classList.toggle("tool-region-active", tool === "region");
  for (const [name, id] of Object.entries(TOOL_IDS)) {
    const button = $(id);
    if (!button) continue;
    const active = name === tool;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  syncTextHitInteraction();
  if (tool !== "select") state.selectedId = null;
  renderOverlays();
  syncProperties();
  if (announce) {
    const messages = {
      select: "Select an item to move or resize it.",
      region: "Drag a box around part of the page, or choose Select Full Page.",
      text: "Click the page to add text, or click existing text to replace it.",
      whiteout: "Drag to cover an area. Covered content remains in the PDF.",
      highlight: "Drag over the area you want to highlight.",
      draw: "Drag on the page to draw.",
    };
    if (messages[tool]) setStatus(messages[tool]);
  }
}

function ensureEditableOrientation() {
  if (state.rotation === 0) return true;
  state.rotation = 0;
  void renderCurrentPage();
  setStatus("Page rotation reset for editing.");
  return false;
}

function layerPoint(event) {
  const layer = $("overlayLayer");
  const rect = layer.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / state.zoom, 0, currentPageSize().width),
    y: clamp((event.clientY - rect.top) / state.zoom, 0, currentPageSize().height),
  };
}

function syncRegionPanel() {
  const active = isEditing() && state.activeTool === "region";
  const rect = active ? state.region : null;
  $("regionSelectAllBtn").hidden = !active;
  $("regionSelectAllBtn").disabled = state.busy;
  $("regionSelectionPanel").hidden = !rect;
  $("regionMoveBtn").setAttribute("aria-pressed", String(Boolean(state.regionMoveUrl)));
  for (const id of ["regionEditBtn", "regionMoveBtn", "regionDeleteBtn", "regionReplaceImageBtn"]) {
    $(id).disabled = !rect || state.busy;
  }
  if (!rect) return;
  $("regionSelectionSummary").textContent = rect.fullPage
    ? `Full page · Page ${state.pageNumber}`
    : `Page ${state.pageNumber} · ${Math.round(rect.w)} × ${Math.round(rect.h)} pt`;
}

function clearRegion() {
  cancelRegionGesture?.();
  if (state.regionMoveUrl) URL.revokeObjectURL(state.regionMoveUrl);
  state.regionMoveUrl = null;
  state.region = null;
}

function setRegion(rect) {
  clearRegion();
  state.region = rect;
  renderOverlays();
  syncProperties();
}

function selectFullPage() {
  if (!isEditing() || !state.pdf || state.busy) return;
  if (state.rotation !== 0) {
    state.rotation = 0;
    void renderCurrentPage();
  }
  activateTool("region", false);
  const { width, height } = currentPageSize();
  setRegion({ x: 0, y: 0, w: width, h: height, fullPage: true });
  setStatus(`Selected all content on page ${state.pageNumber}.`);
}

function renderRegionMarquee() {
  if (!state.region || state.activeTool !== "region") return;
  const marker = document.createElement("div");
  marker.className = "region-marquee";
  marker.classList.toggle("is-moving", Boolean(state.regionMoveUrl));
  marker.setAttribute("aria-hidden", "true");
  applyElementPosition(marker, state.region);
  $("overlayLayer").append(marker);
}

function containsPoint(rect, point) {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

function regionBetween(start, end) {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(start.x - end.x), h: Math.abs(start.y - end.y) };
}

function startRegionGesture(event, start) {
  event.preventDefault();
  if (cancelRegionGesture) return;
  const layer = $("overlayLayer");
  const source = state.region;
  const moving = Boolean(state.regionMoveUrl && source && containsPoint(source, start));
  if (!moving) setRegion(null);

  const marker = layer.querySelector(".region-marquee") ?? document.createElement("div");
  marker.classList.add("region-marquee");
  marker.setAttribute("aria-hidden", "true");
  if (!marker.isConnected) layer.append(marker);
  const ghost = moving ? document.createElement("img") : null;
  const cover = moving ? createSourceCover(source) : null;
  if (ghost) {
    ghost.className = "region-move-preview";
    ghost.src = state.regionMoveUrl;
    ghost.alt = "";
    layer.append(cover, ghost);
  }

  const geometry = (point) => moving
    ? { ...source, x: source.x + point.x - start.x, y: source.y + point.y - start.y }
    : regionBetween(start, point);

  const move = (next) => {
    if (next.pointerId !== event.pointerId) return;
    const rect = geometry(layerPoint(next));
    applyElementPosition(marker, rect);
    if (ghost) applyElementPosition(ghost, rect);
  };

  const cleanup = () => {
    layer.removeEventListener("pointermove", move);
    layer.removeEventListener("pointerup", finish);
    layer.removeEventListener("pointercancel", cancel);
    layer.removeEventListener("lostpointercapture", cancel);
    if (layer.hasPointerCapture(event.pointerId)) layer.releasePointerCapture(event.pointerId);
    marker.remove();
    ghost?.remove();
    cover?.remove();
    cancelRegionGesture = null;
  };

  const cancel = () => {
    cleanup();
    renderOverlays();
  };

  const finish = (next) => {
    if (next.pointerId !== event.pointerId) return;
    const rect = geometry(layerPoint(next));
    cleanup();
    if (moving) {
      if (Math.hypot(rect.x - source.x, rect.y - source.y) < 1) {
        renderOverlays();
        return;
      }
      commitRegionMove(source, rect);
    } else if (rect.w >= 4 && rect.h >= 4) {
      setRegion(rect);
      setStatus("Area selected. Choose Edit Selection, Move Selection, or Delete Selection.");
    }
  };

  cancelRegionGesture = cleanup;
  layer.setPointerCapture(event.pointerId);
  layer.addEventListener("pointermove", move);
  layer.addEventListener("pointerup", finish);
  layer.addEventListener("pointercancel", cancel);
  layer.addEventListener("lostpointercapture", cancel);
  move(event);
}

function makeRegionCover(rect) {
  return { ...rect, id: makeId(), type: "whiteout", color: "#ffffff" };
}

function deleteRegion() {
  if (!state.region || state.busy) return;
  commitObject(makeRegionCover(state.region), "Selected area covered. Undo restores the previous view.");
}

function getRegionText(rect) {
  const objects = pageObjects();
  const runs = [...state.textRuns, ...objects.filter((object) => object.type === "text")];
  const measure = document.createElement("canvas").getContext("2d");
  const selected = [];
  for (const run of runs) {
    const text = textInRect(run, rect, measure);
    if (!text) continue;
    const point = { x: run.x + run.w / 2, y: run.y + run.h / 2 };
    point.x = clamp(point.x, rect.x, rect.x + rect.w);
    const covered = objects.slice(objects.indexOf(run) + 1).some((object) =>
      (object.sourceRect && containsPoint(object.sourceRect, point)) ||
      ((object.type === "whiteout" || object.cover) && containsPoint(object, point)),
    );
    if (!covered) selected.push({ ...run, text });
  }
  selected.sort((a, b) => a.y - b.y);
  const lines = [];
  for (const run of selected) {
    const line = lines.at(-1);
    if (line && Math.abs(run.y - line[0].y) < run.fontSize * 0.6) line.push(run);
    else lines.push([run]);
  }
  const text = lines.map((line) => line.sort((a, b) => a.x - b.x).map((run) => run.text.trim()).join(" ")).join("\n");
  return { text, fontSize: Math.round(selected[0]?.fontSize ?? 16) };
}

function textInRect(run, rect, measure) {
  const centerY = run.y + run.h / 2;
  const right = rect.x + rect.w;
  if (centerY < rect.y || centerY > rect.y + rect.h || run.x >= right || run.x + run.w <= rect.x) return "";
  if (run.x >= rect.x && run.x + run.w <= right) return run.text.trim();

  measure.font = `${run.fontSize}px "Noto Sans Bengali", "Nirmala UI", sans-serif`;
  const segments = Array.from(graphemeSegmenter.segment(run.text), ({ segment }) => segment);
  const advances = segments.map((segment) => measure.measureText(segment).width);
  const total = advances.reduce((sum, width) => sum + width, 0);
  if (!total) return "";
  let start = run.x;
  return segments.filter((_, index) => {
    const width = advances[index] * run.w / total;
    const center = start + width / 2;
    start += width;
    return center >= rect.x && center <= right;
  }).join("").trim();
}

function editRegion() {
  const rect = state.region;
  if (!rect || state.busy) return;
  const { text, fontSize } = getRegionText(rect);
  commitObject({
    ...rect, id: makeId(), type: "text", sourceRect: rect,
    text: text || "Type here", fontSize, color: "#111827", cover: true,
  }, "Edit the replacement text in Properties.");
  $("propContent").focus();
  $("propContent").select();
}

async function replaceRegionImage(file) {
  const rect = state.region;
  if (!file || !rect || state.busy) return;
  const src = await runBusy("Loading replacement image…", async () => {
    const data = await fileToDataUrl(file);
    await loadImage(data);
    return data;
  });
  if (!src || state.region !== rect) return;
  commitObject({ ...rect, id: makeId(), type: "image", src, sourceRect: rect }, "Selected area replaced with an image.");
}

async function prepareRegionMove() {
  const rect = state.region;
  if (!rect || state.busy) return;
  if (!state.regionMoveUrl) {
    const pageNumber = state.pageNumber;
    const blob = await runBusy("Preparing the selected area…", () => captureRegion(pageNumber, rect));
    if (!blob || state.region !== rect) return;
    state.regionMoveUrl = URL.createObjectURL(blob);
    renderOverlays();
    syncRegionPanel();
  }
  setStatus("Drag inside the selected area to move it to a new position.");
}

async function captureRegion(pageNumber, rect) {
  const page = await state.pdf.getPage(pageNumber);
  await document.fonts?.ready;
  const scale = Math.min(3, 4096 / Math.max(rect.w, rect.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(rect.w * scale);
  canvas.height = Math.ceil(rect.h * scale);
  const context = canvas.getContext("2d", { alpha: false });
  const viewport = page.getViewport({ scale, rotation: 0 });
  await page.render({ canvasContext: context, viewport, transform: [1, 0, 0, 1, -rect.x * scale, -rect.y * scale] }).promise;
  context.scale(scale, scale);
  context.translate(-rect.x, -rect.y);
  await paintPageOverlays(context, pageObjects(pageNumber));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("Could not capture the selected area.");
  return blob;
}

function commitRegionMove(sourceRect, destination) {
  const id = makeId();
  regionImages.set(id, state.regionMoveUrl);
  state.regionMoveUrl = null;
  const object = {
    ...destination, id, type: "image", alt: "Moved PDF content", regionImageId: id, sourceRect,
  };
  positionObject(object, object.x, object.y, currentPageSize());
  commitObject(object, "Selected area moved.");
}

function handleLayerPointerDown(event) {
  if (!isEditing() || state.busy || !state.pdf || event.button !== 0 || event.target !== $("overlayLayer")) return;
  if (!ensureEditableOrientation()) return;
  if (state.activeTool === "select") {
    deselectObject();
    return;
  }
  const start = layerPoint(event);
  if (state.activeTool === "region") {
    startRegionGesture(event, start);
    return;
  }
  if (state.activeTool === "text") {
    addObject(
      {
        id: makeId(),
        type: "text",
        x: start.x,
        y: start.y,
        w: Math.min(230, currentPageSize().width - start.x),
        h: 58,
        text: "Type here",
        fontSize: 18,
        color: "#111827",
        background: "transparent",
        opacity: 1,
      },
      "Text box added. It supports Bangla and English.",
    );
    $("propContent")?.focus();
    $("propContent")?.select?.();
    return;
  }
  if (["whiteout", "highlight"].includes(state.activeTool)) {
    startRectangleGesture(event, start, state.activeTool);
    return;
  }
  if (state.activeTool === "draw") startDrawingGesture(event, start);
}

function startRectangleGesture(event, start, type) {
  const layer = $("overlayLayer");
  const preview = document.createElement("div");
  preview.className = "gesture-preview";
  Object.assign(preview.style, {
    position: "absolute",
    left: `${start.x * state.zoom}px`,
    top: `${start.y * state.zoom}px`,
    width: "1px",
    height: "1px",
    pointerEvents: "none",
    background: type === "whiteout" ? "#ffffff" : "rgba(253,224,71,.45)",
    border: "1px dashed #2563eb",
  });
  layer.append(preview);
  let last = start;
  const move = (moveEvent) => {
    last = layerPoint(moveEvent);
    const x = Math.min(start.x, last.x);
    const y = Math.min(start.y, last.y);
    preview.style.left = `${x * state.zoom}px`;
    preview.style.top = `${y * state.zoom}px`;
    preview.style.width = `${Math.abs(last.x - start.x) * state.zoom}px`;
    preview.style.height = `${Math.abs(last.y - start.y) * state.zoom}px`;
  };
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", end);
    preview.remove();
    const x = Math.min(start.x, last.x);
    const y = Math.min(start.y, last.y);
    const w = Math.abs(last.x - start.x);
    const h = Math.abs(last.y - start.y);
    if (w >= 4 && h >= 4) {
      addObject(
        {
          id: makeId(),
          type,
          x,
          y,
          w,
          h,
          color: type === "whiteout" ? "#ffffff" : "#fde047",
          opacity: type === "whiteout" ? 1 : 0.42,
        },
        type === "whiteout"
          ? "Cover added. The covered content remains in the PDF."
          : "Highlight added.",
      );
    }
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", end, { once: true });
  event.preventDefault();
}

function startDrawingGesture(event, start) {
  const points = [start];
  const layer = $("overlayLayer");
  const preview = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  preview.classList.add("gesture-preview");
  Object.assign(preview.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  });
  const polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  polyline.setAttribute("fill", "none");
  polyline.setAttribute("stroke", "#dc2626");
  polyline.setAttribute("stroke-width", String(2.5 * state.zoom));
  polyline.setAttribute("stroke-linecap", "round");
  polyline.setAttribute("stroke-linejoin", "round");
  preview.append(polyline);
  layer.append(preview);
  const move = (moveEvent) => {
    const point = layerPoint(moveEvent);
    points.push(point);
    polyline.setAttribute(
      "points",
      points.map((item) => `${item.x * state.zoom},${item.y * state.zoom}`).join(" "),
    );
  };
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", end);
    preview.remove();
    if (points.length < 2) return;
    const padding = 4;
    const minX = Math.min(...points.map((point) => point.x)) - padding;
    const minY = Math.min(...points.map((point) => point.y)) - padding;
    const maxX = Math.max(...points.map((point) => point.x)) + padding;
    const maxY = Math.max(...points.map((point) => point.y)) + padding;
    addObject(
      {
        id: makeId(),
        type: "draw",
        x: Math.max(0, minX),
        y: Math.max(0, minY),
        w: Math.max(8, maxX - minX),
        h: Math.max(8, maxY - minY),
        points: points.map((point) => ({ x: point.x - minX, y: point.y - minY })),
        color: "#dc2626",
        lineWidth: 2.5,
        opacity: 1,
      },
      "Drawing added.",
    );
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", end, { once: true });
  event.preventDefault();
}

async function addImageFromFile(file, alt = "Inserted image") {
  if (!file || !state.pdf) return;
  const dataUrl = await fileToDataUrl(file);
  await addImageData(dataUrl, alt);
}

async function addImageData(dataUrl, alt = "Inserted image", preferredWidth = 190) {
  if (!state.pdf || !dataUrl) return;
  const image = await loadImage(dataUrl);
  const size = currentPageSize();
  const width = Math.min(preferredWidth, size.width * 0.55);
  const height = Math.min((width * image.naturalHeight) / image.naturalWidth, size.height * 0.5);
  addObject(
    {
      id: makeId(),
      type: "image",
      x: (size.width - width) / 2,
      y: (size.height - height) / 2,
      w: width,
      h: height,
      src: dataUrl,
      alt,
      opacity: 1,
    },
    `${alt} added.`,
  );
}

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not load the image."));
    image.src = source;
  });
}

async function searchDocument() {
  if (!state.pdf || !$("searchInput")) return;
  const query = $("searchInput").value.trim();
  state.searchQuery = query;
  const pdf = state.pdf;
  const revision = ++searchRevision;
  reader.setQuery(query);
  if (!query) {
    await renderCurrentPage();
    setStatus("Search cleared.");
    return;
  }
  const needle = query.toLocaleLowerCase();
  setStatus(`Searching for “${query}”…`, "working");
  const order = [];
  for (let offset = 1; offset <= pdf.numPages; offset += 1) {
    order.push(((state.pageNumber - 1 + offset) % pdf.numPages) + 1);
  }
  for (const pageNumber of order) {
    let text = state.textCache.get(pageNumber);
    if (text === undefined) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      if (revision !== searchRevision || pdf !== state.pdf) return;
      text = content.items.map((item) => item.str).join(" ");
      state.textCache.set(pageNumber, text);
    }
    if (text.toLocaleLowerCase().includes(needle)) {
      await goToPage(pageNumber);
      if (revision !== searchRevision || pdf !== state.pdf) return;
      setStatus(`Found “${query}” on page ${pageNumber.toLocaleString("en-US")}.`, "success");
      return;
    }
  }
  await renderCurrentPage();
  if (revision !== searchRevision || pdf !== state.pdf) return;
  setStatus(`No matches for “${query}”.`, "warning");
}

function openSignatureModal() {
  if (!isEditing() || state.busy) return;
  const modal = $("signatureModal");
  if (!modal) return;
  openModal(modal);
  requestAnimationFrame(() => setupSignatureCanvas(state.signatureData || state.profile.signature));
}

function setupSignatureCanvas(existing = "") {
  const canvas = $("signatureCanvas");
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(420, rect.width || 560);
  const height = Math.max(160, rect.height || 210);
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.style.touchAction = "none";
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.lineWidth = 2.4;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = "#14213d";
  signatureDirty = false;
  if (existing) {
    loadImage(existing).then((image) => {
      const scale = Math.min((width - 24) / image.naturalWidth, (height - 24) / image.naturalHeight);
      const drawWidth = image.naturalWidth * scale;
      const drawHeight = image.naturalHeight * scale;
      context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
    });
  }
}

function signaturePoint(event) {
  const canvas = $("signatureCanvas");
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function startSignature(event) {
  const canvas = $("signatureCanvas");
  if (!canvas) return;
  signatureDrawing = true;
  signatureDirty = true;
  signatureLastPoint = signaturePoint(event);
  canvas.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function moveSignature(event) {
  if (!signatureDrawing || !signatureLastPoint) return;
  const canvas = $("signatureCanvas");
  const point = signaturePoint(event);
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.beginPath();
  context.moveTo(signatureLastPoint.x, signatureLastPoint.y);
  context.lineTo(point.x, point.y);
  context.stroke();
  signatureLastPoint = point;
  event.preventDefault();
}

function stopSignature() {
  signatureDrawing = false;
  signatureLastPoint = null;
}

function clearSignatureCanvas() {
  setupSignatureCanvas("");
  signatureDirty = true;
}

async function uploadSignature(file) {
  if (!file) return;
  const dataUrl = await fileToDataUrl(file);
  setupSignatureCanvas(dataUrl);
  signatureDirty = true;
}

async function saveSignatureAndInsert() {
  const canvas = $("signatureCanvas");
  if (!canvas) return;
  const dataUrl = canvas.toDataURL("image/png");
  state.signatureData = dataUrl;
  state.profile.signature = dataUrl;
  saveLocal("cloudcore-pdf-signature", dataUrl);
  saveLocal("cloudcore-pdf-profile", JSON.stringify(state.profile));
  closeModal($("signatureModal"));
  if (state.pdf) await addImageData(dataUrl, "Visual signature", 170);
  else setStatus("Signature saved. Open a PDF to insert it.", "success");
}

function openCompanyModal() {
  if (!isEditing() || state.busy) return;
  const modal = $("companyModal");
  if (!modal) return;
  if ($("companyNameInput")) $("companyNameInput").value = state.profile.name;
  if ($("companyWebsiteInput")) $("companyWebsiteInput").value = state.profile.website;
  pendingProfileLogo = state.profile.logo || "";
  pendingProfileSignature = state.profile.signature || state.signatureData || "";
  openModal(modal);
}

async function saveCompanyAndInsert() {
  const name = $("companyNameInput")?.value.trim() || DEFAULT_PROFILE.name;
  const website = normalizeWebsite($("companyWebsiteInput")?.value.trim() || DEFAULT_PROFILE.website);
  state.profile = {
    name,
    website,
    logo: pendingProfileLogo,
    signature: pendingProfileSignature,
  };
  saveLocal("cloudcore-pdf-profile", JSON.stringify(state.profile));
  if (state.profile.signature) {
    state.signatureData = state.profile.signature;
    saveLocal("cloudcore-pdf-signature", state.signatureData);
  }
  closeModal($("companyModal"));
  if (!state.pdf) {
    setStatus("Company profile saved.", "success");
    return;
  }
  const stamp = await createCompanyStamp(state.profile);
  await addImageData(stamp, `${state.profile.name} company stamp`, 260);
}

function normalizeWebsite(value) {
  if (!value) return DEFAULT_PROFILE.website;
  try {
    const normalized = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    const url = new URL(normalized);
    if (!/^https?:$/.test(url.protocol)) return DEFAULT_PROFILE.website;
    return url.href;
  } catch {
    return DEFAULT_PROFILE.website;
  }
}

async function createCompanyStamp(profile) {
  await document.fonts?.ready;
  const canvas = document.createElement("canvas");
  canvas.width = 900;
  canvas.height = 330;
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, canvas.width, canvas.height);
  roundedRect(context, 4, 4, 892, 322, 28);
  context.fillStyle = "rgba(255,255,255,.96)";
  context.fill();
  context.lineWidth = 5;
  context.strokeStyle = "#cbd5e1";
  context.stroke();
  context.fillStyle = "#2563eb";
  roundedRect(context, 4, 4, 20, 322, 10);
  context.fill();

  let textX = 180;
  if (profile.logo) {
    try {
      const logo = await loadImage(profile.logo);
      context.drawImage(logo, 48, 58, 105, 105);
    } catch {
      drawMonogram(context, profile.name);
    }
  } else {
    drawMonogram(context, profile.name);
  }
  context.fillStyle = "#0f172a";
  context.font = '700 58px "Noto Sans Bengali", "Nirmala UI", sans-serif';
  context.textBaseline = "top";
  context.fillText(profile.name, textX, 58, 650);
  context.fillStyle = "#2563eb";
  context.font = '400 34px "Noto Sans Bengali", "Nirmala UI", sans-serif';
  context.fillText(profile.website, textX, 142, 650);
  context.fillStyle = "#64748b";
  context.font = '400 25px "Noto Sans Bengali", "Nirmala UI", sans-serif';
  context.fillText("Verified company information", textX, 202, 480);
  if (profile.signature) {
    try {
      const signature = await loadImage(profile.signature);
      const maxWidth = 230;
      const maxHeight = 80;
      const scale = Math.min(maxWidth / signature.naturalWidth, maxHeight / signature.naturalHeight);
      const width = signature.naturalWidth * scale;
      const height = signature.naturalHeight * scale;
      context.drawImage(signature, 620, 218, width, height);
    } catch {
      // The company stamp remains valid without a signature preview.
    }
  }
  return canvas.toDataURL("image/png");
}

function roundedRect(context, x, y, width, height, radius) {
  context.beginPath();
  context.roundRect?.(x, y, width, height, radius);
  if (!context.roundRect) {
    context.moveTo(x + radius, y);
    context.arcTo(x + width, y, x + width, y + height, radius);
    context.arcTo(x + width, y + height, x, y + height, radius);
    context.arcTo(x, y + height, x, y, radius);
    context.arcTo(x, y, x + width, y, radius);
    context.closePath();
  }
}

function drawMonogram(context, name) {
  context.fillStyle = "#dbeafe";
  context.beginPath();
  context.arc(100, 110, 54, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#1d4ed8";
  context.font = "700 42px Segoe UI, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "CC";
  context.fillText(initials, 100, 110);
  context.textAlign = "start";
  context.textBaseline = "alphabetic";
}

function insertWebsite() {
  if (!state.pdf || !isEditing() || state.busy) return;
  const size = currentPageSize();
  addObject(
    {
      id: makeId(),
      type: "text",
      x: Math.max(24, size.width - 270),
      y: Math.max(24, size.height - 54),
      w: 245,
      h: 30,
      text: state.profile.website,
      fontSize: 11,
      color: "#2563eb",
      background: "transparent",
      opacity: 1,
    },
    "Company website added.",
  );
}

async function buildEditedPdfBytes() {
  if (!state.originalBytes || !state.pdf) throw new Error("No PDF is open");
  await document.fonts?.ready;
  const pdfDocument = await PDFDocument.load(state.originalBytes.slice(), {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const pageCount = Math.min(pdfDocument.getPageCount(), state.pdf.numPages);
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const objects = state.overlays[String(pageNumber)] ?? [];
    if (!objects.length) continue;
    const sourcePage = await state.pdf.getPage(pageNumber);
    const viewport = sourcePage.getViewport({ scale: 1, rotation: 0 });
    state.pageSizes[String(pageNumber)] = { width: viewport.width, height: viewport.height };
    await drawPdfPageEdits(pdfDocument, pdfDocument.getPage(pageNumber - 1), viewport, objects);
  }
  pdfDocument.setProducer("CloudCore PDF Studio");
  pdfDocument.setCreator("CloudCoreSoft — https://cloudcoresoft.com/");
  pdfDocument.setModificationDate(new Date());
  return pdfDocument.save({ useObjectStreams: true });
}

async function drawPdfPageEdits(pdfDocument, pdfPage, viewport, objects) {
  const rasterEdits = [];
  const scale = Math.min(2, 8192 / Math.max(viewport.width, viewport.height));
  const pageRect = { x: 0, y: 0, w: viewport.width, h: viewport.height };
  const flushRaster = async () => {
    if (!rasterEdits.length) return;
    const canvas = await renderPageOverlayToCanvas(rasterEdits, viewport.width, viewport.height, scale);
    const image = await pdfDocument.embedPng(canvas.toDataURL("image/png"));
    canvas.width = canvas.height = 0;
    pdfPage.drawImage(image, toPdfRect(viewport, pageRect));
    rasterEdits.length = 0;
  };

  for (const object of objects) {
    if (object.sourceRect || object.type === "whiteout" || object.regionImageId) await flushRaster();
    if (object.sourceRect) {
      pdfPage.drawRectangle({ ...toPdfRect(viewport, object.sourceRect), color: rgb(1, 1, 1) });
    }

    if (object.type === "whiteout") {
      const value = Number.parseInt((object.color || "#ffffff").slice(1), 16);
      const color = rgb((value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255);
      pdfPage.drawRectangle({ ...toPdfRect(viewport, object), color, opacity: object.opacity ?? 1 });
    } else if (object.regionImageId) {
      const bytes = await (await fetch(regionImages.get(object.regionImageId))).arrayBuffer();
      const image = await pdfDocument.embedPng(bytes);
      pdfPage.drawImage(image, { ...toPdfRect(viewport, object), opacity: object.opacity ?? 1 });
    } else {
      rasterEdits.push({ ...object, sourceRect: null });
    }
  }
  await flushRaster();
}

function toPdfRect(viewport, rect) {
  const [left, top] = viewport.convertToPdfPoint(rect.x, rect.y);
  const [right, bottom] = viewport.convertToPdfPoint(rect.x + rect.w, rect.y + rect.h);
  return { x: left, y: bottom, width: right - left, height: top - bottom };
}

async function renderPageOverlayToCanvas(objects, width, height, scale) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  await paintPageOverlays(context, objects);
  return canvas;
}

async function paintPageOverlays(context, objects) {
  context.textBaseline = "top";
  for (const object of objects) {
    if (object.sourceRect) {
      const { x, y, w, h } = object.sourceRect;
      context.fillStyle = "#ffffff";
      context.fillRect(x, y, w, h);
    }
    context.save();
    context.globalAlpha = clamp(object.opacity ?? 1, 0, 1);
    if (object.type === "whiteout" || object.type === "highlight") {
      context.fillStyle = object.color || (object.type === "whiteout" ? "#ffffff" : "#fde047");
      context.fillRect(object.x, object.y, object.w, object.h);
    } else if (object.type === "text") {
      if (normalizeBackground(object.background) !== "transparent") {
        context.fillStyle = object.background;
        context.fillRect(object.x, object.y, object.w, object.h);
      }
      context.fillStyle = object.color || "#111827";
      context.font = `${object.fontSize || 16}px "Noto Sans Bengali", "Nirmala UI", sans-serif`;
      drawWrappedText(context, object.text || "", object.x + (object.cover ? 2 : 0), object.y + 2, object.w - 4, (object.fontSize || 16) * 1.3, object.h - 2);
    } else if (object.type === "image") {
      try {
        const image = await loadImage(regionImages.get(object.regionImageId) ?? object.src);
        if (object.regionImageId) context.drawImage(image, object.x, object.y, object.w, object.h);
        else drawImageContain(context, image, object.x, object.y, object.w, object.h);
      } catch (error) {
        console.warn("Skipping an unreadable overlay image", error);
      }
    } else if (object.type === "draw") {
      context.strokeStyle = object.color || "#dc2626";
      context.lineWidth = object.lineWidth || 2.5;
      context.lineCap = "round";
      context.lineJoin = "round";
      context.beginPath();
      object.points.forEach((point, index) => {
        const x = object.x + point.x;
        const y = object.y + point.y;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
    }
    context.restore();
  }
}

function drawImageContain(context, image, x, y, width, height) {
  const naturalWidth = image.naturalWidth || image.width || 1;
  const naturalHeight = image.naturalHeight || image.height || 1;
  const scale = Math.min(width / naturalWidth, height / naturalHeight);
  const drawWidth = naturalWidth * scale;
  const drawHeight = naturalHeight * scale;
  context.drawImage(
    image,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function drawWrappedText(context, text, x, y, maxWidth, lineHeight, maxHeight) {
  const paragraphs = String(text).split(/\r?\n/);
  let currentY = y;
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && context.measureText(candidate).width > maxWidth) {
        context.fillText(line, x, currentY, maxWidth);
        currentY += lineHeight;
        if (currentY - y + lineHeight > maxHeight) return;
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) context.fillText(line, x, currentY, maxWidth);
    currentY += lineHeight;
    if (currentY - y + lineHeight > maxHeight) return;
  }
}

async function saveEditedPdf() {
  if (!state.pdf || !isEditing() || state.busy || printJob) return;
  if (state.hasDigitalSignature) {
    const proceed = await confirmAction(
      "Digital signature warning",
      "This PDF may contain a digital signature. Saving an edited copy may invalidate the signature.",
      "Save a copy",
    );
    if (!proceed) return;
  }
  const bytes = await runBusy("Preparing the edited PDF…", buildEditedPdfBytes);
  if (!bytes) return;
  const suggestedName = editedFileName(state.fileName);
  if (globalThis.chrome?.webview?.postMessage) {
    globalThis.chrome.webview.postMessage({
      type: "savePdf",
      suggestedFileName: suggestedName,
      bytesBase64: uint8ToBase64(bytes),
    });
    setStatus("Choose where to save the edited PDF…", "working");
  } else {
    downloadBytes(bytes, suggestedName);
    state.dirty = false;
    setStatus(`Downloaded ${suggestedName}.`, "success");
  }
}

function editedFileName(name) {
  const clean = String(name || "document.pdf").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  return /\.pdf$/i.test(clean) ? clean.replace(/\.pdf$/i, "-edited.pdf") : `${clean}-edited.pdf`;
}

function uint8ToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function downloadBytes(bytes, fileName) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function printPdf() {
  if (!state.pdf || state.busy || printJob) return;
  const prepared = await runBusy("Preparing pages for printing…", preparePrintDocument);
  if (!prepared) return;
  setStatus("Print preview opened.");
  if (globalThis.chrome?.webview?.postMessage) {
    globalThis.chrome.webview.postMessage({ type: "printPdf" });
  } else {
    globalThis.print();
  }
}

async function preparePrintDocument() {
  const output = document.createElement("section");
  output.className = "print-output";
  const paperStyles = document.createElement("style");
  const urls = [];
  printJob = { output, paperStyles, urls };

  try {
    await document.fonts?.ready;
    const paperRules = [];
    for (let pageNumber = 1; pageNumber <= state.pdf.numPages; pageNumber += 1) {
      setStatus(`Preparing page ${pageNumber} of ${state.pdf.numPages} for printing…`, "working");
      const page = await state.pdf.getPage(pageNumber);
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(2.5, 4096 / Math.max(size.width, size.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d", { alpha: false });
      await page.render({ canvasContext: context, viewport, intent: "print" }).promise;

      if (state.overlays[String(pageNumber)]?.length) {
        const base = page.getViewport({ scale: 1, rotation: 0 });
        const overlay = await renderPageOverlayToCanvas(pageObjects(pageNumber), base.width, base.height, scale);
        context.save();
        context.translate(viewport.width / 2, viewport.height / 2);
        context.rotate((viewport.rotation * Math.PI) / 180);
        context.drawImage(overlay, -base.width * scale / 2, -base.height * scale / 2);
        context.restore();
      }

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      canvas.width = canvas.height = 0;
      if (!blob) throw new Error(`Could not prepare page ${pageNumber} for printing.`);
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const image = document.createElement("img");
      const paper = `pdf-sheet-${pageNumber}`;
      image.alt = `Page ${pageNumber}`;
      image.src = url;
      image.style.page = paper;
      image.style.width = `${size.width}pt`;
      image.style.height = `${size.height}pt`;
      paperRules.push(`@page ${paper} { size: ${size.width}pt ${size.height}pt; margin: 0; }`);
      await image.decode();
      output.append(image);
    }
    paperStyles.textContent = paperRules.join("\n");
    document.head.append(paperStyles);
    document.body.append(output);
    return true;
  } catch (error) {
    clearPrintJob();
    throw error;
  }
}

function clearPrintJob() {
  if (!printJob) return;
  printJob.output.remove();
  printJob.paperStyles.remove();
  printJob.urls.forEach((url) => URL.revokeObjectURL(url));
  printJob = null;
  updateFileButtons();
}

function openExternal(url) {
  const safe = normalizeWebsite(url);
  if (globalThis.chrome?.webview?.postMessage) {
    globalThis.chrome.webview.postMessage({ type: "openExternal", url: safe });
  } else {
    globalThis.open(safe, "_blank", "noopener,noreferrer");
  }
}

function setPdfPrinterStatus(message, tone = "") {
  const status = $("pdfPrinterStatus");
  status.textContent = message;
  status.dataset.tone = tone;
}

function updatePdfPrinterControls() {
  const waiting = pdfPrinterRequest !== null;
  const unavailable = waiting || !pdfPrinterReady;
  $("pdfPrinterRefresh").disabled = waiting;
  $("pdfPrinterPreferences").disabled = unavailable;
  $("pdfPrinterSaveTest").disabled = unavailable;
  $("pdfPrinterOptions").disabled = unavailable;
  $("pdfPrinterClose").disabled = pdfPrinterRequest === "test";
}

function setUpdateStatus(message, tone = "") {
  const status = $("aboutUpdateStatus");
  status.textContent = message;
  status.dataset.tone = tone;
}

function showUpdateCheckResult(message) {
  const button = $("aboutCheckForUpdates");
  if (!button.disabled) return;
  button.disabled = false;

  const { currentVersion, latestVersion, releaseUrl } = message;
  if (message.status === "current" && RELEASE_VERSION.test(currentVersion)) {
    setUpdateStatus(`You’re up to date. Version ${currentVersion} is installed.`);
    return;
  }
  if (message.status === "available" && RELEASE_VERSION.test(currentVersion) &&
      RELEASE_VERSION.test(latestVersion) && releaseUrl === STUDIO_RELEASE_TAG_URL + latestVersion) {
    setUpdateStatus(`Version ${latestVersion} is available. You have version ${currentVersion}.`);
    const release = $("aboutUpdateRelease");
    release.href = releaseUrl;
    release.hidden = false;
    return;
  }
  const error = message.status === "error" && typeof message.error === "string" && message.error;
  setUpdateStatus(error || "Could not check for updates. Try again.", "error");
}

function handleNativeMessage(event) {
  const message = typeof event.data === "string" ? safeJson(event.data) : event.data;
  if (message?.type === "updateCheckResult") {
    showUpdateCheckResult(message);
    return;
  }
  if (message?.type === "openPdf") {
    void openStartupPdf(message);
    return;
  }
  if (message?.type === "nativeOpenError" || message?.type === "nativeDefaultAppsError") {
    setStatus(message.error || "Could not complete the Windows action.", "error");
    return;
  }
  if (message?.type === "nativePrintError") {
    clearPrintJob();
    setStatus(message.error || "Could not open the print dialog.", "error");
    return;
  }
  if (message?.type === "pdfPrinterStatusResult") {
    if (pdfPrinterRequest === "status") pdfPrinterRequest = null;
    pdfPrinterReady = message.ready === true;
    updatePdfPrinterControls();
    const feedback = message.error || (pdfPrinterReady
      ? "Ready to print."
      : "Printer unavailable. Run PDF Studio Setup to restore the printer, then refresh.");
    setPdfPrinterStatus(feedback, message.error || !pdfPrinterReady ? "error" : "");
    return;
  }
  if (message?.type === "pdfPrinterTestResult") {
    pdfPrinterRequest = null;
    updatePdfPrinterControls();
    if (message.success) {
      setPdfPrinterStatus(message.path ? `Test PDF saved to ${message.path}` : "Test PDF saved.");
    } else if (message.canceled) {
      setPdfPrinterStatus("Save canceled.");
    } else {
      setPdfPrinterStatus(message.error || "Could not save the test PDF.", "error");
    }
    return;
  }
  if (message?.type !== "nativeSaveResult") return;
  if (message.success) {
    state.dirty = false;
    setStatus(message.path ? `Saved PDF to ${message.path}` : "Edited PDF saved.", "success");
  } else if (message.canceled || message.cancelled) {
    setStatus("Save canceled.");
  } else {
    setStatus(message.error || "Could not save the PDF.", "error");
  }
}

async function openStartupPdf({ name, url }) {
  let bytes;
  try {
    if (state.busy || printJob) {
      setStatus("The PDF could not open while another action is running.", "warning");
      return;
    }
    bytes = await runBusy("", async () => {
      if ($("pdfPrinterModal").open) $("pdfPrinterModal").close();
      if (!(await confirmPdfReplacement())) {
        setStatus("Open canceled.");
        return null;
      }
      setStatus("Reading PDF from Windows…", "working");
      const source = new URL(url);
      if (source.protocol !== "cloudcore-pdf:" || source.hostname !== "startup") throw new Error("Invalid PDF source.");
      const response = await fetch(source);
      if (!response.ok) throw new Error(`Could not read ${name}.`);
      return new Uint8Array(await response.arrayBuffer());
    });
  } finally {
    globalThis.chrome?.webview?.postMessage({ type: "startupPdfConsumed", url });
  }
  if (bytes) await loadPdfBytes(bytes, name);
}

async function paintReaderEdits(pageNumber, page, viewport, context, ratio) {
  const objects = state.overlays[String(pageNumber)];
  if (!objects?.length) return;
  const base = page.getViewport({ scale: 1, rotation: 0 });
  const [x, y] = viewport.convertToViewportPoint(...base.convertToPdfPoint(0, 0));
  context.save();
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.translate(x, y);
  context.rotate(viewport.rotation * Math.PI / 180);
  context.scale(viewport.scale, viewport.scale);
  try {
    await paintPageOverlays(context, objects);
  } finally {
    context.restore();
  }
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function bind(id, eventName, handler, options) {
  $(id)?.addEventListener(eventName, handler, options);
}

function wireUi() {
  bind("aboutBtn", "click", () => $("aboutModal").showModal());
  const desktop = globalThis.chrome?.webview;
  $("defaultPdfAppBtn").hidden = !desktop?.postMessage;
  bind("defaultPdfAppBtn", "click", () => desktop?.postMessage({ type: "openDefaultApps" }));
  if (desktop?.postMessage) {
    wireUpdateCheck(desktop);
    wirePdfPrinter(desktop);
  }
  bind("openBtn", "click", () => $("pdfInput")?.click());
  document.querySelectorAll('[data-action="open-pdf"]').forEach((button) => {
    button.addEventListener("click", () => $("pdfInput")?.click());
  });
  bind("pdfInput", "change", async (event) => {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (file) await loadPdfFile(file);
  });
  bind("saveBtn", "click", () => void saveEditedPdf());
  bind("printBtn", "click", () => void printPdf());
  bind("editModeButton", "click", () => void toggleMode());
  bind("undoBtn", "click", undo);
  bind("redoBtn", "click", redo);
  bind("prevPageBtn", "click", () => void goToPage(state.pageNumber - 1));
  bind("nextPageBtn", "click", () => void goToPage(state.pageNumber + 1));
  bind("pageNumberInput", "change", (event) => void goToPage(event.target.value));
  bind("zoomOutBtn", "click", () => void changeZoom(-ZOOM_STEP));
  bind("zoomInBtn", "click", () => void changeZoom(ZOOM_STEP));
  bind("rotateBtn", "click", async () => {
    setRegion(null);
    state.rotation = (state.rotation + 90) % 360;
    state.selectedId = null;
    if (isEditing()) await renderCurrentPage();
    else reader.setView(state.zoom, state.rotation);
    setStatus(
      state.rotation === 0
        ? "Page rotation reset."
        : "Page view rotated.",
    );
  });
  bind("searchInput", "keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void searchDocument();
    }
  });
  bind("searchInput", "search", () => void searchDocument());

  bind("toolSelect", "click", () => activateTool("select"));
  bind("toolRegion", "click", () => {
    ensureEditableOrientation();
    activateTool("region");
  });
  bind("regionSelectAllBtn", "click", selectFullPage);
  bind("regionEditBtn", "click", editRegion);
  bind("regionMoveBtn", "click", () => void prepareRegionMove());
  bind("regionDeleteBtn", "click", deleteRegion);
  bind("regionReplaceImageBtn", "click", () => $("regionImageInput").click());
  bind("regionImageInput", "change", (event) => {
    const [file] = event.target.files;
    event.target.value = "";
    void replaceRegionImage(file);
  });
  bind("toolText", "click", () => {
    ensureEditableOrientation();
    activateTool("text");
  });
  bind("toolImage", "click", () => {
    if (!state.pdf || !isEditing() || state.busy) return;
    ensureEditableOrientation();
    $("imageInput")?.click();
  });
  bind("imageInput", "change", async (event) => {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (file) await addImageFromFile(file);
  });
  bind("toolWhiteout", "click", () => {
    ensureEditableOrientation();
    activateTool("whiteout");
  });
  bind("toolHighlight", "click", () => {
    ensureEditableOrientation();
    activateTool("highlight");
  });
  bind("toolDraw", "click", () => {
    ensureEditableOrientation();
    activateTool("draw");
  });
  bind("toolSignature", "click", openSignatureModal);
  bind("toolCompany", "click", openCompanyModal);
  document.querySelectorAll('[data-action="edit-company"]').forEach((button) => {
    button.addEventListener("click", openCompanyModal);
  });
  bind("toolWebsite", "click", insertWebsite);
  bind("toggleThumbnails", "click", () => {
    const list = $("thumbnailList");
    if (!list) return;
    const compact = list.classList.toggle("is-compact");
    $("toggleThumbnails")?.setAttribute("aria-pressed", String(compact));
  });
  bind("overlayLayer", "pointerdown", handleLayerPointerDown);

  bind("propContent", "input", (event) => updateSelected((object) => {
    if (object.type === "text") object.text = event.target.value;
  }, false));
  bind("propContent", "change", pushHistory);
  bind("propFontSize", "input", (event) => updateSelected((object) => {
    if (object.type === "text") object.fontSize = clamp(Number(event.target.value) || 16, 6, 144);
  }, false));
  bind("propFontSize", "change", pushHistory);
  bind("propColor", "input", (event) => updateSelected((object) => {
    object.color = event.target.value;
  }, false));
  bind("propColor", "change", pushHistory);
  bind("propBackground", "input", (event) => updateSelected((object) => {
    if (object.type === "text") object.background = event.target.value;
  }, false));
  bind("propBackground", "change", pushHistory);
  bind("propOpacity", "input", (event) => updateSelected((object) => {
    object.opacity = clamp(Number(event.target.value) / 100, 0.05, 1);
  }, false));
  bind("propOpacity", "change", pushHistory);
  bind("deleteObjectBtn", "click", deleteSelected);
  bind("duplicateObjectBtn", "click", duplicateSelected);
  bind("bringForwardBtn", "click", () => moveZ("front"));
  bind("sendBackwardBtn", "click", () => moveZ("back"));

  const signatureCanvas = $("signatureCanvas");
  document.querySelectorAll("[data-signature-tab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      const uploadMode = tab.dataset.signatureTab === "upload";
      $("signatureModal")?.classList.toggle("is-upload-mode", uploadMode);
      document.querySelectorAll("[data-signature-tab]").forEach((candidate) => {
        const active = candidate === tab;
        candidate.classList.toggle("is-active", active);
        candidate.setAttribute("aria-selected", String(active));
      });
    });
  });
  signatureCanvas?.addEventListener("pointerdown", startSignature);
  signatureCanvas?.addEventListener("pointermove", moveSignature);
  signatureCanvas?.addEventListener("pointerup", stopSignature);
  signatureCanvas?.addEventListener("pointercancel", stopSignature);
  signatureCanvas?.addEventListener("pointerleave", stopSignature);
  bind("clearSignature", "click", clearSignatureCanvas);
  bind("saveSignature", "click", () => void saveSignatureAndInsert());
  bind("cancelSignature", "click", () => closeModal($("signatureModal")));
  document.querySelectorAll('[data-action="cancel-signature"]').forEach((button) => {
    button.addEventListener("click", () => closeModal($("signatureModal")));
  });
  bind("uploadSignatureInput", "change", async (event) => {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (file) await uploadSignature(file);
  });

  bind("companyLogoInput", "change", async (event) => {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (file) {
      pendingProfileLogo = await fileToDataUrl(file);
      setStatus("Company logo selected. Save your profile to keep it.");
    }
  });
  bind("companySignatureInput", "change", async (event) => {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (file) {
      pendingProfileSignature = await fileToDataUrl(file);
      setStatus("Company signature selected. Save your profile to keep it.");
    }
  });
  bind("saveCompany", "click", () => void saveCompanyAndInsert());
  bind("cancelCompany", "click", () => closeModal($("companyModal")));
  document.querySelectorAll('[data-action="cancel-company"]').forEach((button) => {
    button.addEventListener("click", () => closeModal($("companyModal")));
  });

  const workspace = $("workspace") ?? document.body;
  workspace.addEventListener("wheel", handleWorkspaceWheel, { passive: false });
  workspace.addEventListener("dragover", (event) => {
    if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) {
      event.preventDefault();
      workspace.classList.add("is-dragging");
    }
  });
  workspace.addEventListener("dragleave", () => workspace.classList.remove("is-dragging"));
  workspace.addEventListener("drop", async (event) => {
    event.preventDefault();
    workspace.classList.remove("is-dragging");
    const file = [...(event.dataTransfer?.files ?? [])].find(
      (candidate) => candidate.type === "application/pdf" || /\.pdf$/i.test(candidate.name),
    );
    if (file) await loadPdfFile(file);
    else setStatus("Drop a PDF file to open it.", "warning");
  });

  document.addEventListener("click", (event) => {
    const external = event.target.closest("[data-external]");
    if (!external) return;
    const url = external.dataset.external || external.href;
    if (!url) return;
    event.preventDefault();
    openExternal(url);
  });
  document.addEventListener("keydown", handleKeyboard);
  globalThis.addEventListener("beforeunload", (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  globalThis.chrome?.webview?.addEventListener("message", handleNativeMessage);
  globalThis.addEventListener("afterprint", clearPrintJob);
}

function wireUpdateCheck(desktop) {
  const button = $("aboutCheckForUpdates");
  const release = $("aboutUpdateRelease");
  button.hidden = false;
  button.addEventListener("click", () => {
    button.disabled = true;
    release.hidden = true;
    release.removeAttribute("href");
    setUpdateStatus("Checking for updates…");
    try {
      desktop.postMessage({ type: "checkForUpdates" });
    } catch {
      showUpdateCheckResult({ status: "error" });
    }
  });
}

function wirePdfPrinter(desktop) {
  const modal = $("pdfPrinterModal");
  const refresh = () => {
    if (pdfPrinterRequest) return;
    pdfPrinterRequest = "status";
    setPdfPrinterStatus("Checking printer status…");
    updatePdfPrinterControls();
    desktop.postMessage({ type: "pdfPrinterStatus" });
  };
  $("pdfPrinterBtn").hidden = false;
  bind("pdfPrinterBtn", "click", () => {
    modal.showModal();
    refresh();
  });
  bind("pdfPrinterRefresh", "click", refresh);
  bind("pdfPrinterPreferences", "click", () => {
    setPdfPrinterStatus("Opening Windows print preferences…");
    desktop.postMessage({ type: "pdfPrinterPreferences" });
  });
  bind("pdfPrinterSaveTest", "click", () => {
    if (pdfPrinterRequest || !pdfPrinterReady) return;
    pdfPrinterRequest = "test";
    setPdfPrinterStatus("Creating test PDF…");
    updatePdfPrinterControls();
    desktop.postMessage({
      type: "pdfPrinterTest",
      paper: $("pdfPrinterPaper").value,
      landscape: $("pdfPrinterOrientation").value === "landscape",
      openAfterSaving: $("pdfPrinterOpenAfterSaving").checked,
    });
  });
  modal.addEventListener("cancel", (event) => {
    if (pdfPrinterRequest === "test") event.preventDefault();
  });
  modal.addEventListener("submit", (event) => {
    if (pdfPrinterRequest === "test") event.preventDefault();
  });
}

function handleKeyboard(event) {
  if ($("aboutModal").open || $("pdfPrinterModal").open || $("confirmModal").open) return;
  const target = event.target;
  const editing = target?.matches?.("input, textarea, [contenteditable=true]");
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLocaleLowerCase();
    if (key === "o") {
      event.preventDefault();
      if (!state.busy && !printJob) $("pdfInput")?.click();
    } else if (key === "p") {
      event.preventDefault();
      void printPdf();
    } else if (key === "f") {
      event.preventDefault();
      $("searchInput")?.focus();
      $("searchInput")?.select?.();
    } else if (!isEditing()) {
      return;
    } else if (key === "a" && !editing && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      selectFullPage();
    } else if (key === "s") {
      event.preventDefault();
      void saveEditedPdf();
    } else if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if (key === "y" || (key === "z" && event.shiftKey)) {
      event.preventDefault();
      redo();
    }
    return;
  }
  if (!isEditing() || state.busy || editing || document.querySelector("dialog[open]")) return;
  if (event.key === "Escape" && (state.region || cancelRegionGesture)) {
    setRegion(null);
    setStatus("Area selection cleared.");
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    if (state.region) deleteRegion();
    else deleteSelected();
    return;
  }
  const object = findObject();
  if (!object || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const step = event.shiftKey ? 10 : 1;
  const size = currentPageSize();
  if (event.key === "ArrowLeft") object.x -= step;
  if (event.key === "ArrowRight") object.x += step;
  if (event.key === "ArrowUp") object.y -= step;
  if (event.key === "ArrowDown") object.y += step;
  positionObject(object, object.x, object.y, size);
  renderOverlays();
  pushHistory();
}

function initialize() {
  reader = new ContinuousReader($("workspace"), $("readerPages"), {
    pageChanged: onReaderPageChanged,
    paintEdits: paintReaderEdits,
  });
  wireUi();
  showEmptyState(true);
  setMode("reader");
  updateNavigation();
  updateUndoRedoButtons();
  syncProperties();
  setStatus("Open a PDF or drop it here.");
  if (globalThis.chrome?.webview?.postMessage) {
    globalThis.chrome.webview.postMessage({ type: "ready" });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize, { once: true });
} else {
  initialize();
}

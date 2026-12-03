import { normalizeUnicode, TextLayer } from "./vendor/pdf.min.mjs";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export class ContinuousReader {
  constructor(workspace, container, handlers) {
    this.workspace = workspace;
    this.container = container;
    this.handlers = handlers;
    this.entries = [];
    this.resident = new Set();
    this.selectionRetained = new Set();
    this.wanted = new Set();
    this.visible = false;
    this.zoom = 1;
    this.rotation = 0;
    this.query = "";
    this.revision = 0;
    workspace.addEventListener("scroll", () => this.schedule(), { passive: true });
    document.addEventListener("selectionchange", () => {
      if (this.selectionRetained.size) this.schedule();
    });
    document.addEventListener("copy", (event) => {
      if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]")) return;
      if (!this.visible || !this.getSelectionRange() || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", normalizeUnicode(document.getSelection().toString()).replaceAll("\u0000", ""));
      event.preventDefault();
    }, { capture: true });
    new ResizeObserver(() => this.schedule()).observe(workspace);
  }

  async open(pdf, zoom) {
    this.hide();
    this.pdf = pdf;
    this.zoom = zoom;
    this.rotation = 0;
    this.query = "";
    this.entries = [];
    this.container.replaceChildren();
    const firstPage = await pdf.getPage(1);
    if (this.pdf !== pdf) return;
    const firstViewport = firstPage.getViewport({ scale: 1 });
    const fragment = document.createDocumentFragment();
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const frame = document.createElement("section");
      frame.className = "reader-page";
      frame.dataset.page = number;
      frame.setAttribute("aria-label", `Page ${number}`);
      const entry = { number, frame, size: firstViewport };
      this.resizePage(entry);
      this.entries.push(entry);
      fragment.append(frame);
    }
    this.container.append(fragment);
    void this.loadPageSizes(pdf);
  }

  show(pageNumber, zoom, rotation, query) {
    this.visible = true;
    this.container.hidden = false;
    this.setView(zoom, rotation);
    this.setQuery(query);
    this.jumpTo(pageNumber);
  }

  hide() {
    this.visible = false;
    this.jumpTarget = null;
    this.container.hidden = true;
    this.invalidate();
    this.wanted.clear();
  }

  jumpTo(pageNumber) {
    const entry = this.entries[pageNumber - 1];
    if (!entry) return;
    const padding = Number.parseFloat(getComputedStyle(this.container).paddingTop) || 0;
    this.workspace.scrollTop = entry.frame.offsetTop - padding;
    this.workspace.scrollLeft = 0;
    this.jumpTarget = { entry, top: this.workspace.scrollTop };
    this.schedule();
  }

  setView(zoom, rotation, pointer = null) {
    if (zoom === this.zoom && rotation === this.rotation) return;
    const anchor = this.getAnchor(pointer);
    this.zoom = zoom;
    this.rotation = rotation;
    this.invalidate();
    this.entries.forEach((entry) => this.resizePage(entry));
    this.restoreAnchor(anchor);
    this.schedule();
  }

  setQuery(query) {
    const next = query.trim().toLocaleLowerCase();
    if (next === this.query) return;
    this.query = next;
    for (const entry of this.resident) this.renderSearchHits(entry);
    this.schedule();
  }

  resizePage({ frame, size }) {
    const sideways = this.rotation % 180 !== 0;
    frame.style.width = `${(sideways ? size.height : size.width) * this.zoom}px`;
    frame.style.height = `${(sideways ? size.width : size.height) * this.zoom}px`;
  }

  async loadPageSizes(pdf) {
    for (let start = 1; start < this.entries.length; start += 12) {
      const batch = this.entries.slice(start, start + 12);
      const sizes = await Promise.allSettled(batch.map(async ({ number }) => {
        const page = await pdf.getPage(number);
        return page.getViewport({ scale: 1 });
      }));
      if (this.pdf !== pdf) return;
      const anchor = this.getAnchor();
      sizes.forEach((result, index) => {
        if (result.status !== "fulfilled") return;
        batch[index].size = result.value;
        this.resizePage(batch[index]);
      });
      this.restoreAnchor(anchor);
      this.schedule();
      await new Promise(requestAnimationFrame);
      if (this.pdf !== pdf) return;
    }
  }

  getAnchor(pointer) {
    if (!this.visible || !this.entries.length) return null;
    const pane = this.workspace.getBoundingClientRect();
    const clientX = pointer?.clientX ?? pane.left + this.workspace.clientWidth / 2;
    const clientY = pointer?.clientY ?? pane.top + this.workspace.clientHeight / 2;
    const entry = this.entryAt(this.workspace.scrollTop + clientY - pane.top);
    const bounds = entry.frame.getBoundingClientRect();
    return {
      entry, clientX, clientY,
      x: clamp((clientX - bounds.left) / bounds.width, 0, 1),
      y: clamp((clientY - bounds.top) / bounds.height, 0, 1),
    };
  }

  restoreAnchor(anchor) {
    if (!anchor) return;
    const bounds = anchor.entry.frame.getBoundingClientRect();
    this.workspace.scrollLeft += bounds.left + bounds.width * anchor.x - anchor.clientX;
    this.workspace.scrollTop += bounds.top + bounds.height * anchor.y - anchor.clientY;
  }

  entryAt(y) {
    let low = 0;
    let high = this.entries.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const { frame } = this.entries[middle];
      if (frame.offsetTop + frame.offsetHeight <= y) low = middle + 1;
      else high = middle;
    }
    return this.entries[low];
  }

  schedule() {
    if (this.scheduled || !this.visible || !this.entries.length) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      if (this.visible) this.updateViewport();
    });
  }

  updateViewport() {
    const { scrollTop, clientHeight, scrollHeight } = this.workspace;
    const atEnd = scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2;
    if (this.jumpTarget && Math.abs(scrollTop - this.jumpTarget.top) > 1) this.jumpTarget = null;
    const current = this.jumpTarget?.entry ?? (atEnd ? this.entries.at(-1) : this.entryAt(scrollTop + clientHeight * 0.3));
    if (!current) return;
    if (this.current !== current && current.frame.offsetWidth <= this.workspace.clientWidth) {
      this.workspace.scrollLeft = 0;
    }
    this.current = current;
    this.handlers.pageChanged(current.number);

    const start = this.entryAt(scrollTop - clientHeight / 2).number - 1;
    const end = this.entryAt(scrollTop + clientHeight * 1.5).number;
    const wanted = this.entries.slice(start, end);
    wanted.sort((a, b) => Math.abs(a.number - current.number) - Math.abs(b.number - current.number));
    this.wanted = new Set(wanted);
    const selection = this.getSelectionRange();
    const preservesSelection = (entry) => entry.copyLayer && selection?.intersectsNode(entry.copyLayer);
    for (const entry of this.selectionRetained) {
      if (!this.wanted.has(entry) && !preservesSelection(entry)) this.release(entry);
    }
    for (const entry of this.resident) {
      if (!this.wanted.has(entry)) this.release(entry, preservesSelection(entry));
    }
    if (this.active && !this.wanted.has(this.active.entry)) this.active.task?.cancel();
    void this.renderNext();
  }

  invalidate() {
    this.revision += 1;
    this.active?.task?.cancel();
    for (const entry of this.resident) this.release(entry);
    for (const entry of this.selectionRetained) this.release(entry);
  }

  getSelectionRange() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    if (!this.container.contains(selection.anchorNode) && !this.container.contains(selection.focusNode)) return null;
    return selection.getRangeAt(0);
  }

  release(entry, keepSelection = false) {
    if (entry.canvas) {
      entry.canvas.width = entry.canvas.height = 0;
      entry.canvas.remove();
    }
    entry.searchLayer?.remove();
    entry.canvas = null;
    entry.searchLayer = null;
    entry.viewport = null;
    this.resident.delete(entry);
    if (keepSelection) {
      this.selectionRetained.add(entry);
      return;
    }
    entry.copyTask?.cancel();
    entry.copyTask = null;
    entry.copyLayer = null;
    entry.textContent = null;
    entry.frame.replaceChildren();
    this.selectionRetained.delete(entry);
  }

  async renderNext() {
    if (this.active || !this.visible) return;
    const entry = [...this.wanted].find((candidate) => !this.resident.has(candidate));
    if (!entry) return;
    const revision = this.revision;
    const active = { entry, task: null };
    this.active = active;
    const stillWanted = () => this.visible && revision === this.revision && this.wanted.has(entry);
    try {
      const page = await this.pdf.getPage(entry.number);
      if (!stillWanted()) return;
      const base = page.getViewport({ scale: 1 });
      if (base.width !== entry.size.width || base.height !== entry.size.height) {
        const anchor = this.getAnchor();
        entry.size = base;
        this.resizePage(entry);
        this.restoreAnchor(anchor);
      }
      const viewport = page.getViewport({ scale: this.zoom, rotation: (page.rotate + this.rotation) % 360 });
      const ratio = Math.min(devicePixelRatio || 1, 2,
        8192 / Math.max(viewport.width, viewport.height),
        Math.sqrt(12_000_000 / (viewport.width * viewport.height)));
      const canvas = document.createElement("canvas");
      canvas.className = "reader-page-canvas";
      canvas.setAttribute("aria-label", `PDF page ${entry.number}`);
      canvas.width = Math.max(1, Math.ceil(viewport.width * ratio));
      canvas.height = Math.max(1, Math.ceil(viewport.height * ratio));
      const context = canvas.getContext("2d", { alpha: false });
      active.task = page.render({ canvasContext: context, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      await active.task.promise;
      if (!stillWanted()) return;
      await this.handlers.paintEdits(entry.number, page, viewport, context, ratio);
      if (!stillWanted()) return;

      entry.canvas = canvas;
      entry.viewport = viewport;
      entry.searchLayer = document.createElement("div");
      entry.searchLayer.className = "reader-text-layer";
      entry.searchLayer.setAttribute("aria-hidden", "true");
      this.selectionRetained.delete(entry);
      entry.frame.prepend(canvas, entry.searchLayer);
      this.resident.add(entry);
      if (entry.copyLayer) this.renderSearchHits(entry);
      else void this.renderCopyLayer(entry, page, viewport);
    } catch (error) {
      if (error?.name !== "RenderingCancelledException" && stillWanted()) {
        const message = document.createElement("p");
        message.className = "reader-page-error";
        message.textContent = `Could not render page ${entry.number}.`;
        entry.frame.replaceChildren(message);
        this.resident.add(entry);
        console.warn(message.textContent, error);
      }
    } finally {
      this.active = null;
      this.schedule();
    }
  }

  async renderCopyLayer(entry, page, viewport) {
    const container = document.createElement("div");
    container.className = "reader-copy-layer";
    container.style.setProperty("--total-scale-factor", viewport.scale * (viewport.userUnit ?? 1));
    entry.copyLayer = container;
    entry.frame.append(container);
    try {
      const textContent = await page.getTextContent();
      if (entry.copyLayer !== container) return;
      entry.textContent = textContent;
      const task = new TextLayer({ textContentSource: textContent, container, viewport });
      entry.copyTask = task;
      await task.render();
      if (entry.copyLayer !== container) return;
      entry.copyTask = null;
      this.renderSearchHits(entry);
    } catch (error) {
      if (entry.copyLayer === container) {
        entry.copyTask = null;
        console.warn("Could not load selectable PDF text.", error);
      }
    }
  }

  renderSearchHits(entry) {
    const { searchLayer, textContent, viewport } = entry;
    if (!searchLayer) return;
    searchLayer.replaceChildren();
    const query = this.query;
    if (!query || !textContent) return;
    for (const item of textContent.items) {
      if (!item.str?.toLocaleLowerCase().includes(query)) continue;
      const [, , a, b, x, y] = item.transform;
      const [x1, y1] = viewport.convertToViewportPoint(x, y);
      const [x2, y2] = viewport.convertToViewportPoint(x + Math.abs(item.width), y + Math.hypot(a, b));
      const hit = document.createElement("span");
      hit.className = "reader-search-hit";
      Object.assign(hit.style, {
        left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`,
        width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px`,
      });
      searchLayer.append(hit);
    }
  }
}

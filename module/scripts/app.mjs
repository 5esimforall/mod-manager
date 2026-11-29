import {
  applyPlan,
  buildCatalog,
  buildGraphView,
  countModules,
  createDraft,
  diffDraft,
  evaluateDraft,
  getState,
  isColdVaultEffective,
  MODULE_FILTERS,
  normalizeColdVault,
  planToggle,
  selectGroupedModules,
  selectModules,
  toConfiguration,
  upstreamClosure,
  validateChanges
} from "./catalog.mjs";
import {edgePath, fitViewport, layoutGraph, truncateLabel} from "./graph-layout.mjs";
import {MODULE_ID, SETTINGS} from "./constants.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const ALWAYS_VISIBLE_FILTERS = new Set(["all", "active", "inactive"]);
const FILTER_LABELS = {
  all: "Filter.All",
  active: "Filter.Active",
  inactive: "Filter.Inactive",
  pinned: "Filter.Pinned",
  issues: "Filter.Issues",
  pending: "Filter.Pending"
};

let activeApp = null;

const t = (key, data = {}) => game.i18n.format(`MODMANAGER.${key}`, data);
const l = key => game.i18n.localize(`MODMANAGER.${key}`);

function element(tag, className = "", text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = String(text);
  return node;
}

function icon(className) {
  const node = document.createElement("i");
  node.className = className;
  node.setAttribute("aria-hidden", "true");
  return node;
}

function setTextTooltip(node, text) {
  node.dataset.tooltip = text;
  // Foundry treats data-tooltip as HTML unless the plain-text value is supplied.
  node.dataset.tooltipText = text;
}

function button({action = null, label = "", iconClass = null, className = "", tooltip = null, pressed = null} = {}) {
  const node = element("button", className);
  node.type = "button";
  if (action) node.dataset.action = action;
  if (tooltip) {
    node.dataset.tooltip = tooltip;
    node.setAttribute("aria-label", tooltip);
  }
  if (pressed !== null) node.setAttribute("aria-pressed", String(pressed));
  if (iconClass) node.append(icon(iconClass));
  if (label) {
    const span = element("span", "", label);
    node.append(span);
  }
  return node;
}

function svgElement(tag, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(tag);
}

function prefersReducedMotion() {
  try {
    return Boolean(globalThis.window?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

function findInstalledModule(id) {
  const modules = globalThis.game?.modules;
  if (!modules) return null;
  if (typeof modules.get === "function") return modules.get(id) ?? null;
  if (Array.isArray(modules)) return modules.find(item => item?.id === id) ?? null;
  if (typeof modules[Symbol.iterator] === "function") {
    for (const item of modules) {
      if (item?.id === id) return item;
    }
  }
  return null;
}

function readColdVaultApi() {
  const mod = findInstalledModule("cold-fish");
  return mod?.active ? mod.api ?? null : null;
}

function readColdVaultSync() {
  try {
    return readColdVaultApi()?.getSealedModules?.() ?? null;
  } catch {
    return null;
  }
}

function coldVaultSignature(coldVault) {
  if (!coldVault || typeof coldVault !== "object") return "";
  const modules = Array.isArray(coldVault.modules) ? coldVault.modules : [];
  return JSON.stringify([
    coldVault.active !== false,
    coldVault.snapshotId ?? null,
    coldVault.contentHash ?? null,
    modules.map(item => [item.moduleId, item.packCount ?? 0, item.entryCount ?? 0])
  ]);
}

function coldVaultStatusTooltip(sealed, active) {
  const data = {packCount: sealed.packCount, entryCount: sealed.entryCount};
  return active ? t("Row.ColdVaultActive", data) : t("Row.ColdVaultSealed", data);
}

function plural(count, oneKey, otherKey, params = {}) {
  return t(count === 1 ? oneKey : otherKey, {count, ...params});
}

function listFormat(values) {
  const list = values.map(String);
  if (!list.length) return "";
  try {
    return game.i18n.getListFormatter({type: "conjunction"}).format(list);
  } catch {
    return list.join(", ");
  }
}

function compatibilityLabel(compatibility) {
  if (!compatibility) return "";
  const minimum = compatibility.minimum;
  const maximum = compatibility.maximum;
  if (minimum && maximum) return t("Range.Between", {minimum, maximum});
  if (minimum) return t("Range.Minimum", {minimum});
  if (maximum) return t("Range.Maximum", {maximum});
  if (compatibility.verified) return t("Range.Verified", {verified: compatibility.verified});
  return "";
}

function issueText(issue) {
  const params = issue.params ?? {};
  switch (issue.code) {
    case "systemUnsupported":
      return t("Issue.SystemUnsupported", {systems: listFormat(params.systems ?? [])});
    case "systemVersion":
      return t("Issue.SystemVersion", {
        system: params.system || "?",
        version: params.version || "?",
        expected: params.expected ?? params.minimum ?? "?"
      });
    case "coreIncompatible":
      return t("Issue.CoreIncompatible");
    case "missingRequirement":
      return t("Issue.MissingRequirement", {title: params.title ?? params.id ?? "?"});
    case "incompatibleRequirement":
      return t("Issue.IncompatibleRequirement", {
        title: params.title ?? params.id ?? "?",
        version: params.version ?? "?",
        range: compatibilityLabel(params) || "?"
      });
    case "inactiveRequirement":
      return t("Issue.InactiveRequirement", {title: params.title ?? params.id ?? "?"});
    case "conflictActive":
      return t("Issue.ConflictActive", {title: params.title ?? params.id ?? "?"});
    case "coldVaultActive":
      return t("Issue.ColdVaultActive", {
        packCount: params.packCount ?? 0,
        entryCount: params.entryCount ?? 0
      });
    case "mandatoryDisabled":
      return t("Issue.MandatoryDisabled");
    case "dependencyCycle":
      return t("Issue.DependencyCycle");
    case "coreUnverified":
      return t("Issue.CoreUnverified");
    case "missingSystem":
      return t("Issue.MissingSystem", {system: params.system || "?"});
    case "mandatoryModule":
      return t("Issue.MandatoryModule");
    case "requiredByMandatory":
      return t("Issue.RequiredByMandatory", {title: params.title ?? "?"});
    case "unknownModule":
      return t("Issue.UnknownModule");
    default:
      return issue.code;
  }
}

function issueWithModule(issue) {
  const message = issueText(issue);
  if (!issue.module) return message;
  return t("Issue.InModule", {module: issue.module.title, message});
}

/** Read and clamp the saved window geometry. Safe to call during option initialization. */
function readSavedPosition() {
  let saved;
  try {
    saved = game.settings.get(MODULE_ID, SETTINGS.POSITION);
  } catch {
    return null;
  }
  if (!saved || typeof saved !== "object") return null;
  const width = Number(saved.width);
  const height = Number(saved.height);
  const left = Number(saved.left);
  const top = Number(saved.top);
  if (![width, height, left, top].every(Number.isFinite) || width < 760 || height < 520) return null;
  const maxWidth = Math.max(760, window.innerWidth - 24);
  const maxHeight = Math.max(520, window.innerHeight - 24);
  return {
    width: Math.min(width, maxWidth),
    height: Math.min(height, maxHeight),
    left: Math.max(8, Math.min(left, window.innerWidth - Math.min(width, maxWidth) - 8)),
    top: Math.max(8, Math.min(top, window.innerHeight - Math.min(height, maxHeight) - 8))
  };
}

/**
 * The Mod Manager application.
 *
 * A compact dependency list and Starred shelf lead the workspace. Details and
 * the interactive dependency graph are available on demand.
 */
export class ModManagerApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "mod-manager-app",
    tag: "div",
    classes: ["mod-manager-app"],
    window: {
      title: "MODMANAGER.Title",
      icon: "fa-solid fa-diagram-project",
      resizable: true,
      minimizable: false,
      contentClasses: ["mod-manager-content"]
    },
    position: {width: 1080, height: 760}
  };

  #state = null;
  #els = null;
  #view = {scale: 1, x: 0, y: 0};
  #positions = null;
  #bounds = null;
  #layoutSignature = "";
  #drag = null;
  #suppressGraphClick = false;
  #boundKeydown = null;
  #boundColdVaultChanged = null;
  #resizeObserver = null;
  #resizeTimer = null;
  #positionTimer = null;
  #arriveTimer = null;

  /** @override */
  _initializeApplicationOptions(options) {
    options = super._initializeApplicationOptions(options);
    const saved = readSavedPosition();
    if (saved) options.position = {...options.position, ...saved};
    options.position = {
      ...options.position,
      width: Math.min(options.position?.width ?? 1080, Math.max(760, window.innerWidth - 24)),
      height: Math.min(options.position?.height ?? 760, Math.max(520, window.innerHeight - 24))
    };
    return options;
  }

  /** @override */
  _renderHTML(_context, _options) {
    if (!this.#state) this.#initState();
    const shell = this.#buildShell();
    this.#els = this.#collect(shell);
    return shell;
  }

  /** @override */
  _replaceHTML(result, content, _options) {
    content.replaceChildren(result);
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if (activeApp && activeApp !== this) {
      if (activeApp.hasUnsavedChanges()) {
        activeApp.render({force: true});
        activeApp.element?.querySelector(".mm-search input")?.focus();
        await this.close({allowUnsaved: true, animate: false});
        return;
      }
      activeApp.close({allowUnsaved: true, animate: false}).catch(error => console.warn("mod-manager | Failed to close previous manager", error));
    }
    activeApp = this;
    this.#els = this.#collect(this.element);
    this.#els.search.value = this.#state.query;
    this.#els.clear.hidden = !this.#state.query;
    this.#els.kbdHint.hidden = Boolean(this.#state.query);
    this.#attachEvents();
    this.#refreshAll();
    if (!this.#boundColdVaultChanged && globalThis.Hooks?.on) {
      this.#boundColdVaultChanged = () => {
        if (!this.rendered || !this.#state) return;
        const next = readColdVaultSync();
        if (coldVaultSignature(next) !== coldVaultSignature(this.#state.coldVault)) {
          this.#state.coldVault = next;
          this.#refreshAll();
        }
        this.#hydrateColdVault();
      };
      globalThis.Hooks.on("coldFishSnapshotChanged", this.#boundColdVaultChanged);
    }
    this.#hydrateColdVault();
    if (this.#state.selectedId) this.#scrollListTo(this.#state.selectedId, {animate: false});
    this.#observeResize();
  }

  #hydrateColdVault() {
    const state = this.#state;
    const loader = readColdVaultApi()?.loadSealedModules;
    if (!state || typeof loader !== "function") return;
    Promise.resolve(loader()).then(next => {
      if (!this.rendered || this.#state !== state) return;
      if (coldVaultSignature(next) !== coldVaultSignature(state.coldVault)) {
        state.coldVault = next ?? null;
        this.#refreshAll();
      }
    }).catch(() => {});
  }

  /** Whether the manager has draft changes that have not been saved. */
  hasUnsavedChanges() {
    return Boolean(this.#state && diffDraft(this.#state.catalog, this.#state.draft).length);
  }

  /** @override */
  async close(options = {}) {
    if (!options.allowUnsaved && this.#state && diffDraft(this.#state.catalog, this.#state.draft).length) {
      const proceed = await foundry.applications.api.DialogV2.confirm({
        modal: true,
        window: {title: l("Unsaved.Title")},
        content: `<p>${l("Unsaved.Body")}</p>`,
        yes: {label: l("Unsaved.Discard")},
        no: {label: l("Unsaved.Keep"), default: true}
      });
      if (!proceed) return this;
    }
    return super.close(options);
  }

  /** @override */
  _onPosition(position) {
    super._onPosition(position);
    const geometry = {
      left: Number(position.left),
      top: Number(position.top),
      width: Number(position.width),
      height: Number(position.height)
    };
    if (!Object.values(geometry).every(value => Number.isFinite(value))) return;
    clearTimeout(this.#positionTimer);
    this.#positionTimer = setTimeout(() => {
      game.settings.set(MODULE_ID, SETTINGS.POSITION, geometry).catch(error => {
        console.warn("mod-manager | Failed to save window position", error);
      });
    }, 350);
  }

  /** @override */
  _onClose(options) {
    super._onClose(options);
    if (this.#boundColdVaultChanged) {
      globalThis.Hooks?.off?.("coldFishSnapshotChanged", this.#boundColdVaultChanged);
      this.#boundColdVaultChanged = null;
    }
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    clearTimeout(this.#resizeTimer);
    clearTimeout(this.#positionTimer);
    clearTimeout(this.#arriveTimer);
    this.#arriveTimer = null;
    if (this.#boundKeydown) document.removeEventListener("keydown", this.#boundKeydown, true);
    this.#boundKeydown = null;
    if (activeApp === this) activeApp = null;
  }

  /* -------------------------------------------- */
  /*  State                                       */
  /* -------------------------------------------- */

  #readConfigured() {
    const value = game.settings.get("core", "moduleConfiguration");
    return value && typeof value === "object" ? {...value} : {};
  }

  #readPinned() {
    let pinned;
    try {
      pinned = game.settings.get(MODULE_ID, SETTINGS.PINNED);
    } catch {
      pinned = [];
    }
    return new Set(Array.isArray(pinned) ? pinned.filter(id => typeof id === "string") : []);
  }

  #initState() {
    const configured = this.#readConfigured();
    const catalog = buildCatalog({
      modules: game.modules,
      system: game.system,
      world: game.world,
      configured,
      locale: game.i18n.lang
    });
    const draft = createDraft(catalog);
    const pinned = this.#readPinned();
    const coldVault = readColdVaultSync();
    const coldVaultMap = isColdVaultEffective(catalog, draft) ? normalizeColdVault(coldVault) : new Map();
    const report = evaluateDraft(catalog, draft, {coldVault});
    const selection = selectModules(catalog, {draft, report, pins: pinned});
    this.#state = {
      catalog,
      draft,
      pinned,
      coldVault,
      coldVaultMap,
      report,
      counts: countModules(catalog, draft, pinned, report),
      selection,
      grouped: selectGroupedModules(catalog, {matchedIds: selection.matchedIds, draft, report, pins: pinned}),
      originalConfig: configured,
      query: "",
      filter: "all",
      viewMode: "grouped",
      collapsedGroups: new Set(),
      starredCollapsed: false,
      scope: "all",
      showIsolated: false,
      selectedId: null,
      hoveredId: null,
      graphOpen: false,
      graphGroupId: null,
      graphReturnFocus: null,
      editable: game.user.can("SETTINGS_MODIFY"),
      busy: false,
      graph: null,
      hiddenIsolated: 0
    };
    this.#view = {scale: 1, x: 0, y: 0};
    this.#positions = null;
    this.#bounds = null;
    this.#layoutSignature = "";
  }

  /* -------------------------------------------- */
  /*  Shell and event wiring                      */
  /* -------------------------------------------- */

  #buildShell() {
    const shell = element("div", "mm-shell");
    shell.innerHTML = `
      <div class="mm-toolbar">
        <label class="mm-search">
          <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
          <input type="search" autocomplete="off" spellcheck="false" placeholder="${l("Search.Placeholder")}" aria-label="${l("Search.Label")}">
          <kbd class="mm-kbd" aria-hidden="true">/</kbd>
          <button type="button" class="mm-search__clear" data-action="clear-search" aria-label="${l("Search.Clear")}" data-tooltip="${l("Search.Clear")}" hidden><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </label>
        <div class="mm-filters" role="toolbar" aria-label="${l("Filter.Label")}"></div>
        <div class="mm-toolbar__actions">
          <div class="mm-segmented" role="group" aria-label="${l("View.Label")}">
            <button type="button" class="mm-icon-button mm-segmented__btn" data-action="view-grouped" aria-pressed="true" aria-label="${l("View.Grouped")}" data-tooltip="${l("View.Grouped")}"><i class="fa-solid fa-layer-group" aria-hidden="true"></i></button>
            <button type="button" class="mm-icon-button mm-segmented__btn" data-action="view-flat" aria-pressed="false" aria-label="${l("View.Flat")}" data-tooltip="${l("View.Flat")}"><i class="fa-solid fa-list" aria-hidden="true"></i></button>
          </div>
          <button type="button" class="mm-icon-button mm-collapse-all" data-action="toggle-collapse-all" aria-label="${l("Groups.CollapseAll")}" data-tooltip="${l("Groups.CollapseAll")}"><i class="fa-solid fa-angles-up" aria-hidden="true"></i></button>
          <button type="button" class="mm-icon-button" data-action="open-graph" aria-label="${l("Graph.OpenTooltip")}" data-tooltip="${l("Graph.OpenTooltip")}"><i class="fa-solid fa-diagram-project" aria-hidden="true"></i></button>
        </div>
      </div>
      <div class="mm-workspace">
        <main class="mm-main">
          <section class="mm-starred" aria-label="${l("Pins.Title")}" hidden>
            <header class="mm-starred__head">
              <div class="mm-starred__title">
                <i class="fa-solid fa-star" aria-hidden="true"></i>
                <h3>${l("Pins.Title")}</h3>
                <span class="mm-count mm-starred__count"></span>
              </div>
              <div class="mm-starred__actions">
                <button type="button" class="mm-icon-button" data-action="open-graph-pinned" aria-label="${l("Pins.ViewGraph")}" data-tooltip="${l("Pins.ViewGraph")}"><i class="fa-solid fa-diagram-project" aria-hidden="true"></i></button>
                <button type="button" class="mm-icon-button mm-starred__toggle" data-action="toggle-starred" aria-label="${l("Pins.ToggleShelf")}" data-tooltip="${l("Pins.ToggleShelf")}" aria-expanded="true"><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button>
              </div>
            </header>
            <div class="mm-starred-grid"></div>
          </section>
          <section class="mm-catalog" aria-label="${l("List.Title")}">
            <div class="mm-groups"></div>
            <ul class="mm-list mm-list--flat" aria-label="${l("List.Title")}" hidden></ul>
            <div class="mm-list-empty" hidden></div>
          </section>
        </main>
      </div>
      <footer class="mm-footer">
        <div class="mm-footer-status" aria-live="polite"><span class="mm-status-dot"></span><span class="mm-status-text"></span></div>
        <div class="mm-footer-actions">
          <button type="button" class="mm-button mm-button--quiet" data-action="open-native">${l("Footer.Native")}</button>
          <button type="button" class="mm-button mm-button--quiet" data-action="discard">${l("Footer.Discard")}</button>
          <button type="button" class="mm-button" data-action="reload" hidden>${l("Footer.Reload")}</button>
          <button type="button" class="mm-button mm-button--primary" data-action="save">${l("Footer.Save")}</button>
        </div>
      </footer>
      <div class="mm-graph-overlay" role="dialog" aria-modal="true" aria-label="${l("Graph.Label")}" aria-hidden="true" hidden>
        <div class="mm-graph-backdrop" data-action="close-graph"></div>
        <section class="mm-graph-modal">
          <header class="mm-map-head">
            <div class="mm-map-title">
              <i class="fa-solid fa-diagram-project" aria-hidden="true"></i>
              <h3>${l("Graph.Title")}</h3>
              <span class="mm-map-stats" aria-live="polite"></span>
            </div>
            <div class="mm-map-controls" role="toolbar" aria-label="${l("Graph.Controls")}">
              <button type="button" class="mm-chip" data-action="scope-group" hidden>${l("Graph.ScopeGroup")}</button>
              <button type="button" class="mm-chip" data-action="scope-focus">${l("Graph.ScopeFocus")}</button>
              <button type="button" class="mm-chip" data-action="scope-pinned">${l("Graph.ScopePinned")}</button>
              <button type="button" class="mm-chip" data-action="scope-all">${l("Graph.ScopeAll")}</button>
              <button type="button" class="mm-chip" data-action="toggle-isolated" aria-pressed="false">${l("Graph.ShowIsolated")}</button>
              <span class="mm-toolbar-sep" aria-hidden="true"></span>
              <button type="button" class="mm-icon-button" data-action="zoom-out" aria-label="${l("Graph.ZoomOut")}" data-tooltip="${l("Graph.ZoomOut")}"><i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true"></i></button>
              <button type="button" class="mm-icon-button" data-action="zoom-in" aria-label="${l("Graph.ZoomIn")}" data-tooltip="${l("Graph.ZoomIn")}"><i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i></button>
              <button type="button" class="mm-icon-button" data-action="fit" aria-label="${l("Graph.Fit")}" data-tooltip="${l("Graph.Fit")}"><i class="fa-solid fa-expand" aria-hidden="true"></i></button>
              <button type="button" class="mm-icon-button" data-action="reflow" aria-label="${l("Graph.Reflow")}" data-tooltip="${l("Graph.Reflow")}"><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i></button>
              <span class="mm-toolbar-sep" aria-hidden="true"></span>
              <button type="button" class="mm-icon-button mm-graph-close" data-action="close-graph" aria-label="${l("Graph.Close")}" data-tooltip="${l("Graph.Close")}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
          </header>
          <div class="mm-map-canvas" tabindex="0" role="application" aria-label="${l("Graph.Label")}">
            <svg class="mm-graph" role="group" aria-label="${l("Graph.Label")}"></svg>
            <div class="mm-map-empty" hidden></div>
            <div class="mm-map-note" aria-live="polite"></div>
            <div class="mm-graph-selection" hidden></div>
          </div>
          <div class="mm-legend" aria-label="${l("Graph.Legend")}">
            <span class="mm-legend__item"><span class="mm-legend__line mm-legend__line--requires"></span>${l("Legend.Requires")}</span>
            <span class="mm-legend__item"><span class="mm-legend__line mm-legend__line--recommends"></span>${l("Legend.Recommends")}</span>
            <span class="mm-legend__item"><span class="mm-legend__line mm-legend__line--conflicts"></span>${l("Legend.Conflicts")}</span>
            <span class="mm-legend__item"><span class="mm-legend__dot mm-legend__dot--active"></span>${l("Legend.Active")}</span>
            <span class="mm-legend__item"><span class="mm-legend__dot mm-legend__dot--inactive"></span>${l("Legend.Inactive")}</span>
            <span class="mm-legend__item"><span class="mm-legend__dot mm-legend__dot--error"></span>${l("Legend.Issue")}</span>
          </div>
        </section>
      </div>
    `;
    return shell;
  }

  #collect(root) {
    const shell = root.querySelector(".mm-shell") ?? root;
    return {
      shell,
      search: shell.querySelector(".mm-search input"),
      kbdHint: shell.querySelector(".mm-kbd"),
      clear: shell.querySelector(".mm-search__clear"),
      filters: shell.querySelector(".mm-filters"),
      viewGrouped: shell.querySelector('[data-action="view-grouped"]'),
      viewFlat: shell.querySelector('[data-action="view-flat"]'),
      collapseAll: shell.querySelector('[data-action="toggle-collapse-all"]'),
      workspace: shell.querySelector(".mm-workspace"),
      main: shell.querySelector(".mm-main"),
      starred: shell.querySelector(".mm-starred"),
      starredCount: shell.querySelector(".mm-starred__count"),
      starredToggle: shell.querySelector(".mm-starred__toggle"),
      starredGrid: shell.querySelector(".mm-starred-grid"),
      catalog: shell.querySelector(".mm-catalog"),
      groups: shell.querySelector(".mm-groups"),
      flatList: shell.querySelector(".mm-list--flat"),
      listEmpty: shell.querySelector(".mm-list-empty"),
      details: shell.querySelector(".mm-details"),
      statusText: shell.querySelector(".mm-status-text"),
      statusDot: shell.querySelector(".mm-status-dot"),
      save: shell.querySelector('[data-action="save"]'),
      discard: shell.querySelector('[data-action="discard"]'),
      reload: shell.querySelector('[data-action="reload"]'),
      graphOverlay: shell.querySelector(".mm-graph-overlay"),
      mapStats: shell.querySelector(".mm-map-stats"),
      mapCanvas: shell.querySelector(".mm-map-canvas"),
      graph: shell.querySelector(".mm-graph"),
      mapEmpty: shell.querySelector(".mm-map-empty"),
      mapNote: shell.querySelector(".mm-map-note"),
      graphSelection: shell.querySelector(".mm-graph-selection")
    };
  }

  #attachEvents() {
    const els = this.#els;
    els.search.addEventListener("input", () => {
      this.#state.query = els.search.value;
      els.clear.hidden = !this.#state.query;
      els.kbdHint.hidden = Boolean(this.#state.query);
      this.#refreshResults();
    });
    els.filters.addEventListener("click", event => {
      const target = event.target.closest("[data-filter]");
      if (!target) return;
      event.preventDefault();
      this.#state.filter = target.dataset.filter;
      this.#refreshResults();
      this.#els.filters.querySelector(`[data-filter="${this.#state.filter}"]`)?.focus({preventScroll: true});
    });
    els.shell.addEventListener("change", event => {
      const input = event.target.closest('input[data-action="toggle-module"]');
      if (input) {
        const control = input.dataset.control ?? "switch";
        this.#requestToggle(input.dataset.nodeId, input.checked, control);
      }
    });
    els.shell.addEventListener("click", event => {
      if (event.defaultPrevented) return;
      const actionTarget = event.target.closest("[data-action]");
      if (actionTarget && actionTarget.dataset.action === "toggle-module") return;
      if (actionTarget) {
        const action = actionTarget.dataset.action;
        if (action === "toggle-pin") {
          event.preventDefault();
          event.stopPropagation();
          const control = actionTarget.dataset.control ?? "pin";
          this.#togglePin(actionTarget.dataset.nodeId ?? actionTarget.closest("[data-node-id]")?.dataset.nodeId, control);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        void this.#handleAction(action, actionTarget);
        return;
      }
      if (event.target.closest(".mm-row__switch, .mm-details-switch")) return;
      const node = event.target.closest("[data-node-id]");
      if (node && !els.graphOverlay.contains(node)) {
        const anchor = node.closest(".mm-row");
        this.#select(node.dataset.nodeId, {scroll: false, anchor});
      }
    });
    els.shell.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const node = event.target.closest("[data-node-id]");
      if (!node || els.graphOverlay.contains(node) || event.target.closest("button, input, select, textarea")) return;
      event.preventDefault();
      const anchor = node.closest(".mm-row");
      this.#select(node.dataset.nodeId, {scroll: false, anchor});
    });
    this.#attachGraphEvents();
    if (this.#boundKeydown) document.removeEventListener("keydown", this.#boundKeydown, true);
    this.#boundKeydown = event => this.#onDocumentKeydown(event);
    document.addEventListener("keydown", this.#boundKeydown, true);
  }

  #attachGraphEvents() {
    const canvas = this.#els.mapCanvas;
    canvas.addEventListener("wheel", event => this.#onGraphWheel(event), {passive: false});
    canvas.addEventListener("pointerdown", event => this.#onGraphPointerDown(event));
    canvas.addEventListener("pointermove", event => this.#onGraphPointerMove(event));
    canvas.addEventListener("pointerup", event => this.#onGraphPointerUp(event));
    canvas.addEventListener("pointercancel", event => this.#onGraphPointerUp(event));
    canvas.addEventListener("click", event => {
      if (event.target.closest?.(".mm-graph-selection, .mm-map-empty, button, input, label")) return;
      if (this.#suppressGraphClick) {
        this.#suppressGraphClick = false;
        return;
      }
      const node = event.target.closest("[data-node-id]");
      if (node) this.#select(node.dataset.nodeId, {scroll: false});
    });
    canvas.addEventListener("keydown", event => this.#onGraphKeyDown(event));
    canvas.addEventListener("pointerover", event => {
      const node = event.target.closest?.("[data-node-id]");
      if (!node || this.#els.graphSelection.contains(node)) return;
      if (this.#state.hoveredId !== node.dataset.nodeId) {
        this.#state.hoveredId = node.dataset.nodeId;
        this.#applyGraphHighlight();
      }
    });
    canvas.addEventListener("pointerout", event => {
      const node = event.target.closest?.("[data-node-id]");
      if (!node || this.#els.graphSelection.contains(node)) return;
      if (event.relatedTarget && node.contains(event.relatedTarget)) return;
      if (this.#state.hoveredId === node.dataset.nodeId) {
        this.#state.hoveredId = null;
        this.#applyGraphHighlight();
      }
    });
  }

  #observeResize() {
    this.#resizeObserver?.disconnect();
    if (typeof ResizeObserver === "undefined") return;
    this.#resizeObserver = new ResizeObserver(() => {
      if (!this.#state.graphOpen) return;
      clearTimeout(this.#resizeTimer);
      this.#resizeTimer = setTimeout(() => {
        if (!this.#state.graphOpen) return;
        this.#refreshGraph();
        this.#fitGraph();
      }, 120);
    });
    this.#resizeObserver.observe(this.#els.mapCanvas);
  }

  #onDocumentKeydown(event) {
    if (event.defaultPrevented) return;
    const active = document.activeElement;
    if (event.key === "Escape") {
      const targetWindow = event.target?.closest?.(".application, .app.dialog, dialog");
      if (targetWindow && targetWindow !== this.element) return;
      const {graphOpen, selectedId, query} = this.#state;
      const clearQuery = active === this.#els.search && Boolean(query);
      const closeDetails = Boolean(selectedId) && this.element?.contains(active);
      if (!graphOpen && !clearQuery && !closeDetails) return;
      // Native modal dialogs use the top layer; other Foundry dialogs use an inline z-index.
      const dialogAbove = Array.from(document.querySelectorAll("dialog[open], .app.dialog:not([hidden])")).some(dialog =>
        dialog.matches(":modal") || Number(dialog.style.zIndex) > Number(this.element.style.zIndex)
      );
      if (dialogAbove) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (graphOpen) this.#closeGraph();
      else if (clearQuery) this.#clearSearch();
      else this.#closeDetails();
      return;
    }
    if (this.#state.graphOpen) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "/" || isEditableTarget(event.target)) return;
    if (active !== document.body && !this.element?.contains(active)) return;
    event.preventDefault();
    this.#els.search.focus();
  }

  async #handleAction(action, target) {
    switch (action) {
      case "clear-search":
        this.#clearSearch();
        break;
      case "reset-filters":
        this.#resetFilters();
        break;
      case "view-grouped":
        if (this.#state.viewMode !== "grouped") {
          this.#state.viewMode = "grouped";
          this.#renderViewControls();
          this.#renderCatalog();
        }
        break;
      case "view-flat":
        if (this.#state.viewMode !== "flat") {
          this.#state.viewMode = "flat";
          this.#renderViewControls();
          this.#renderCatalog();
        }
        break;
      case "toggle-collapse-all":
        this.#toggleCollapseAll();
        break;
      case "toggle-group":
        this.#toggleGroup(target.dataset.groupId);
        break;
      case "toggle-starred":
        this.#state.starredCollapsed = !this.#state.starredCollapsed;
        this.#renderStarred();
        break;
      case "focus-group":
        this.#focusGroup(target.dataset.groupId);
        break;
      case "open-graph": {
        const {catalog, selectedId, pinned} = this.#state;
        let scope = "all";
        let targetId = selectedId;
        if (selectedId) {
          scope = catalog.entries.size > 40 ? "focus" : "all";
        } else if (catalog.entries.size > 40) {
          const focus = pickFocusEntry(catalog, pinned);
          if (focus) {
            scope = "focus";
            targetId = focus.id;
          }
        }
        this.#openGraph({scope, selectedId: targetId, groupId: null, triggerEl: target});
        break;
      }
      case "open-graph-pinned":
        this.#openGraph({scope: "pinned", groupId: null, triggerEl: target});
        break;
      case "open-graph-group": {
        const groupId = target.dataset.groupId;
        const group = this.#state.catalog.groups.find(item => item.id === groupId);
        if (!group) break;
        const targetId = group.memberIds.has(this.#state.selectedId)
          ? this.#state.selectedId
          : (group.anchorIds[0] ?? group.items[0]?.id ?? null);
        this.#openGraph({scope: "group", groupId, selectedId: targetId, triggerEl: target});
        break;
      }
      case "open-graph-module": {
        const id = target.dataset.nodeId;
        const groupId = this.#state.catalog.moduleGroupId?.get(id) ?? null;
        this.#openGraph({scope: "focus", selectedId: id, groupId, triggerEl: target});
        break;
      }
      case "close-graph":
        this.#closeGraph();
        break;
      case "scope-group":
        if (this.#state.graphGroupId) {
          this.#state.scope = "group";
          this.#refreshGraph();
          this.#renderGraphSelection();
          this.#syncGraphControls();
        }
        break;
      case "scope-all":
        this.#state.scope = "all";
        this.#refreshGraph();
        this.#renderGraphSelection();
        this.#syncGraphControls();
        break;
      case "scope-focus": {
        this.#state.scope = "focus";
        if (!this.#state.selectedId || !this.#state.catalog.entries.has(this.#state.selectedId)) {
          const focus = pickFocusEntry(this.#state.catalog, this.#state.pinned);
          if (focus) this.#state.selectedId = focus.id;
        }
        this.#refreshAll();
        break;
      }
      case "scope-pinned":
        this.#state.scope = "pinned";
        this.#refreshGraph();
        this.#renderGraphSelection();
        this.#syncGraphControls();
        break;
      case "toggle-isolated":
        this.#state.showIsolated = !this.#state.showIsolated;
        this.#refreshGraph();
        this.#syncGraphControls();
        break;
      case "zoom-in":
        this.#zoom(1.16);
        break;
      case "zoom-out":
        this.#zoom(1 / 1.16);
        break;
      case "fit":
        this.#fitGraph();
        break;
      case "reflow":
        this.#positions = null;
        this.#bounds = null;
        this.#layoutSignature = "";
        this.#refreshGraph();
        break;
      case "focus-selection":
        if (this.#state.selectedId) {
          this.#state.scope = "focus";
          this.#refreshGraph();
          this.#renderGraphSelection();
          this.#syncGraphControls();
        }
        break;
      case "locate-selection": {
        const id = this.#state.selectedId;
        this.#closeGraph();
        if (id) this.#select(id, {expandGroup: true, scroll: true, animate: true, pulse: true});
        break;
      }
      case "open-native":
        new foundry.applications.sidebar.apps.ModuleManagement().render({force: true});
        break;
      case "save":
        await this.#save();
        break;
      case "discard":
        await this.#discard();
        break;
      case "reload":
        await this.#promptReload();
        break;
      case "close-details":
        this.#closeDetails();
        break;
      case "select-module":
        this.#select(target.dataset.nodeId, {expandGroup: true, scroll: true, animate: true, pulse: true});
        break;
      default:
        break;
    }
  }

  #clearSearch() {
    this.#state.query = "";
    this.#els.search.value = "";
    this.#els.clear.hidden = true;
    this.#els.kbdHint.hidden = false;
    this.#refreshResults();
    this.#els.search.focus();
  }

  #resetFilters() {
    this.#state.filter = "all";
    this.#clearSearch();
  }

  #isFiltered() {
    return Boolean(this.#state.query.trim() || this.#state.filter !== "all");
  }

  #toggleGroup(groupId) {
    if (!groupId) return;
    if (this.#isFiltered()) return;
    if (this.#state.collapsedGroups.has(groupId)) this.#state.collapsedGroups.delete(groupId);
    else this.#state.collapsedGroups.add(groupId);
    this.#renderViewControls();
    this.#renderCatalog();
    this.#els.groups.querySelector(`[data-group-id="${CSS.escape(groupId)}"] [data-action="toggle-group"]`)?.focus({preventScroll: true});
  }

  #toggleCollapseAll() {
    if (this.#isFiltered() || this.#state.viewMode !== "grouped") return;
    const ids = this.#state.grouped.map(group => group.id);
    const allCollapsed = ids.length > 0 && ids.every(id => this.#state.collapsedGroups.has(id));
    if (allCollapsed) {
      this.#state.collapsedGroups.clear();
    } else {
      for (const id of ids) this.#state.collapsedGroups.add(id);
    }
    this.#renderViewControls();
    this.#renderCatalog();
  }

  #focusGroup(groupId) {
    if (!groupId) return;
    const needsRender = this.#state.viewMode !== "grouped" || this.#state.collapsedGroups.has(groupId);
    this.#state.viewMode = "grouped";
    this.#state.collapsedGroups.delete(groupId);
    if (needsRender) {
      this.#renderViewControls();
      this.#renderCatalog();
    }
    const card = this.#els.groups.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`);
    this.#scrollGroupIntoView(card, {animate: true});
  }

  /* -------------------------------------------- */
  /*  Refresh orchestration                       */
  /* -------------------------------------------- */

  #refreshAll() {
    const state = this.#state;
    state.coldVaultMap = isColdVaultEffective(state.catalog, state.draft)
      ? normalizeColdVault(state.coldVault)
      : new Map();
    state.report = evaluateDraft(state.catalog, state.draft, {coldVault: state.coldVault});
    state.counts = countModules(state.catalog, state.draft, state.pinned, state.report);
    state.selection = selectModules(state.catalog, {
      query: state.query,
      filter: state.filter,
      pins: state.pinned,
      draft: state.draft,
      report: state.report
    });
    state.grouped = selectGroupedModules(state.catalog, {
      matchedIds: state.selection.matchedIds,
      draft: state.draft,
      report: state.report,
      pins: state.pinned
    });
    this.#renderFilters();
    this.#renderViewControls();
    this.#renderStarred();
    this.#renderCatalog();
    this.#renderDetails();
    this.#renderFooter();
    if (state.graphOpen) {
      this.#refreshGraph();
      this.#renderGraphSelection();
      this.#syncGraphControls();
    }
  }

  #refreshResults() {
    this.#refreshAll();
  }

  #renderFilters() {
    const {counts, filter} = this.#state;
    const focusWasInside = this.#els.filters.contains(document.activeElement);
    const filters = this.#els.filters;
    filters.replaceChildren();
    for (const key of MODULE_FILTERS) {
      const count = key === "all" ? counts.total : counts[key];
      if (!count && key !== filter && !ALWAYS_VISIBLE_FILTERS.has(key)) continue;
      const node = button({
        label: l(FILTER_LABELS[key]),
        className: `mm-filter ${filter === key ? "is-active" : ""}`,
        pressed: filter === key
      });
      node.dataset.filter = key;
      node.append(element("span", "mm-filter__count", count));
      filters.append(node);
    }
    if (focusWasInside) filters.querySelector('[aria-pressed="true"]')?.focus({preventScroll: true});
  }

  #renderViewControls() {
    const grouped = this.#state.viewMode === "grouped";
    this.#els.viewGrouped.classList.toggle("is-active", grouped);
    this.#els.viewGrouped.setAttribute("aria-pressed", String(grouped));
    this.#els.viewFlat.classList.toggle("is-active", !grouped);
    this.#els.viewFlat.setAttribute("aria-pressed", String(!grouped));

    const canCollapse = grouped && !this.#isFiltered() && this.#state.grouped.length > 0;
    const collapseAll = this.#els.collapseAll;
    collapseAll.hidden = !canCollapse;
    if (canCollapse) {
      const allCollapsed = this.#state.grouped.every(group => this.#state.collapsedGroups.has(group.id));
      const label = allCollapsed ? l("Groups.ExpandAll") : l("Groups.CollapseAll");
      collapseAll.setAttribute("aria-label", label);
      collapseAll.dataset.tooltip = label;
      collapseAll.querySelector("i").className = allCollapsed ? "fa-solid fa-angles-down" : "fa-solid fa-angles-up";
    }
  }

  /* -------------------------------------------- */
  /*  Starred shelf                               */
  /* -------------------------------------------- */

  #captureZoneFocus(container, active = document.activeElement) {
    if (!active || !container?.contains(active)) return null;
    const control = active.dataset.control;
    const id = active.dataset.nodeId ?? active.closest("[data-node-id]")?.dataset.nodeId;
    const groupId = active.dataset.groupId ?? active.closest("[data-group-id]")?.dataset.groupId;
    return control ? {control, id: id ?? null, groupId: groupId ?? null} : null;
  }

  #restoreZoneFocus(container, focus) {
    if (!container || !focus || (!focus.id && !focus.groupId)) return false;
    const key = focus.id ? "node" : "group";
    const id = CSS.escape(focus.id ?? focus.groupId);
    const target = container.querySelector(`[data-${key}-id="${id}"][data-control="${CSS.escape(focus.control)}"]`);
    target?.focus({preventScroll: true});
    return Boolean(target && target === document.activeElement);
  }

  #renderStarred() {
    const {catalog, pinned, draft, report, filter, starredCollapsed, selectedId} = this.#state;
    const focus = this.#captureZoneFocus(this.#els.starred);
    const section = this.#els.starred;
    const grid = this.#els.starredGrid;
    grid.replaceChildren();

    const entries = [...pinned]
      .map(id => catalog.entries.get(id))
      .filter(Boolean)
      .sort((a, b) => a.title.localeCompare(b.title, catalog.locale));

    if (!entries.length || filter === "pinned") {
      section.hidden = true;
      return;
    }

    section.hidden = false;
    section.classList.toggle("is-collapsed", starredCollapsed);
    grid.hidden = starredCollapsed;
    this.#els.starredToggle.setAttribute("aria-expanded", String(!starredCollapsed));
    this.#els.starredToggle.querySelector("i").className = starredCollapsed ? "fa-solid fa-chevron-right" : "fa-solid fa-chevron-down";

    this.#els.starredCount.textContent = String(entries.length);

    if (starredCollapsed) return;

    const fragment = document.createDocumentFragment();
    for (const entry of entries) {
      const active = getState(draft, entry.id);
      const info = report.get(entry.id);
      const errors = info?.errorCount ?? 0;
      const warnings = info?.warningCount ?? 0;

      const card = element("article", "mm-starred-card");
      card.dataset.nodeId = entry.id;
      if (entry.id === selectedId) card.classList.add("is-selected");
      if (!active) card.classList.add("is-inactive");
      if (errors) card.classList.add("has-error");
      else if (warnings) card.classList.add("has-warning");

      const main = this.#buildModuleTitle(entry, "mm-starred-card__main", "starred-card");
      main.append(element("span", "mm-starred-card__title", entry.title));
      card.append(this.#buildModuleSwitch(entry, active, "starred-switch"), main, this.#buildModuleActions(entry.id, "starred"));
      fragment.append(card);
    }
    grid.append(fragment);
    this.#restoreZoneFocus(grid, focus);
  }

  /* -------------------------------------------- */
  /*  Grouped & Flat Catalog                      */
  /* -------------------------------------------- */

  #groupForModule(id) {
    const groupId = this.#state.catalog.moduleGroupId?.get(id);
    if (!groupId) return null;
    return this.#state.catalog.groups.find(group => group.id === groupId) ?? null;
  }

  #groupDisplayTitle(group) {
    if (!group) return "";
    if (group.kind === "libraries") return l("Groups.LibrariesTitle");
    if (group.kind === "standalone") return l("Groups.StandaloneTitle");
    return group.title;
  }

  #renderCatalog() {
    const {viewMode, selection, grouped, pinned, filter} = this.#state;
    const focus = this.#captureZoneFocus(this.#els.catalog);
    const groupsEl = this.#els.groups;
    const flatEl = this.#els.flatList;
    const emptyEl = this.#els.listEmpty;

    groupsEl.replaceChildren();
    flatEl.replaceChildren();
    emptyEl.replaceChildren();

    const matched = selection.matched;
    if (!matched.length) {
      groupsEl.hidden = true;
      flatEl.hidden = true;
      emptyEl.hidden = false;
      if (filter === "pinned" && !pinned.size) {
        emptyEl.append(
          icon("fa-regular fa-star"),
          element("p", "", l("Pins.Empty")),
          button({action: "reset-filters", label: l("List.ShowAll"), className: "mm-button mm-button--quiet"})
        );
      } else {
        emptyEl.append(
          icon("fa-solid fa-filter-circle-xmark"),
          element("p", "", l("List.Empty")),
          button({action: "reset-filters", label: l("List.ClearFilters"), className: "mm-button mm-button--quiet"})
        );
      }
      return;
    }

    emptyEl.hidden = true;
    const relations = this.#selectionRelations();
    if (viewMode === "grouped") {
      groupsEl.hidden = false;
      flatEl.hidden = true;
      const fragment = document.createDocumentFragment();
      for (const group of grouped) {
        fragment.append(this.#buildGroupCard(group, relations));
      }
      groupsEl.append(fragment);
      this.#restoreZoneFocus(groupsEl, focus);
    } else {
      groupsEl.hidden = true;
      flatEl.hidden = false;
      const fragment = document.createDocumentFragment();
      for (const entry of matched) {
        fragment.append(this.#buildRow(entry, {relations}));
      }
      flatEl.append(fragment);
      this.#restoreZoneFocus(flatEl, focus);
    }
  }

  #buildGroupCard(group, relations) {
    const {catalog, collapsedGroups} = this.#state;
    const isFiltered = this.#isFiltered();
    const isCollapsed = !isFiltered && collapsedGroups.has(group.id);
    const title = this.#groupDisplayTitle(group);
    const {activeCount, totalCount, pinnedCount, errorCount, modifiedCount} = group.stats;
    const ratioLabel = t("Groups.RatioTooltip", {active: activeCount, total: totalCount});

    const section = element("section", `mm-group mm-group--${group.kind}${isCollapsed ? " is-collapsed" : ""}`);
    section.dataset.groupId = group.id;

    const head = element("header", "mm-group__head");
    const toggle = element("button", "mm-group__toggle");
    toggle.type = "button";
    toggle.dataset.action = "toggle-group";
    toggle.dataset.groupId = group.id;
    toggle.dataset.control = "group-toggle";
    toggle.setAttribute("aria-expanded", String(!isCollapsed));
    toggle.setAttribute("aria-label", t("Groups.Toggle", {title}));
    const summary = [ratioLabel];
    if (group.externalDeps.length) {
      const names = group.externalDeps.map(id => catalog.entries.get(id)?.title ?? id);
      summary.push(t("Groups.ExternalDeps", {list: listFormat(names)}));
    }
    if (group.externalReferenceCount) {
      summary.push(t("Groups.UsedAcrossGroups", {count: group.externalReferenceCount}));
    }

    toggle.append(icon(isCollapsed ? "fa-solid fa-chevron-right mm-group__chevron" : "fa-solid fa-chevron-down mm-group__chevron"));

    const kindIconClass = group.kind === "ecosystem"
      ? "fa-solid fa-cubes"
      : group.kind === "library"
        ? "fa-solid fa-box-archive"
        : group.kind === "libraries"
          ? "fa-solid fa-layer-group"
          : "fa-solid fa-cube";
    toggle.append(icon(`${kindIconClass} mm-group__icon`));

    const titleWrap = element("span", "mm-group__heading");
    titleWrap.append(element("span", "mm-group__title", title));

    if (isCollapsed && pinnedCount > 0) {
      const pinPill = element("span", "mm-group__pill mm-group__pill--pinned");
      pinPill.append(icon("fa-solid fa-star"), element("span", "", pinnedCount));
      titleWrap.append(pinPill);
      summary.push(t("Groups.Starred", {count: pinnedCount}));
    }
    if (errorCount > 0) {
      const errPill = element("span", "mm-group__pill mm-group__pill--error");
      errPill.append(icon("fa-solid fa-triangle-exclamation"), element("span", "", errorCount));
      titleWrap.append(errPill);
      summary.push(t("Groups.Errors", {count: errorCount}));
    }
    if (modifiedCount > 0) {
      const changed = element("span", "mm-group__pill mm-group__pill--modified");
      changed.append(icon("fa-solid fa-pen"), element("span", "", modifiedCount));
      titleWrap.append(changed);
      summary.push(t("Groups.Modified", {count: modifiedCount}));
    }

    setTextTooltip(toggle, [title, ...summary].join(" · "));
    toggle.setAttribute("aria-description", summary.join(" · "));
    toggle.append(titleWrap);
    head.append(toggle);

    const headRight = element("div", "mm-group__right");
    const ratio = element("span", "mm-group__ratio", `${activeCount}/${totalCount}`);
    ratio.dataset.tooltip = ratioLabel;
    headRight.append(ratio);

    if (group.kind !== "standalone") {
      const graphBtn = button({
        action: "open-graph-group",
        iconClass: "fa-solid fa-diagram-project",
        className: "mm-icon-button mm-group__graph",
        tooltip: l("Groups.OpenGraph")
      });
      graphBtn.dataset.groupId = group.id;
      graphBtn.dataset.control = "group-graph";
      headRight.append(graphBtn);
    }
    head.append(headRight);
    section.append(head);

    const list = element("ul", "mm-list mm-group__list");
    list.hidden = isCollapsed;
    if (!isCollapsed) {
      const fragment = document.createDocumentFragment();
      for (const item of group.items) {
        if (!item.entry) continue;
        fragment.append(this.#buildRow(item.entry, {item, relations}));
      }
      list.append(fragment);
    }
    section.append(list);
    return section;
  }

  #buildRow(entry, {item = null, relations = null} = {}) {
    const {catalog, draft, selectedId} = this.#state;
    const active = getState(draft, entry.id);

    const row = element("li", "mm-row");
    row.dataset.nodeId = entry.id;
    row.dataset.depth = String(item?.effectiveDepth ?? 0);
    if (item?.hasDisplayedChildren) row.classList.add("has-children");
    if (!active) row.classList.add("is-inactive");
    if (entry.id === selectedId) row.classList.add("is-selected");
    else if (relations && relations.groupId === catalog.moduleGroupId.get(entry.id)) {
      if (relations.upstream.has(entry.id)) row.classList.add("is-upstream");
      if (relations.downstream.has(entry.id)) row.classList.add("is-downstream");
    }

    const name = element("div", "mm-row__name");
    if (item) {
      const tree = element("span", "mm-tree");
      tree.setAttribute("aria-hidden", "true");
      for (const guide of item.treeGuides) {
        tree.append(element("span", `mm-tree__seg mm-tree__seg--${guide}`));
      }
      name.append(tree);
    }

    const main = this.#buildModuleTitle(entry, "mm-row__main", "row");
    if (item?.parentHidden) {
      const parentTitle = catalog.entries.get(item.parentId)?.title ?? item.parentId;
      const breadcrumb = element("span", "mm-row__breadcrumb");
      breadcrumb.setAttribute("aria-hidden", "true");
      breadcrumb.append(element("span", "mm-row__parent", parentTitle), element("span", "", "›"));
      main.setAttribute("aria-description", t("Row.ParentHidden", {title: parentTitle}));
      main.append(breadcrumb);
    }
    const title = element("span", "mm-row__title");
    this.#appendHighlighted(title, entry.title, this.#queryTokens());
    main.append(title);
    name.append(main);

    row.append(
      this.#buildModuleSwitch(entry, active, "switch"),
      name,
      this.#buildRowStatus(entry, active),
      this.#buildModuleActions(entry.id, "row")
    );
    return row;
  }

  #buildModuleSwitch(entry, active, control) {
    const {editable, busy} = this.#state;
    const switchLabel = element("label", "mm-row__switch");
    const input = element("input");
    input.type = "checkbox";
    input.checked = active;
    input.dataset.action = "toggle-module";
    input.dataset.nodeId = entry.id;
    input.dataset.control = control;
    input.disabled = !editable || busy || entry.mandatory || (!active && (!entry.systemSupported || entry.coreIncompatible));
    input.setAttribute("aria-label", active ? t("Row.DisableTitle", {title: entry.title}) : t("Row.EnableTitle", {title: entry.title}));
    switchLabel.title = active ? l("Row.Disable") : l("Row.Enable");
    if (entry.mandatory) switchLabel.title = l("Row.Required");
    else if (!editable) switchLabel.title = l("Row.ReadOnly");
    else if (input.disabled && !busy) switchLabel.title = this.#firstBlockingIssue(entry);
    switchLabel.append(input, element("span", "mm-row__switch-track"));
    return switchLabel;
  }

  #buildModuleTitle(entry, className, control) {
    const main = element("button", className);
    main.type = "button";
    main.dataset.nodeId = entry.id;
    main.dataset.control = control;
    main.setAttribute("aria-label", t("Row.Open", {title: entry.title}));
    main.setAttribute("aria-current", String(entry.id === this.#state.selectedId));
    setTextTooltip(main, [entry.id, versionLabel(entry.version)].filter(Boolean).join(" · "));
    return main;
  }

  #buildRowStatus(entry, active) {
    const status = element("span", "mm-row__statuses");
    const info = this.#state.report.get(entry.id);
    if (entry.mandatory) status.append(this.#statusIcon("required", l("Row.Required"), "fa-solid fa-lock"));
    if (active !== entry.configured) {
      status.append(this.#statusIcon("unsaved", active ? l("Row.UnsavedEnable") : l("Row.UnsavedDisable"), "fa-solid fa-pen"));
    } else if (entry.configured !== entry.active) {
      status.append(this.#statusIcon("pending", l("Row.PendingReload"), "fa-solid fa-clock"));
    }
    const error = info?.issues.find(issue => issue.severity === "error");
    if (error) {
      const message = issueText(error);
      const label = info.errorCount > 1 ? t("Row.MoreErrors", {message, count: info.errorCount}) : message;
      status.append(this.#statusIcon("error", label, "fa-solid fa-triangle-exclamation"));
    }
    const sealed = this.#state.coldVaultMap?.get(entry.id) ?? null;
    if (sealed) {
      status.append(this.#statusIcon("cold-vault", coldVaultStatusTooltip(sealed, active), "fa-solid fa-snowflake"));
    }
    const warning = info?.issues.find(issue => issue.severity === "warning");
    if (warning) status.append(this.#statusIcon("warning", issueText(warning)));
    return status;
  }

  #statusIcon(kind, label, iconClass = null) {
    const status = element("span", `mm-row__status mm-row__status--${kind}`);
    status.setAttribute("role", "img");
    status.setAttribute("aria-label", label);
    setTextTooltip(status, label);
    if (iconClass) status.append(icon(iconClass));
    return status;
  }

  #buildModuleActions(id, context) {
    const starred = context === "starred";
    const pinned = this.#state.pinned.has(id);
    const pin = button({
      action: "toggle-pin",
      iconClass: pinned ? "fa-solid fa-star" : "fa-regular fa-star",
      className: pinned ? "mm-row__pin is-pinned" : "mm-row__pin",
      tooltip: pinned ? l("Pins.Unpin") : l("Pins.Pin"),
      pressed: pinned
    });
    pin.dataset.nodeId = id;
    pin.dataset.control = starred ? "starred-pin" : "pin";
    const graph = button({
      action: "open-graph-module",
      iconClass: "fa-solid fa-diagram-project",
      className: "mm-icon-button mm-row__graph",
      tooltip: l("Graph.InspectModule")
    });
    graph.dataset.nodeId = id;
    graph.dataset.control = `${context}-graph`;
    const actions = element("span", "mm-row__actions");
    actions.append(pin, graph);
    return actions;
  }

  #badge(kind, iconClass, label) {
    const badge = element("span", `mm-badge mm-badge--${kind}`, label);
    badge.prepend(icon(iconClass));
    return badge;
  }

  #appendHighlighted(container, text, tokens) {
    if (!tokens.length) {
      container.textContent = text;
      return;
    }
    const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
    const ranges = [];
    for (const token of tokens) {
      let start = 0;
      while (token && start < normalized.length) {
        const index = normalized.indexOf(token, start);
        if (index < 0) break;
        ranges.push([index, index + token.length]);
        start = index + token.length;
      }
    }
    if (!ranges.length) {
      container.textContent = text;
      return;
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([...range]);
    }
    let cursor = 0;
    for (const [start, end] of merged) {
      if (start > cursor) container.append(document.createTextNode(text.slice(cursor, start)));
      container.append(element("mark", "", text.slice(start, end)));
      cursor = end;
    }
    if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)));
  }

  #queryTokens() {
    const normalized = String(this.#state.query ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/\s+/g, " ").trim();
    return normalized ? normalized.split(" ").filter(Boolean) : [];
  }

  #selectionRelations() {
    const {catalog, selectedId} = this.#state;
    const selectedEntry = catalog.entries.get(selectedId);
    if (!selectedEntry) return null;
    return {
      groupId: catalog.moduleGroupId.get(selectedId),
      upstream: new Set(selectedEntry.requires.filter(relation => relation.installed).map(relation => relation.id)),
      downstream: catalog.dependents.get(selectedId)
    };
  }

  #syncSelection() {
    const {catalog, selectedId} = this.#state;
    const relations = this.#selectionRelations();
    for (const card of this.#els.starredGrid.querySelectorAll(".mm-starred-card")) {
      const id = card.dataset.nodeId;
      const isSelected = Boolean(id && id === selectedId);
      card.classList.toggle("is-selected", isSelected);
      card.querySelector(".mm-starred-card__main")?.setAttribute("aria-current", String(isSelected));
    }
    for (const row of this.#els.catalog.querySelectorAll(".mm-row")) {
      const id = row.dataset.nodeId;
      const isSelected = Boolean(id && id === selectedId);
      const sameGroup = Boolean(!isSelected && id && relations && relations.groupId === catalog.moduleGroupId.get(id));
      row.classList.toggle("is-selected", isSelected);
      row.classList.toggle("is-upstream", Boolean(sameGroup && relations?.upstream.has(id)));
      row.classList.toggle("is-downstream", Boolean(sameGroup && relations?.downstream.has(id)));
      row.querySelector(".mm-row__main")?.setAttribute("aria-current", String(isSelected));
    }
  }

  #scrollListTo(id, {animate = true, pulse = false} = {}) {
    const row = this.#els.catalog.querySelector(`.mm-row[data-node-id="${CSS.escape(id)}"]`);
    const main = this.#els.main;
    if (!row || !main) return false;
    const mainRect = main.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (mainRect.height > 0 && rowRect.height > 0) {
      const fullyVisible = rowRect.top >= mainRect.top - 1 && rowRect.bottom <= mainRect.bottom + 1;
      if (!fullyVisible) {
        const rowTopInContent = main.scrollTop + (rowRect.top - mainRect.top);
        const targetTop = rowTopInContent - (main.clientHeight - rowRect.height) / 2;
        const maxScroll = Math.max(0, main.scrollHeight - main.clientHeight);
        const clampedTop = Math.max(0, Math.min(maxScroll, Math.round(targetTop)));
        const behavior = animate && !prefersReducedMotion() ? "smooth" : "auto";
        if (typeof main.scrollTo === "function") main.scrollTo({top: clampedTop, behavior});
        else main.scrollTop = clampedTop;
      }
    }
    if (pulse) this.#pulseRow(row);
    return true;
  }

  #scrollGroupIntoView(card, {animate = true} = {}) {
    const main = this.#els.main;
    if (!card || !main) return;
    const mainRect = main.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    if (mainRect.height <= 0 || cardRect.height <= 0) return;
    let visible;
    if (cardRect.height <= mainRect.height) {
      visible = cardRect.top >= mainRect.top - 1 && cardRect.bottom <= mainRect.bottom + 1;
    } else {
      const head = card.querySelector(".mm-group__head") ?? card;
      const headRect = head.getBoundingClientRect();
      visible = headRect.top >= mainRect.top - 1 && headRect.bottom <= mainRect.bottom + 1;
    }
    if (visible) return;
    const cardTopInContent = main.scrollTop + (cardRect.top - mainRect.top);
    const targetTop = cardTopInContent - 10;
    const maxScroll = Math.max(0, main.scrollHeight - main.clientHeight);
    const clampedTop = Math.max(0, Math.min(maxScroll, Math.round(targetTop)));
    const behavior = animate && !prefersReducedMotion() ? "smooth" : "auto";
    if (typeof main.scrollTo === "function") main.scrollTo({top: clampedTop, behavior});
    else main.scrollTop = clampedTop;
  }

  #pulseRow(row) {
    if (!row || prefersReducedMotion()) return;
    clearTimeout(this.#arriveTimer);
    this.#arriveTimer = null;
    for (const active of this.#els.catalog.querySelectorAll(".mm-row.is-arriving")) {
      active.classList.remove("is-arriving");
    }
    void row.offsetWidth;
    row.classList.add("is-arriving");
    this.#arriveTimer = setTimeout(() => {
      row.classList.remove("is-arriving");
      this.#arriveTimer = null;
    }, 520);
  }

  #findCatalogViewportAnchor() {
    const main = this.#els.main;
    if (!main || main.scrollTop <= 0) return null;
    const mainRect = main.getBoundingClientRect();
    if (mainRect.height <= 0) return null;
    for (const row of this.#els.catalog.querySelectorAll(".mm-row")) {
      const rect = row.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > mainRect.top) return row;
    }
    return null;
  }

  #select(id, {expandGroup = false, scroll = false, animate = true, pulse = false, anchor = null} = {}) {
    const prevSelectedId = this.#state.selectedId;
    let expanded = false;
    if (expandGroup && id) {
      const groupId = this.#state.catalog.moduleGroupId?.get(id);
      if (groupId) expanded = this.#state.collapsedGroups.delete(groupId);
    }
    const changed = id !== prevSelectedId;
    if (!changed && !expanded && !scroll) return;

    const detailsLayoutChanging = Boolean(prevSelectedId) !== Boolean(id);
    const compensationAnchor = !scroll && !expanded && detailsLayoutChanging && anchor?.isConnected ? anchor : null;
    const beforeTop = compensationAnchor ? compensationAnchor.getBoundingClientRect().top : null;

    this.#state.selectedId = id;
    if (expanded) {
      this.#renderViewControls();
      this.#renderCatalog();
    }
    this.#syncSelection();
    if (changed || (id && !this.#els.details)) {
      this.#renderDetails();
      if (changed && this.#els.details) this.#els.details.scrollTop = 0;
    }

    if (compensationAnchor && compensationAnchor.isConnected && beforeTop !== null && this.#els.main) {
      const afterTop = compensationAnchor.getBoundingClientRect().top;
      const delta = afterTop - beforeTop;
      if (Math.abs(delta) >= 0.5) {
        this.#els.main.scrollTop = Math.max(0, this.#els.main.scrollTop + delta);
      }
    }

    if (this.#state.graphOpen) {
      if (this.#state.scope === "focus") this.#refreshGraph();
      else this.#applyGraphHighlight();
      this.#renderGraphSelection();
    }
    if (id && scroll) this.#scrollListTo(id, {animate, pulse});
  }

  /* -------------------------------------------- */
  /*  On-demand Dependency Graph Modal            */
  /* -------------------------------------------- */

  #openGraph({scope = null, selectedId = undefined, groupId = undefined, triggerEl = null} = {}) {
    const trigger = triggerEl ?? document.activeElement;
    this.#state.graphReturnFocus = {
      trigger,
      replacement: this.#captureZoneFocus(this.#els.shell, trigger)
    };
    if (groupId !== undefined) this.#state.graphGroupId = groupId;
    if (selectedId !== undefined) this.#state.selectedId = selectedId;
    if (scope) this.#state.scope = scope;
    this.#state.graphOpen = true;
    this.#els.graphOverlay.hidden = false;
    this.#els.graphOverlay.setAttribute("aria-hidden", "false");
    this.#renderStarred();
    this.#renderCatalog();
    this.#renderDetails();
    this.#syncGraphControls();
    this.#refreshGraph();
    this.#renderGraphSelection();
    this.#els.mapCanvas?.focus({preventScroll: true});
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!this.rendered || !this.#state.graphOpen) return;
        this.#refreshGraph();
        this.#fitGraph();
      });
    }
  }

  #closeGraph() {
    if (!this.#state.graphOpen) return;
    this.#state.graphOpen = false;
    this.#drag = null;
    this.#els.graphOverlay.hidden = true;
    this.#els.graphOverlay.setAttribute("aria-hidden", "true");
    const {trigger, replacement} = this.#state.graphReturnFocus;
    this.#state.graphReturnFocus = null;
    if (trigger?.isConnected) {
      trigger.focus?.({preventScroll: true});
      if (document.activeElement === trigger && this.#els.shell.contains(trigger)) return;
    }
    if (!this.#restoreZoneFocus(this.#els.shell, replacement)) this.#els.search.focus({preventScroll: true});
  }

  #refreshGraph() {
    const state = this.#state;
    if (!state.graphOpen) return;

    const group = state.graphGroupId
      ? state.catalog.groups.find(item => item.id === state.graphGroupId)
      : null;
    const graph = buildGraphView(state.catalog, {
      matchedIds: state.selection.matchedIds,
      pins: state.pinned,
      scope: state.scope,
      selectedId: state.selectedId,
      groupIds: group?.memberIds ?? null,
      showIsolated: state.showIsolated,
      includeContext: true,
      query: state.query,
      filter: state.filter
    });
    for (const node of graph.nodes) {
      if (node.missing) continue;
      const info = state.report.get(node.id);
      node.hasIssues = info?.hasIssues ?? node.hasIssues;
      node.issueCount = info?.issues?.length ?? 0;
    }
    state.graph = graph;
    const canvas = this.#canvasSize();
    const aspectRatio = Math.max(0.8, Math.min(2.2, canvas.width / Math.max(1, canvas.height)));
    const signature = [
      state.scope,
      state.graphGroupId ?? "",
      state.showIsolated,
      aspectRatio.toFixed(2),
      graph.nodes.map(node => node.id).sort().join("|"),
      graph.edges.map(edge => `${edge.kind}:${edge.from}:${edge.to}`).sort().join("|")
    ].join(";");
    if (!graph.nodes.length) {
      this.#positions = new Map();
      this.#bounds = null;
      this.#layoutSignature = signature;
    } else if (signature !== this.#layoutSignature) {
      this.#layoutSignature = signature;
      const layout = layoutGraph(graph.nodes, graph.edges, {aspectRatio});
      this.#positions = layout.positions;
      this.#bounds = layout.bounds;
      this.#view = fitViewport(layout.bounds, this.#canvasSize());
    }
    const focused = document.activeElement?.dataset?.nodeId ?? document.activeElement?.closest?.("[data-node-id]")?.dataset.nodeId;
    this.#els.graph.replaceChildren();
    this.#els.mapStats.textContent = graph.nodes.length
      ? plural(graph.stats.nodes, "Graph.StatsOne", "Graph.Stats", {nodes: graph.stats.nodes, edges: graph.stats.edges})
      : "";
    this.#renderGraphNote(graph, group);
    this.#renderGraphEmpty(graph);
    if (!graph.nodes.length) {
      this.#els.mapEmpty.hidden = false;
      this.#els.viewport = null;
      return;
    }
    this.#els.mapEmpty.hidden = true;
    const defs = svgElement("defs");
    for (const [id, colorClass] of [["requires", "mm-arrow--requires"], ["recommends", "mm-arrow--recommends"]]) {
      const marker = svgElement("marker", {
        id: `mm-arrow-${id}`,
        viewBox: "0 0 10 10",
        refX: "9",
        refY: "5",
        markerWidth: "7",
        markerHeight: "7",
        orient: "auto-start-reverse",
        class: colorClass
      });
      const path = svgElement("path", {d: "M 0 0 L 10 5 L 0 10 z"});
      path.setAttribute("fill", "currentColor");
      marker.append(path);
      defs.append(marker);
    }
    const viewport = svgElement("g", {class: "mm-graph__viewport"});
    this.#els.viewport = viewport;
    const edgeLayer = svgElement("g", {class: "mm-graph__edges"});
    const nodeLayer = svgElement("g", {class: "mm-graph__nodes"});
    for (const edge of graph.edges) {
      const from = this.#positions.get(edge.from);
      const to = this.#positions.get(edge.to);
      if (!from || !to) continue;
      const path = svgElement("path", {
        d: edgePath(from, to, edge.kind),
        class: `mm-edge mm-edge--${edge.kind}${edge.missing ? " is-missing" : ""}`,
        "data-from": edge.from,
        "data-to": edge.to,
        "data-kind": edge.kind
      });
      if (edge.kind === "requires") path.setAttribute("marker-end", "url(#mm-arrow-requires)");
      else if (edge.kind === "recommends") path.setAttribute("marker-end", "url(#mm-arrow-recommends)");
      edgeLayer.append(path);
    }
    for (const node of graph.nodes) {
      const position = this.#positions.get(node.id);
      if (!position) continue;
      nodeLayer.append(this.#buildGraphNode(node, position));
    }
    viewport.append(edgeLayer, nodeLayer);
    this.#els.graph.append(defs, viewport);
    this.#applyView();
    this.#applyGraphHighlight();
    if (focused && this.#els.graph.contains(document.activeElement)) {
      this.#els.graph.querySelector(`[data-node-id="${CSS.escape(focused)}"]`)?.focus({preventScroll: true});
    }
  }

  #buildGraphNode(node, position) {
    const state = this.#state;
    const active = node.missing ? false : getState(state.draft, node.id);
    const info = state.report.get(node.id);
    const pending = !node.missing && active !== node.active;
    const pinnedNode = state.pinned.has(node.id);
    const errorCount = info?.issues?.filter(issue => issue.severity === "error").length ?? 0;
    const warningCount = info?.issues?.filter(issue => issue.severity === "warning").length ?? 0;
    const classes = ["mm-node"];
    if (node.missing) classes.push("is-missing");
    else if (active) classes.push("is-active");
    else classes.push("is-inactive");
    if (pending) classes.push("is-pending");
    if (node.matched) classes.push("is-matched");
    if (node.context) classes.push("is-context");
    if (node.id === state.selectedId) classes.push("is-selected");
    if (pinnedNode) classes.push("is-pinned");
    if (node.mandatory) classes.push("is-required");
    if (errorCount) classes.push("has-error");
    else if (warningCount) classes.push("has-warning");
    const group = svgElement("g", {
      class: classes.join(" "),
      "data-node-id": node.id,
      tabindex: "0",
      focusable: "true",
      role: "button",
      "aria-label": this.#nodeAriaLabel(node, active)
    });
    group.setAttribute("transform", `translate(${position.x.toFixed(2)} ${position.y.toFixed(2)})`);
    const rect = svgElement("rect", {
      x: -position.width / 2,
      y: -position.height / 2,
      width: position.width,
      height: position.height,
      rx: 9
    });
    group.append(rect);
    const glyph = node.missing ? "?" : errorCount ? "!" : active ? "✓" : "○";
    const glyphNode = svgElement("text", {class: "mm-node__glyph", x: -position.width / 2 + 13, y: 1});
    glyphNode.textContent = glyph;
    group.append(glyphNode);
    const label = svgElement("text", {class: "mm-node__title", x: -position.width / 2 + 27, y: 1});
    label.textContent = truncateLabel(node.title ?? node.id);
    group.append(label);
    if (pinnedNode) {
      const star = svgElement("text", {class: "mm-node__star", x: position.width / 2 - 12, y: 1, "text-anchor": "middle"});
      star.textContent = "★";
      group.append(star);
    }
    const title = svgElement("title");
    title.textContent = this.#nodeTitle(node, active);
    group.append(title);
    return group;
  }

  #nodeAriaLabel(node, active) {
    if (node.missing) return t("Graph.MissingNode", {title: node.title});
    const state = active ? l("State.Active") : l("State.Inactive");
    return t("Graph.NodeLabel", {
      title: node.title,
      state,
      requires: node.requires.length,
      dependents: catalogDependents(this.#state.catalog, node.id)
    });
  }

  #nodeTitle(node, active) {
    if (node.missing) return t("Graph.MissingNode", {title: node.title});
    const parts = [`${node.title} · ${versionLabel(node.version)}`, active ? l("State.Active") : l("State.Inactive")];
    if (node.requires.length) parts.push(t("Graph.RequiresCount", {count: node.requires.length}));
    const dependents = catalogDependents(this.#state.catalog, node.id);
    if (dependents) parts.push(plural(dependents, "Graph.DependentsCountOne", "Graph.DependentsCount"));
    return parts.join(" · ");
  }

  #renderGraphNote(graph, group = null) {
    const note = this.#els.mapNote;
    note.replaceChildren();
    if (graph.hiddenIsolated > 0) {
      note.append(element("span", "", t("Graph.HiddenIsolated", {count: graph.hiddenIsolated})));
      note.append(button({action: "toggle-isolated", label: l("Graph.Show"), className: "mm-inline-action"}));
    }
    if (graph.contextIds.size) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", t("Graph.Context", {count: graph.contextIds.size})));
    }
    if (this.#state.scope === "group" && group) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", t("Graph.ScopeGroupNote", {title: this.#groupDisplayTitle(group)})));
    } else if (this.#state.scope === "pinned") {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", l("Graph.ScopePinnedNote")));
    } else if (this.#state.scope === "focus" && this.#state.selectedId) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", t("Graph.FocusNote", {title: this.#state.catalog.entries.get(this.#state.selectedId)?.title ?? this.#state.selectedId})));
    }
    if (this.#state.scope === "all" && graph.nodes.length > 45) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", l("Graph.DenseHint")));
    }
  }

  #renderGraphEmpty(graph) {
    const empty = this.#els.mapEmpty;
    empty.replaceChildren();
    if (graph.nodes.length) return;
    empty.hidden = false;
    empty.append(icon("fa-solid fa-diagram-project"));
    if (this.#state.scope === "focus" && !this.#state.catalog.entries.has(this.#state.selectedId)) {
      empty.append(element("p", "", l("Graph.NoFocus")));
      empty.append(button({action: "scope-all", label: l("Graph.ScopeAll"), className: "mm-button mm-button--quiet"}));
    } else if (this.#state.scope === "pinned" && !this.#state.pinned.size) {
      empty.append(element("p", "", l("Graph.NoPins")));
      empty.append(button({action: "scope-all", label: l("Graph.ScopeAll"), className: "mm-button mm-button--quiet"}));
    } else {
      empty.append(element("p", "", l("Graph.Empty")));
      empty.append(button({action: "scope-all", label: l("Graph.ScopeAll"), className: "mm-button mm-button--quiet"}));
    }
  }

  #renderGraphSelection() {
    const box = this.#els.graphSelection;
    const focus = this.#captureZoneFocus(box);
    box.replaceChildren();
    const {graphOpen, selectedId, catalog, draft, pinned, editable, busy, scope} = this.#state;
    if (!graphOpen || !selectedId) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const entry = catalog.entries.get(selectedId);
    if (!entry) {
      box.append(
        element("span", "mm-state-dot is-missing"),
        element("strong", "mm-graph-selection__title", selectedId),
        element("span", "mm-graph-selection__meta", l("Relation.Missing"))
      );
      return;
    }
    const active = getState(draft, entry.id);
    const isPinned = pinned.has(entry.id);

    const switchLabel = element("label", "mm-row__switch");
    const input = element("input");
    input.type = "checkbox";
    input.checked = active;
    input.dataset.action = "toggle-module";
    input.dataset.nodeId = entry.id;
    input.dataset.control = "graph-switch";
    input.disabled = !editable || busy || entry.mandatory || (!active && (!entry.systemSupported || entry.coreIncompatible));
    input.setAttribute("aria-label", active ? t("Row.DisableTitle", {title: entry.title}) : t("Row.EnableTitle", {title: entry.title}));
    switchLabel.append(input, element("span", "mm-row__switch-track"));

    const titleWrap = element("div", "mm-graph-selection__info");
    const selMeta = [versionLabel(entry.version), active ? l("State.Active") : l("State.Inactive")].filter(Boolean).join(" · ");
    titleWrap.append(
      element("strong", "mm-graph-selection__title", entry.title),
      element("span", "mm-graph-selection__meta", selMeta)
    );

    const pin = button({
      action: "toggle-pin",
      iconClass: isPinned ? "fa-solid fa-star" : "fa-regular fa-star",
      className: `mm-row__pin ${isPinned ? "is-pinned" : ""}`,
      tooltip: isPinned ? l("Pins.Unpin") : l("Pins.Pin"),
      pressed: isPinned
    });
    pin.dataset.nodeId = entry.id;
    pin.dataset.control = "graph-pin";

    box.append(switchLabel, titleWrap, pin);
    if (scope !== "focus") {
      const focusBtn = button({
        action: "focus-selection",
        label: l("Graph.FocusSelection"),
        className: "mm-chip"
      });
      focusBtn.dataset.control = "graph-focus";
      box.append(focusBtn);
    }
    const locateBtn = button({
      action: "locate-selection",
      label: l("Graph.LocateSelection"),
      className: "mm-chip mm-chip--accent"
    });
    locateBtn.dataset.control = "graph-locate";
    box.append(locateBtn);
    this.#restoreZoneFocus(box, focus);
  }

  #canvasSize() {
    const rect = this.#els.mapCanvas?.getBoundingClientRect();
    return {
      width: Math.max(320, Math.round(rect?.width || 900)),
      height: Math.max(240, Math.round(rect?.height || 600))
    };
  }

  #applyView() {
    this.#els.viewport?.setAttribute("transform", `translate(${this.#view.x.toFixed(2)} ${this.#view.y.toFixed(2)}) scale(${this.#view.scale.toFixed(4)})`);
  }

  #fitGraph() {
    if (!this.#positions || !this.#bounds) return;
    this.#view = fitViewport(this.#bounds, this.#canvasSize());
    this.#applyView();
  }

  #zoom(factor, center = null) {
    const size = this.#canvasSize();
    const point = center ?? {x: size.width / 2, y: size.height / 2};
    const nextScale = Math.max(0.18, Math.min(2.6, this.#view.scale * factor));
    const ratio = nextScale / this.#view.scale;
    this.#view.x = point.x - (point.x - this.#view.x) * ratio;
    this.#view.y = point.y - (point.y - this.#view.y) * ratio;
    this.#view.scale = nextScale;
    this.#applyView();
  }

  #onGraphWheel(event) {
    if (!this.#positions) return;
    event.preventDefault();
    const rect = this.#els.mapCanvas.getBoundingClientRect();
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.#zoom(factor, {x: event.clientX - rect.left, y: event.clientY - rect.top});
  }

  #onGraphPointerDown(event) {
    if (event.button !== 0) return;
    if (event.target.closest?.(".mm-graph-selection, .mm-map-empty, button, a, input, label, select, textarea")) return;
    const node = event.target.closest?.("[data-node-id]");
    const position = node ? this.#positions?.get(node.dataset.nodeId) : null;
    if (node && !position) return;
    event.preventDefault();
    this.#els.mapCanvas.setPointerCapture?.(event.pointerId);
    if (node) {
      node.focus({preventScroll: true});
      this.#drag = {
        type: "node",
        id: node.dataset.nodeId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        x: position.x,
        y: position.y,
        moved: false
      };
    } else {
      this.#drag = {
        type: "pan",
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        viewX: this.#view.x,
        viewY: this.#view.y,
        moved: false
      };
    }
  }

  #onGraphPointerMove(event) {
    if (!this.#drag || event.pointerId !== this.#drag.pointerId) return;
    const dx = event.clientX - this.#drag.startX;
    const dy = event.clientY - this.#drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 4) this.#drag.moved = true;
    if (this.#drag.type === "pan") {
      this.#view.x = this.#drag.viewX + dx;
      this.#view.y = this.#drag.viewY + dy;
      this.#applyView();
      return;
    }
    const current = this.#positions.get(this.#drag.id);
    if (!current) return;
    const next = {
      ...current,
      x: this.#drag.x + dx / this.#view.scale,
      y: this.#drag.y + dy / this.#view.scale
    };
    this.#positions.set(this.#drag.id, next);
    const node = this.#els.graph.querySelector(`[data-node-id="${CSS.escape(this.#drag.id)}"]`);
    node?.setAttribute("transform", `translate(${next.x.toFixed(2)} ${next.y.toFixed(2)})`);
    for (const path of this.#els.graph.querySelectorAll("path[data-from], path[data-to]")) {
      if (path.dataset.from !== this.#drag.id && path.dataset.to !== this.#drag.id) continue;
      const from = this.#positions.get(path.dataset.from);
      const to = this.#positions.get(path.dataset.to);
      if (from && to) path.setAttribute("d", edgePath(from, to, path.dataset.kind));
    }
  }

  #onGraphPointerUp(event) {
    if (!this.#drag || event.pointerId !== this.#drag.pointerId) return;
    const drag = this.#drag;
    this.#drag = null;
    if (this.#els.mapCanvas.hasPointerCapture?.(event.pointerId)) {
      this.#els.mapCanvas.releasePointerCapture?.(event.pointerId);
    }
    if (drag.type === "node") {
      if (drag.moved) {
        this.#suppressGraphClick = true;
        setTimeout(() => { this.#suppressGraphClick = false; }, 0);
      } else {
        this.#select(drag.id, {scroll: false});
      }
    }
  }

  #onGraphKeyDown(event) {
    const node = event.target.closest?.("[data-node-id]");
    if (node && !this.#els.graphSelection.contains(node) && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      this.#select(node.dataset.nodeId, {scroll: false});
      return;
    }
    if (event.target.closest?.("input, textarea, select, button")) return;
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      this.#zoom(1.16);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      this.#zoom(1 / 1.16);
    } else if (event.key === "0") {
      event.preventDefault();
      this.#fitGraph();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const amount = 42;
      if (event.key === "ArrowLeft") this.#view.x += amount;
      if (event.key === "ArrowRight") this.#view.x -= amount;
      if (event.key === "ArrowUp") this.#view.y += amount;
      if (event.key === "ArrowDown") this.#view.y -= amount;
      this.#applyView();
    }
  }

  #applyGraphHighlight() {
    if (!this.#els.graph || !this.#state.graphOpen) return;
    const selected = this.#state.selectedId && this.#state.graph?.nodes.some(node => node.id === this.#state.selectedId)
      ? this.#state.selectedId
      : null;
    const upstream = new Set();
    const downstream = new Set();
    if (selected) {
      if (this.#state.catalog.entries.has(selected)) {
        for (const id of upstreamClosure(this.#state.catalog, selected)) upstream.add(id);
      } else {
        for (const edge of this.#state.catalog.edges) {
          if (edge.kind === "requires" && edge.to === selected) upstream.add(edge.from);
        }
      }
      const queue = [selected];
      while (queue.length) {
        const current = queue.shift();
        for (const dependent of this.#state.catalog.dependents.get(current) ?? []) {
          if (downstream.has(dependent) || dependent === selected) continue;
          downstream.add(dependent);
          queue.push(dependent);
        }
      }
    }
    const related = new Set([...(selected ? [selected] : []), ...upstream, ...downstream]);
    const hovered = this.#state.hoveredId;
    for (const node of this.#els.graph.querySelectorAll("[data-node-id]")) {
      node.classList.toggle("is-selected", node.dataset.nodeId === selected);
      node.classList.toggle("is-upstream", upstream.has(node.dataset.nodeId));
      node.classList.toggle("is-downstream", downstream.has(node.dataset.nodeId));
      node.classList.toggle("is-related", related.has(node.dataset.nodeId));
      node.classList.toggle("is-dimmed", Boolean(selected) && !related.has(node.dataset.nodeId));
      node.classList.toggle("is-hovered", node.dataset.nodeId === hovered);
    }
    for (const edge of this.#els.graph.querySelectorAll(".mm-edge")) {
      const fromRelated = related.has(edge.dataset.from);
      const toRelated = related.has(edge.dataset.to);
      const isUpstream = upstream.has(edge.dataset.to) && (fromRelated || upstream.has(edge.dataset.from));
      const isDownstream = downstream.has(edge.dataset.from) && (toRelated || downstream.has(edge.dataset.to));
      edge.classList.toggle("is-related", Boolean(selected) && fromRelated && toRelated);
      edge.classList.toggle("is-upstream", Boolean(selected) && isUpstream);
      edge.classList.toggle("is-downstream", Boolean(selected) && isDownstream);
      edge.classList.toggle("is-dimmed", Boolean(selected) && !(fromRelated && toRelated));
      edge.classList.toggle("is-hovered", Boolean(hovered) && (edge.dataset.from === hovered || edge.dataset.to === hovered));
    }
  }

  #syncGraphControls() {
    const scopeGroup = this.#els.shell.querySelector('[data-action="scope-group"]');
    const scopeAll = this.#els.shell.querySelector('[data-action="scope-all"]');
    const scopeFocus = this.#els.shell.querySelector('[data-action="scope-focus"]');
    const scopePinned = this.#els.shell.querySelector('[data-action="scope-pinned"]');
    const isolated = this.#els.shell.querySelector('[data-action="toggle-isolated"]');
    const activeGroup = this.#state.graphGroupId
      ? this.#state.catalog.groups.find(group => group.id === this.#state.graphGroupId)
      : null;
    if (scopeGroup) {
      scopeGroup.hidden = !activeGroup;
      scopeGroup.classList.toggle("is-active", this.#state.scope === "group");
      scopeGroup.setAttribute("aria-pressed", String(this.#state.scope === "group"));
    }
    scopeAll?.classList.toggle("is-active", this.#state.scope === "all");
    scopeAll?.setAttribute("aria-pressed", String(this.#state.scope === "all"));
    scopeFocus?.classList.toggle("is-active", this.#state.scope === "focus");
    scopeFocus?.setAttribute("aria-pressed", String(this.#state.scope === "focus"));
    scopePinned?.classList.toggle("is-active", this.#state.scope === "pinned");
    scopePinned?.setAttribute("aria-pressed", String(this.#state.scope === "pinned"));
    scopePinned?.classList.toggle("is-disabled", this.#state.pinned.size === 0);
    isolated?.classList.toggle("is-active", this.#state.showIsolated);
    isolated?.setAttribute("aria-pressed", String(this.#state.showIsolated));
  }

  /* -------------------------------------------- */
  /*  Module Details                              */
  /* -------------------------------------------- */

  #renderDetails() {
    const id = this.#state.selectedId;
    const {workspace} = this.#els;
    workspace.classList.toggle("has-selection", Boolean(id));
    if (!id) {
      this.#els.details?.remove();
      this.#els.details = null;
      return;
    }
    if (!this.#els.details) {
      const details = element("aside", "mm-details");
      details.tabIndex = -1;
      details.setAttribute("aria-label", l("Details.Title"));
      workspace.append(details);
      this.#els.details = details;
    }
    const details = this.#els.details;
    const focus = this.#captureZoneFocus(details);
    details.replaceChildren();
    const entry = this.#state.catalog.entries.get(id);
    if (!entry) this.#renderMissingDetails(details, id);
    else this.#renderModuleDetails(details, entry);
    this.#restoreZoneFocus(details, focus);
  }

  #closeDetails() {
    const id = this.#state.selectedId;
    if (!id) return;
    const anchor = this.#findCatalogViewportAnchor();
    this.#select(null, {scroll: false, anchor});

    const moduleSelector = `[data-node-id="${CSS.escape(id)}"]`;
    const row = this.#els.catalog.querySelector(`.mm-row__main${moduleSelector}`);
    const card = this.#els.starredGrid.querySelector(`.mm-starred-card__main${moduleSelector}`);
    const groupId = this.#state.catalog.moduleGroupId.get(id);
    const group = groupId ? this.#els.groups.querySelector(`.mm-group__toggle[data-group-id="${CSS.escape(groupId)}"]`) : null;
    const target = row ?? card ?? group ?? this.#els.search;
    target.focus({preventScroll: true});
  }

  #renderMissingDetails(details, id) {
    const header = element("header", "mm-details-head");
    const titles = element("div", "mm-details-title");
    titles.append(element("h3", "", l("Details.MissingTitle")));
    titles.append(element("span", "mm-details-id", id));
    header.append(titles);
    header.append(button({action: "close-details", iconClass: "fa-solid fa-xmark", className: "mm-icon-button", tooltip: l("Details.Close")}));
    details.append(header);
    details.append(element("p", "mm-details-description", l("Details.MissingBody")));
    const dependents = this.#state.catalog.edges
      .filter(edge => edge.kind === "requires" && edge.to === id)
      .map(edge => this.#state.catalog.entries.get(edge.from))
      .filter(Boolean);
    if (dependents.length) {
      details.append(this.#relationSection(l("Details.RequiredBy"), dependents, "requires"));
    }
  }

  #renderModuleDetails(details, entry) {
    const {draft, report, pinned, editable, busy} = this.#state;
    const active = getState(draft, entry.id);
    const info = report.get(entry.id);
    const pending = active !== entry.active;
    const header = element("header", "mm-details-head");
    const titles = element("div", "mm-details-title");
    const titleLine = element("div", "mm-details-title-line");
    titleLine.append(element("h3", "", entry.title));
    if (pinned.has(entry.id)) titleLine.append(icon("fa-solid fa-star"));
    titles.append(titleLine);
    titles.append(element("span", "mm-details-id", [entry.id, versionLabel(entry.version)].filter(Boolean).join(" · ")));
    header.append(titles);
    const close = button({action: "close-details", iconClass: "fa-solid fa-xmark", className: "mm-icon-button", tooltip: l("Details.Close")});
    header.append(close);
    details.append(header);

    const group = this.#groupForModule(entry.id);
    if (group) {
      const groupRow = element("div", "mm-details-group");
      const groupPill = button({
        action: "focus-group",
        iconClass: group.kind === "ecosystem" ? "fa-solid fa-cubes" : group.kind === "library" ? "fa-solid fa-box-archive" : "fa-solid fa-cube",
        label: `${l("Details.GroupLabel")}: ${this.#groupDisplayTitle(group)}`,
        className: "mm-details-group__pill"
      });
      groupPill.dataset.groupId = group.id;
      groupRow.append(groupPill);
      details.append(groupRow);
    }

    const stateRow = element("div", "mm-details-state");
    const switchLabel = element("label", "mm-details-switch");
    const input = element("input");
    input.type = "checkbox";
    input.checked = active;
    input.dataset.action = "toggle-module";
    input.dataset.nodeId = entry.id;
    input.dataset.control = "details-switch";
    input.disabled = !editable || busy || entry.mandatory || (!active && (!entry.systemSupported || entry.coreIncompatible));
    input.setAttribute("aria-label", active ? t("Row.DisableTitle", {title: entry.title}) : t("Row.EnableTitle", {title: entry.title}));
    switchLabel.append(input, element("span", "mm-row__switch-track"));
    stateRow.append(switchLabel, element("strong", "", active ? l("State.Active") : l("State.Inactive")));
    if (pending) {
      stateRow.append(this.#badge("pending", "fa-solid fa-clock", l("State.Pending")));
    }
    const sealed = this.#state.coldVaultMap?.get(entry.id) ?? null;
    if (sealed) {
      stateRow.append(this.#badge("cold-vault", "fa-solid fa-snowflake", l("Badge.ColdVault")));
    }
    const pin = button({
      action: "toggle-pin",
      iconClass: pinned.has(entry.id) ? "fa-solid fa-star" : "fa-regular fa-star",
      label: pinned.has(entry.id) ? l("Pins.Unpin") : l("Pins.Pin"),
      className: "mm-button mm-button--quiet mm-details-pin",
      pressed: pinned.has(entry.id)
    });
    pin.dataset.nodeId = entry.id;
    pin.dataset.control = "details-pin";
    stateRow.append(pin);
    details.append(stateRow);

    const graphBtn = button({
      action: "open-graph-module",
      iconClass: "fa-solid fa-diagram-project",
      label: l("Graph.InspectModule"),
      className: "mm-button mm-details-graph"
    });
    graphBtn.dataset.nodeId = entry.id;
    graphBtn.dataset.control = "details-graph";
    details.append(graphBtn);

    if (entry.mandatory) details.append(element("p", "mm-details-note", l("Details.Required")));
    if (!entry.systemSupported || entry.coreIncompatible) details.append(element("p", "mm-details-note mm-details-note--error", this.#firstBlockingIssue(entry)));
    if (sealed) {
      const noteText = active
        ? t("Details.ColdVaultActive", {packCount: sealed.packCount, entryCount: sealed.entryCount})
        : t("Details.ColdVaultSealed", {packCount: sealed.packCount, entryCount: sealed.entryCount});
      details.append(element("p", "mm-details-note mm-details-note--cold-vault", noteText));
    }

    if (info?.issues?.length) {
      const issueList = element("ul", "mm-issues");
      for (const issue of info.issues) {
        const item = element("li", `mm-issue mm-issue--${issue.severity}`);
        item.append(icon(issue.severity === "error" ? "fa-solid fa-circle-exclamation" : "fa-solid fa-triangle-exclamation"), element("span", "", issueText(issue)));
        issueList.append(item);
      }
      details.append(issueList);
    }

    if (entry.description) details.append(element("p", "mm-details-description", entry.description));
    const meta = element("dl", "mm-details-meta");
    if (entry.authors.length) this.#metaRow(meta, l("Details.Authors"), entry.authors.join(", "));
    if (entry.supportedSystems.length) this.#metaRow(meta, l("Details.Systems"), entry.supportedSystems.join(", "));
    if (entry.packCount) this.#metaRow(meta, l("Details.Packs"), String(entry.packCount));
    this.#metaRow(meta, l("Details.Loaded"), entry.active ? l("State.Active") : l("State.Inactive"));
    details.append(meta);

    if (entry.requires.length) {
      details.append(this.#relationSection(l("Details.Requires"), entry.requires.map(relation => ({
        id: relation.id,
        title: relation.title,
        installed: relation.installed,
        version: relation.version,
        compatibility: relation.compatibility,
        missing: !relation.installed
      })), "requires"));
    }
    const dependents = [...(this.#state.catalog.dependents.get(entry.id) ?? [])]
      .map(depId => this.#state.catalog.entries.get(depId))
      .filter(Boolean)
      .sort((a, b) => a.title.localeCompare(b.title, this.#state.catalog.locale));
    if (dependents.length) details.append(this.#relationSection(l("Details.RequiredBy"), dependents, "dependents"));
    if (entry.recommends.length) details.append(this.#relationSection(l("Details.Recommends"), entry.recommends, "recommends"));
    const conflicts = entry.conflicts.map(relation => ({
      ...relation,
      active: getState(draft, relation.id)
    }));
    if (conflicts.length) details.append(this.#relationSection(l("Details.Conflicts"), conflicts, "conflicts"));
  }

  #firstBlockingIssue(entry) {
    const issue = entry.baseIssues.find(item => ["systemUnsupported", "systemVersion", "coreIncompatible"].includes(item.code));
    return issue ? issueText(issue) : "";
  }

  #metaRow(list, label, value) {
    list.append(element("dt", "", label), element("dd", "", value));
  }

  #relationSection(title, items, kind) {
    const section = element("section", "mm-relation-section");
    const head = element("header", "mm-section-head");
    head.append(element("h4", "", title), element("span", "mm-count", items.length));
    section.append(head);
    const list = element("ul", "mm-relation-list");
    for (const item of items) {
      const entry = this.#state.catalog.entries.get(item.id);
      const missing = item.missing ?? item.installed === false;
      const row = element("li", "mm-relation");
      const open = element("button", "mm-relation__open");
      open.type = "button";
      open.dataset.nodeId = item.id;
      open.dataset.action = "select-module";
      const state = entry ? getState(this.#state.draft, item.id) : false;
      const dot = element("span", `mm-state-dot ${missing ? "is-missing" : state ? "is-active" : "is-inactive"}`);
      dot.setAttribute("aria-hidden", "true");
      const text = element("span", "mm-relation__text");
      text.append(element("span", "mm-relation__title", item.title ?? item.id));
      const meta = [];
      if (item.version) meta.push(versionLabel(item.version));
      if (item.compatibility) {
        const range = compatibilityLabel(item.compatibility);
        if (range) meta.push(range);
      }
      if (missing) meta.push(l("Relation.Missing"));
      if (kind === "conflicts" && item.active) meta.push(l("Relation.ActiveConflict"));
      if (meta.length) text.append(element("span", "mm-relation__meta", meta.join(" · ")));
      open.append(dot, text);
      row.append(open);
      list.append(row);
    }
    section.append(list);
    return section;
  }

  /* -------------------------------------------- */
  /*  Footer and dialogs                          */
  /* -------------------------------------------- */

  #renderFooter() {
    const state = this.#state;
    const unsaved = diffDraft(state.catalog, state.draft).length;
    const pending = state.catalog.entries.size
      ? [...state.catalog.entries.values()].filter(entry => entry.configured !== entry.active).length
      : 0;
    this.#els.save.disabled = !state.editable || state.busy || unsaved === 0;
    this.#els.discard.disabled = !state.editable || state.busy || unsaved === 0;
    this.#els.reload.hidden = pending === 0;
    this.#els.statusDot.className = "mm-status-dot";
    if (!state.editable) {
      this.#els.statusText.textContent = l("Footer.ReadOnly");
      this.#els.statusDot.classList.add("is-readonly");
    } else if (state.busy) {
      this.#els.statusText.textContent = l("Footer.Saving");
      this.#els.statusDot.classList.add("is-pending");
    } else if (unsaved) {
      this.#els.statusText.textContent = plural(unsaved, "Footer.UnsavedOne", "Footer.Unsaved");
      this.#els.statusDot.classList.add("is-unsaved");
    } else if (pending) {
      this.#els.statusText.textContent = plural(pending, "Footer.PendingReloadOne", "Footer.PendingReload");
      this.#els.statusDot.classList.add("is-pending");
    } else {
      this.#els.statusText.textContent = l("Footer.Saved");
      this.#els.statusDot.classList.add("is-saved");
    }
  }

  async #togglePin(id, control = "pin") {
    if (!id) return;
    const entry = this.#state.catalog.entries.get(id);
    if (!entry) return;
    const next = new Set(this.#state.pinned);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    const previous = this.#state.pinned;
    this.#state.pinned = next;
    if (this.#state.scope === "pinned" && next.size === 0) this.#state.scope = "all";
    this.#refreshAll();
    this.#restoreActionFocus(id, control);
    try {
      await game.settings.set(MODULE_ID, SETTINGS.PINNED, [...next]);
    } catch (error) {
      console.error("mod-manager | Failed to save pinned modules", error);
      this.#state.pinned = previous;
      this.#refreshAll();
      ui.notifications.error(l("Notify.PinFailed"));
    }
  }

  async #requestToggle(id, next, control = "switch") {
    const state = this.#state;
    if (!state.editable || state.busy) {
      this.#refreshAll();
      return;
    }
    const plan = planToggle(state.catalog, state.draft, id, next, {coldVault: state.coldVault});
    if (!plan.ok) {
      this.#renderStarred();
      this.#renderCatalog();
      this.#renderDetails();
      if (state.graphOpen) this.#renderGraphSelection();
      this.#select(id, {scroll: false});
      this.#showMessages(l("Dialog.BlockedTitle"), plan.errors.map(issueWithModule));
      return;
    }
    if (!next && plan.changes.length > 1) {
      const proceed = await this.#confirmCascade(id, plan);
      if (!proceed) {
        this.#renderStarred();
        this.#renderCatalog();
        this.#renderDetails();
        if (state.graphOpen) this.#renderGraphSelection();
        return;
      }
    }
    if (next && plan.conflicts.length) {
      const proceed = await this.#confirmConflicts(plan.conflicts);
      if (!proceed) {
        this.#renderStarred();
        this.#renderCatalog();
        this.#renderDetails();
        if (state.graphOpen) this.#renderGraphSelection();
        return;
      }
    }
    if (next && plan.sealed?.length) {
      const proceed = await this.#confirmColdVault(plan.sealed);
      if (!proceed) {
        this.#renderStarred();
        this.#renderCatalog();
        this.#renderDetails();
        if (state.graphOpen) this.#renderGraphSelection();
        this.#restoreActionFocus(id, control);
        return;
      }
    }
    state.draft = applyPlan(state.draft, plan);
    this.#refreshAll();
    this.#restoreActionFocus(id, control);
  }

  #restoreActionFocus(id, control) {
    const container = control.startsWith("starred-")
      ? this.#els.starredGrid
      : control.startsWith("details-")
        ? this.#els.details
        : control.startsWith("graph-")
          ? this.#els.graphSelection
          : this.#els.catalog;
    const selector = `[data-node-id="${CSS.escape(id)}"][data-control="${CSS.escape(control)}"]`;
    const target = container?.querySelector(selector);
    if (target) target.focus({preventScroll: true});
    else if (control === "starred-pin") {
      this.#els.catalog.querySelector(`[data-node-id="${CSS.escape(id)}"] [data-control="pin"]`)?.focus({preventScroll: true});
    }
  }

  async #confirmCascade(id, plan) {
    const entry = this.#state.catalog.entries.get(id);
    const dependents = plan.changes.filter(change => change.reason === "dependent").map(change => this.#state.catalog.entries.get(change.id)?.title ?? change.id);
    const content = element("div");
    content.append(element("p", "", plural(dependents.length, "Confirm.Cascade.BodyOne", "Confirm.Cascade.Body", {title: entry?.title ?? id})));
    const list = element("ul");
    for (const title of dependents) list.append(element("li", "", title));
    content.append(list);
    content.append(element("p", "mm-dialog-hint", l("Confirm.Cascade.Hint")));
    return foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.Cascade.Title")},
      content,
      yes: {label: l("Confirm.Cascade.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    });
  }

  async #confirmConflicts(conflicts) {
    const content = element("div");
    content.append(element("p", "", l("Confirm.Conflicts.Body")));
    const list = element("ul");
    for (const conflict of conflicts) list.append(element("li", "", conflict.title));
    content.append(list);
    return foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.Conflicts.Title")},
      content,
      yes: {label: l("Confirm.Conflicts.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    });
  }

  async #confirmColdVault(sealed) {
    const content = element("div");
    content.append(element("p", "", l("Confirm.ColdVault.Body")));
    const list = element("ul");
    for (const item of sealed) {
      const meta = t("Confirm.ColdVault.ItemMeta", {
        packCount: item.packCount,
        entryCount: item.entryCount
      });
      list.append(element("li", "", `${item.title} (${meta})`));
    }
    content.append(list);
    content.append(element("p", "mm-dialog-hint", l("Confirm.ColdVault.Hint")));
    return foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.ColdVault.Title")},
      content,
      yes: {label: l("Confirm.ColdVault.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    });
  }

  #showMessages(title, messages) {
    const content = element("div");
    const list = element("ul");
    for (const message of messages) list.append(element("li", "", message));
    content.append(list);
    new foundry.applications.api.DialogV2({
      modal: true,
      window: {title},
      content,
      buttons: [{action: "close", label: l("Common.Close"), default: true}]
    }).render({force: true});
  }

  async #discard() {
    const state = this.#state;
    if (!diffDraft(state.catalog, state.draft).length) return;
    const proceed = await foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.Discard.Title")},
      content: `<p>${l("Confirm.Discard.Body")}</p>`,
      yes: {label: l("Confirm.Discard.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    });
    if (!proceed) return;
    state.draft = createDraft(state.catalog);
    this.#refreshAll();
  }

  async #save() {
    const state = this.#state;
    if (!state.editable || state.busy) return;
    const validation = validateChanges(state.catalog, state.draft);
    if (validation.errors.length) {
      this.#showMessages(l("Dialog.InvalidTitle"), validation.errors.map(issueWithModule));
      return;
    }
    if (!diffDraft(state.catalog, state.draft).length) return;
    state.busy = true;
    this.#renderFooter();
    try {
      const configuration = toConfiguration(state.catalog, state.draft, state.originalConfig);
      await game.settings.set("core", "moduleConfiguration", configuration);
      for (const entry of state.catalog.entries.values()) entry.configured = getState(state.draft, entry.id);
      state.originalConfig = configuration;
      state.draft = createDraft(state.catalog);
      this.#refreshAll();
      await this.#promptReload();
    } catch (error) {
      console.error("mod-manager | Failed to save module configuration", error);
      ui.notifications.error(l("Notify.SaveFailed"));
    } finally {
      state.busy = false;
      this.#renderFooter();
    }
  }

  async #promptReload() {
    const pending = [...this.#state.catalog.entries.values()].filter(entry => entry.configured !== entry.active).length;
    if (!pending) return;
    if (this.hasUnsavedChanges()) {
      const discardDraft = await foundry.applications.api.DialogV2.confirm({
        modal: true,
        window: {title: l("Reload.UnsavedTitle")},
        content: `<p>${l("Reload.UnsavedBody")}</p>`,
        yes: {label: l("Reload.UnsavedYes")},
        no: {label: l("Confirm.Cancel"), default: true}
      });
      if (!discardDraft) return;
    }
    const proceed = await foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Reload.Title")},
      content: `<p>${plural(pending, "Reload.BodyOne", "Reload.Body")}</p>`,
      yes: {label: l("Reload.Now")},
      no: {label: l("Reload.Later"), default: true}
    });
    if (!proceed) return;
    game.socket.emit("reload");
    foundry.utils.debouncedReload();
  }
}

function pickFocusEntry(catalog, pins) {
  const pinned = [...pins].map(id => catalog.entries.get(id)).filter(Boolean);
  if (pinned.length) return pinned[0];
  const candidates = [...catalog.entries.values()]
    .filter(entry => entry.active && entry.degree > 0)
    .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title, catalog.locale));
  if (candidates.length) return candidates[0];
  const active = [...catalog.entries.values()].find(entry => entry.active);
  return active ?? catalog.order[0] ?? null;
}

function versionLabel(version) {
  const value = String(version ?? "").trim();
  if (!value) return "";
  return value.startsWith("v") ? value : `v${value}`;
}

function catalogDependents(catalog, id) {
  return catalog.dependents.get(id)?.size ?? 0;
}

/** Open the singleton manager, or focus/refresh an existing window. */
export function openModManager() {
  if (activeApp?.rendered) {
    activeApp.render({force: true});
    activeApp.element?.querySelector(".mm-search input")?.focus();
    return activeApp;
  }
  activeApp = new ModManagerApp();
  activeApp.render({force: true});
  return activeApp;
}

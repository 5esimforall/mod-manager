// @ts-check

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
  planDisableColdVault,
  planToggle,
  selectGroupedModules,
  selectModules,
  toConfiguration,
  upstreamClosure,
  validateChanges
} from "./catalog.mjs";
import {edgePath, fitViewport, layoutGraph, truncateLabel} from "./graph-layout.mjs";
import {MODULE_ID, SETTINGS} from "./constants.mjs";

/**
 * @typedef {import('../../types/catalog.d.ts').ModuleFilter} ModuleFilter
 * @typedef {import('../../types/catalog.d.ts').GraphScope} GraphScope
 * @typedef {import('../../types/catalog.d.ts').CompatibilityRange} CompatibilityRange
 * @typedef {import('../../types/catalog.d.ts').ModuleIssue} ModuleIssue
 * @typedef {import('../../types/catalog.d.ts').ModuleEntry} ModuleEntry
 * @typedef {import('../../types/catalog.d.ts').ProjectedModuleGroup} ProjectedModuleGroup
 * @typedef {import('../../types/catalog.d.ts').ProjectedGroupItem} ProjectedGroupItem
 * @typedef {import('../../types/catalog.d.ts').ModuleCatalog} ModuleCatalog
 * @typedef {import('../../types/catalog.d.ts').ColdVaultState} ColdVaultState
 * @typedef {import('../../types/catalog.d.ts').ColdVaultMap} ColdVaultMap
 * @typedef {import('../../types/catalog.d.ts').ColdVaultSealedNotice} ColdVaultSealedNotice
 * @typedef {import('../../types/catalog.d.ts').DraftReportEntry} DraftReportEntry
 * @typedef {import('../../types/catalog.d.ts').ModuleCounts} ModuleCounts
 * @typedef {import('../../types/catalog.d.ts').GraphViewNode} GraphViewNode
 * @typedef {import('../../types/catalog.d.ts').GraphViewResult} GraphViewResult
 * @typedef {import('../../types/catalog.d.ts').PositionedNode} PositionedNode
 * @typedef {import('../../types/catalog.d.ts').GraphBounds} GraphBounds
 * @typedef {import('../../types/catalog.d.ts').ViewportTransform} ViewportTransform
 * @typedef {import('../../types/catalog.d.ts').TogglePlan} TogglePlan
 * @typedef {import('../../types/catalog.d.ts').ColdVaultDisableSkipped} ColdVaultDisableSkipped
 * @typedef {import('../../types/catalog.d.ts').ColdVaultDisablePlan} ColdVaultDisablePlan
 * @typedef {import('../../types/foundry.d.ts').ModManagerOpenOptions} ModManagerOpenOptions
 * @typedef {import('../../types/catalog.d.ts').ModuleRelation} ModuleRelation
 * @typedef {HTMLElement | SVGElement} InteractiveElement
 * @typedef {{ control: string, id: string | null, groupId: string | null }} ZoneFocus
 * @typedef {{ zone: "starred" | "row" | "group", id: string, relTop: number }} MainScrollAnchor
 * @typedef {{ scrollTop: number, anchors: MainScrollAnchor[] }} MainScrollSnapshot
 * @typedef {{
 *   type: "node",
 *   id: string,
 *   pointerId: number,
 *   startX: number,
 *   startY: number,
 *   x: number,
 *   y: number,
 *   moved: boolean
 * } | {
 *   type: "pan",
 *   pointerId: number,
 *   startX: number,
 *   startY: number,
 *   viewX: number,
 *   viewY: number,
 *   moved: boolean
 * }} GraphDragState
 * @typedef {{
 *   shell: HTMLElement,
 *   search: HTMLInputElement,
 *   kbdHint: HTMLElement,
 *   clear: HTMLButtonElement,
 *   filters: HTMLElement,
 *   viewGrouped: HTMLButtonElement,
 *   viewFlat: HTMLButtonElement,
 *   collapseAll: HTMLButtonElement,
 *   workspace: HTMLElement,
 *   main: HTMLElement,
 *   starred: HTMLElement,
 *   starredCount: HTMLElement,
 *   starredToggle: HTMLButtonElement,
 *   starredGrid: HTMLElement,
 *   coldStrip: HTMLElement,
 *   catalog: HTMLElement,
 *   groups: HTMLElement,
 *   flatList: HTMLUListElement,
 *   listEmpty: HTMLElement,
 *   details: HTMLElement | null,
 *   statusText: HTMLElement,
 *   statusDot: HTMLElement,
 *   save: HTMLButtonElement,
 *   discard: HTMLButtonElement,
 *   reload: HTMLButtonElement,
 *   graphOverlay: HTMLElement,
 *   mapStats: HTMLElement,
 *   mapCanvas: HTMLElement,
 *   graph: SVGSVGElement,
 *   mapEmpty: HTMLElement,
 *   mapNote: HTMLElement,
 *   graphSelection: HTMLElement,
 *   viewport: SVGGElement | null
 * }} ModManagerElements
 * @typedef {{
 *   catalog: ModuleCatalog,
 *   draft: Map<string, boolean>,
 *   pinned: Set<string>,
 *   coldVault: ColdVaultState | null,
 *   coldVaultMap: ColdVaultMap,
 *   report: Map<string, DraftReportEntry>,
 *   counts: ModuleCounts,
 *   selection: { matched: ModuleEntry[], matchedIds: Set<string> },
 *   grouped: ProjectedModuleGroup[],
 *   originalConfig: Record<string, boolean>,
 *   query: string,
 *   filter: ModuleFilter,
 *   viewMode: "grouped" | "flat",
 *   collapsedGroups: Set<string>,
 *   starredCollapsed: boolean,
 *   scope: GraphScope,
 *   showIsolated: boolean,
 *   selectedId: string | null,
 *   hoveredId: string | null,
 *   graphOpen: boolean,
 *   graphGroupId: string | null,
 *   graphReturnFocus: { trigger: Element | null, replacement: ZoneFocus | null } | null,
 *   editable: boolean,
 *   busy: boolean,
 *   graph: GraphViewResult | null,
 *   hiddenIsolated: number
 * }} ModManagerState
 * @typedef {{
 *   id: string,
 *   title?: string,
 *   version?: string | null,
 *   installed?: boolean,
 *   missing?: boolean,
 *   compatibility?: { minimum?: string | null, maximum?: string | null, verified?: string | null } | null,
 *   active?: boolean
 * }} RelationDisplayItem
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const ALWAYS_VISIBLE_FILTERS = new Set(["all", "active", "inactive"]);
/** @type {Record<ModuleFilter, string>} */
const FILTER_LABELS = {
  all: "Filter.All",
  active: "Filter.Active",
  inactive: "Filter.Inactive",
  pinned: "Filter.Pinned",
  issues: "Filter.Issues",
  pending: "Filter.Pending"
};

/** @type {ModManagerApp | null} */
let activeApp = null;

/**
 * @param {string} key
 * @param {Record<string, unknown>} [data]
 * @returns {string}
 */
const t = (key, data = {}) => {
  if (typeof game === "undefined" || !game.i18n) return `MODMANAGER.${key}`;
  /** @type {Record<string, string>} */
  const formatted = {};
  for (const [name, value] of Object.entries(data)) {
    formatted[name] = value == null ? "" : String(value);
  }
  return game.i18n.format(`MODMANAGER.${key}`, formatted);
};

/**
 * @param {string} key
 * @returns {string}
 */
const l = key => (typeof game !== "undefined" ? game.i18n?.localize(`MODMANAGER.${key}`) : undefined) ?? `MODMANAGER.${key}`;

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string | number | null} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function element(tag, className = "", text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = String(text);
  return node;
}

/**
 * @param {string} className
 * @returns {HTMLElement}
 */
function icon(className) {
  const node = document.createElement("i");
  node.className = className;
  node.setAttribute("aria-hidden", "true");
  return node;
}

/**
 * @param {HTMLElement} node
 * @param {string} text
 */
function setTextTooltip(node, text) {
  node.dataset.tooltip = text;
  // Foundry treats data-tooltip as HTML unless the plain-text value is supplied.
  node.dataset.tooltipText = text;
}

/**
 * @param {{
 *   action?: string | null,
 *   label?: string,
 *   iconClass?: string | null,
 *   className?: string,
 *   tooltip?: string | null,
 *   pressed?: boolean | null
 * }} [options]
 * @returns {HTMLButtonElement}
 */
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

/**
 * @template {keyof SVGElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, string | number>} [attributes]
 * @returns {SVGElementTagNameMap[K]}
 */
function svgElement(tag, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

/**
 * @param {EventTarget | null | undefined} target
 * @param {string} selector
 * @returns {InteractiveElement | null}
 */
function closestInteractive(target, selector) {
  const node = /** @type {(Element & { closest?: (sel: string) => Element | null }) | null | undefined} */ (target);
  return /** @type {InteractiveElement | null} */ (node?.closest?.(selector) ?? null);
}

/**
 * @param {EventTarget | null} target
 * @returns {boolean}
 */
function isEditableTarget(target) {
  if (!target || !("tagName" in target)) return false;
  const el = /** @type {HTMLElement} */ (target);
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** @returns {boolean} */
function prefersReducedMotion() {
  try {
    return Boolean(typeof window !== "undefined" && window?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

/**
 * @param {string} id
 * @returns {foundry.packages.Module | null}
 */
function findInstalledModule(id) {
  const modules = /** @type {foundry.Game.ModuleCollection | Iterable<foundry.packages.Module> | undefined} */ (
    typeof game !== "undefined" ? game?.modules : undefined
  );
  if (!modules) return null;
  if ("get" in modules && typeof modules.get === "function") return modules.get(id) ?? null;
  if (Array.isArray(modules)) return modules.find(item => item?.id === id) ?? null;
  if (typeof modules[Symbol.iterator] === "function") {
    for (const item of modules) {
      if (item?.id === id) return item;
    }
  }
  return null;
}

/** @returns {NonNullable<import("fvtt-types/configuration").ModuleConfig["cold-fish"]["api"]> | null} */
function readColdVaultApi() {
  const mod = /** @type {(foundry.packages.Module & import("fvtt-types/configuration").ModuleConfig["cold-fish"]) | null} */ (
    findInstalledModule("cold-fish")
  );
  return mod?.active ? mod.api ?? null : null;
}

/** @returns {ColdVaultState | null} */
function readColdVaultSync() {
  try {
    return readColdVaultApi()?.getSealedModules?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {ColdVaultState | null | undefined} coldVault
 * @returns {string}
 */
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

/**
 * @param {{ packCount: number, entryCount: number }} sealed
 * @param {boolean} active
 * @returns {string}
 */
function coldVaultStatusTooltip(sealed, active) {
  const data = {packCount: sealed.packCount, entryCount: sealed.entryCount};
  return active ? t("Row.ColdVaultActive", data) : t("Row.ColdVaultSealed", data);
}

/**
 * @param {number} count
 * @param {string} oneKey
 * @param {string} otherKey
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
function plural(count, oneKey, otherKey, params = {}) {
  return t(count === 1 ? oneKey : otherKey, {count, ...params});
}

/**
 * @param {unknown[]} values
 * @returns {string}
 */
function listFormat(values) {
  const list = values.map(String);
  if (!list.length) return "";
  try {
    return (typeof game !== "undefined" ? game.i18n?.getListFormatter({type: "conjunction"}).format(list) : undefined) ?? list.join(", ");
  } catch {
    return list.join(", ");
  }
}

/**
 * @param {CompatibilityRange | { minimum?: string | null, maximum?: string | null, verified?: string | null } | null | undefined} compatibility
 * @returns {string}
 */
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

/**
 * @param {ModuleIssue} issue
 * @returns {string}
 */
function issueText(issue) {
  const params = issue.params ?? {};
  switch (issue.code) {
    case "systemUnsupported":
      return t("Issue.SystemUnsupported", {systems: listFormat(Array.isArray(params.systems) ? params.systems : [])});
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
        range: compatibilityLabel(/** @type {{ minimum?: string | null, maximum?: string | null, verified?: string | null }} */ (params)) || "?"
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

/**
 * @param {ModuleIssue} issue
 * @returns {string}
 */
function issueWithModule(issue) {
  const message = issueText(issue);
  if (!issue.module) return message;
  return t("Issue.InModule", {module: issue.module.title, message});
}

/**
 * Read and clamp the saved window geometry. Safe to call during option initialization.
 * @returns {{ width: number, height: number, left: number, top: number } | null}
 */
function readSavedPosition() {
  let saved;
  try {
    saved = typeof game !== "undefined" ? game.settings?.get(MODULE_ID, SETTINGS.POSITION) : undefined;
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

const BaseApplicationV2 = /** @type {typeof foundry.applications.api.ApplicationV2} */ (
  typeof foundry !== "undefined" && foundry?.applications?.api?.ApplicationV2
    ? foundry.applications.api.ApplicationV2
    : class {}
);

/**
 * The Mod Manager application.
 *
 * A compact dependency list and Starred shelf lead the workspace. Details and
 * the interactive dependency graph are available on demand.
 */
export class ModManagerApp extends BaseApplicationV2 {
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

  /** @type {ModManagerState | null} */
  #state = null;
  /** @type {ModManagerElements | null} */
  #els = null;
  /** @type {ViewportTransform} */
  #view = {scale: 1, x: 0, y: 0};
  /** @type {Map<string, PositionedNode> | null} */
  #positions = null;
  /** @type {GraphBounds | null} */
  #bounds = null;
  #layoutSignature = "";
  /** @type {GraphDragState | null} */
  #drag = null;
  #suppressGraphClick = false;
  /** @type {((event: KeyboardEvent) => void) | null} */
  #boundKeydown = null;
  /** @type {(() => void) | null} */
  #boundColdVaultChanged = null;
  /** @type {Promise<void> | null} */
  #coldVaultHydration = null;
  /** @type {ResizeObserver | null} */
  #resizeObserver = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #resizeTimer = undefined;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #positionTimer = undefined;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #arriveTimer = undefined;
  #renderedCatalogQuery = "";

  /** @returns {ModManagerState} */
  #requireState() {
    if (!this.#state) throw new Error("ModManagerApp state not initialized");
    return this.#state;
  }

  /** @returns {ModManagerElements} */
  #requireEls() {
    if (!this.#els) throw new Error("ModManagerApp elements not initialized");
    return this.#els;
  }

  /**
   * @override
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.Configuration>} options
   * @returns {foundry.applications.api.ApplicationV2.Configuration}
   */
  _initializeApplicationOptions(options) {
    const initialized = super._initializeApplicationOptions(options);
    const saved = readSavedPosition();
    if (saved) initialized.position = {...initialized.position, ...saved};
    const rawWidth = initialized.position?.width;
    const rawHeight = initialized.position?.height;
    const baseWidth = typeof rawWidth === "number" ? rawWidth : 1080;
    const baseHeight = typeof rawHeight === "number" ? rawHeight : 760;
    initialized.position = {
      ...initialized.position,
      width: Math.min(baseWidth, Math.max(760, window.innerWidth - 24)),
      height: Math.min(baseHeight, Math.max(520, window.innerHeight - 24))
    };
    return initialized;
  }

  /**
   * @override
   * @param {foundry.applications.api.ApplicationV2.RenderContext} _context
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.RenderOptions>} _options
   * @returns {Promise<HTMLDivElement>}
   */
  async _renderHTML(_context, _options) {
    if (!this.#state) this.#initState();
    const shell = this.#buildShell();
    this.#els = this.#collect(shell);
    return shell;
  }

  /**
   * @override
   * @param {unknown} result
   * @param {HTMLElement} content
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.RenderOptions>} _options
   */
  _replaceHTML(result, content, _options) {
    content.replaceChildren(/** @type {Node} */ (result));
  }

  /**
   * @override
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.RenderContext>} context
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.RenderOptions>} options
   */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if (activeApp && activeApp !== this) {
      if (activeApp.hasUnsavedChanges()) {
        activeApp.render({force: true});
        /** @type {HTMLInputElement | null | undefined} */ (activeApp.element?.querySelector(".mm-search input"))?.focus();
        await this.close({allowUnsaved: true, animate: false});
        return;
      }
      activeApp.close({allowUnsaved: true, animate: false}).catch(error => console.warn("mod-manager | Failed to close previous manager", error));
    }
    activeApp = this;
    this.#els = this.#collect(this.element);
    const state = this.#requireState();
    this.#els.search.value = state.query;
    this.#els.clear.hidden = !state.query;
    this.#els.kbdHint.hidden = Boolean(state.query);
    this.#attachEvents();
    this.#refreshAll();
    if (!this.#boundColdVaultChanged && typeof Hooks !== "undefined" && Hooks?.on) {
      this.#boundColdVaultChanged = () => {
        if (!this.rendered || !this.#state) return;
        const next = readColdVaultSync();
        if (coldVaultSignature(next) !== coldVaultSignature(this.#state.coldVault)) {
          this.#state.coldVault = next;
          this.#refreshAll({preserveScroll: true});
        }
        void this.#hydrateColdVault({force: true});
      };
      Hooks.on("coldFishSnapshotChanged", this.#boundColdVaultChanged);
    }
    void this.#hydrateColdVault();
    if (state.selectedId) this.#scrollListTo(state.selectedId, {animate: false});
    this.#observeResize();
  }

  /**
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<void>}
   */
  #hydrateColdVault(options = {}) {
    const state = this.#state;
    const loader = readColdVaultApi()?.loadSealedModules;
    if (!state || typeof loader !== "function") return Promise.resolve();
    if (!options.force && this.#coldVaultHydration) return this.#coldVaultHydration;
    const run = Promise.resolve(loader(options)).then(next => {
      if (!this.rendered || this.#state !== state) return;
      if (coldVaultSignature(next) !== coldVaultSignature(state.coldVault)) {
        state.coldVault = next ?? null;
        this.#refreshAll({preserveScroll: true});
      }
    }).catch(() => {}).finally(() => {
      if (this.#coldVaultHydration === run) this.#coldVaultHydration = null;
    });
    this.#coldVaultHydration = run;
    return run;
  }

  /** Whether the manager has draft changes that have not been saved. */
  hasUnsavedChanges() {
    return Boolean(this.#state && diffDraft(this.#state.catalog, this.#state.draft).length);
  }

  /**
   * @override
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.ClosingOptions> & { allowUnsaved?: boolean }} [options]
   * @returns {Promise<this>}
   */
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

  /**
   * @override
   * @param {foundry.applications.api.ApplicationV2.Position} position
   */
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
      if (typeof game === "undefined" || !game.settings) return;
      game.settings.set(MODULE_ID, SETTINGS.POSITION, geometry).catch(error => {
        console.warn("mod-manager | Failed to save window position", error);
      });
    }, 350);
  }

  /**
   * @override
   * @param {import("fvtt-types/utils").DeepPartial<foundry.applications.api.ApplicationV2.RenderOptions>} options
   */
  _onClose(options) {
    super._onClose(options);
    if (this.#boundColdVaultChanged) {
      if (typeof Hooks !== "undefined") Hooks?.off?.("coldFishSnapshotChanged", this.#boundColdVaultChanged);
      this.#boundColdVaultChanged = null;
    }
    this.#coldVaultHydration = null;
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    clearTimeout(this.#resizeTimer);
    clearTimeout(this.#positionTimer);
    clearTimeout(this.#arriveTimer);
    this.#arriveTimer = undefined;
    if (this.#boundKeydown) document.removeEventListener("keydown", this.#boundKeydown, true);
    this.#boundKeydown = null;
    if (activeApp === this) activeApp = null;
  }

  /* -------------------------------------------- */
  /*  State                                       */
  /* -------------------------------------------- */

  /** @returns {Record<string, boolean>} */
  #readConfigured() {
    const value = typeof game !== "undefined" ? game.settings?.get("core", "moduleConfiguration") : undefined;
    return value && typeof value === "object" ? {...value} : {};
  }

  /** @returns {Set<string>} */
  #readPinned() {
    /** @type {unknown} */
    let pinned;
    try {
      pinned = typeof game !== "undefined" ? game.settings?.get(MODULE_ID, SETTINGS.PINNED) : [];
    } catch {
      pinned = [];
    }
    return new Set(Array.isArray(pinned) ? pinned.filter(id => typeof id === "string") : []);
  }

  #initState() {
    const configured = this.#readConfigured();
    const catalog = buildCatalog({
      modules: typeof game !== "undefined" ? game.modules : [],
      system: typeof game !== "undefined" ? game.system : null,
      world: typeof game !== "undefined" ? game.world : null,
      configured,
      locale: (typeof game !== "undefined" ? game.i18n?.lang : undefined) ?? "en"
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
      editable: Boolean(typeof game !== "undefined" ? game.user?.can("SETTINGS_MODIFY") : false),
      busy: false,
      graph: null,
      hiddenIsolated: 0
    };
    this.#view = {scale: 1, x: 0, y: 0};
    this.#positions = null;
    this.#bounds = null;
    this.#layoutSignature = "";
    this.#renderedCatalogQuery = "";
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
          <section class="mm-cold-strip" aria-label="${l("ColdVault.StripLabel")}" hidden></section>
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

  /**
   * @param {HTMLElement} root
   * @returns {ModManagerElements}
   */
  #collect(root) {
    const shell = /** @type {HTMLElement} */ (root.querySelector(".mm-shell") ?? root);
    return {
      shell,
      search: /** @type {HTMLInputElement} */ (shell.querySelector(".mm-search input")),
      kbdHint: /** @type {HTMLElement} */ (shell.querySelector(".mm-kbd")),
      clear: /** @type {HTMLButtonElement} */ (shell.querySelector(".mm-search__clear")),
      filters: /** @type {HTMLElement} */ (shell.querySelector(".mm-filters")),
      viewGrouped: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-action="view-grouped"]')),
      viewFlat: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-action="view-flat"]')),
      collapseAll: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-action="toggle-collapse-all"]')),
      workspace: /** @type {HTMLElement} */ (shell.querySelector(".mm-workspace")),
      main: /** @type {HTMLElement} */ (shell.querySelector(".mm-main")),
      starred: /** @type {HTMLElement} */ (shell.querySelector(".mm-starred")),
      starredCount: /** @type {HTMLElement} */ (shell.querySelector(".mm-starred__count")),
      starredToggle: /** @type {HTMLButtonElement} */ (shell.querySelector(".mm-starred__toggle")),
      starredGrid: /** @type {HTMLElement} */ (shell.querySelector(".mm-starred-grid")),
      coldStrip: /** @type {HTMLElement} */ (shell.querySelector(".mm-cold-strip")),
      catalog: /** @type {HTMLElement} */ (shell.querySelector(".mm-catalog")),
      groups: /** @type {HTMLElement} */ (shell.querySelector(".mm-groups")),
      flatList: /** @type {HTMLUListElement} */ (shell.querySelector(".mm-list--flat")),
      listEmpty: /** @type {HTMLElement} */ (shell.querySelector(".mm-list-empty")),
      details: /** @type {HTMLElement | null} */ (shell.querySelector(".mm-details")),
      statusText: /** @type {HTMLElement} */ (shell.querySelector(".mm-status-text")),
      statusDot: /** @type {HTMLElement} */ (shell.querySelector(".mm-status-dot")),
      save: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-action="save"]')),
      discard: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-action="discard"]')),
      reload: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-action="reload"]')),
      graphOverlay: /** @type {HTMLElement} */ (shell.querySelector(".mm-graph-overlay")),
      mapStats: /** @type {HTMLElement} */ (shell.querySelector(".mm-map-stats")),
      mapCanvas: /** @type {HTMLElement} */ (shell.querySelector(".mm-map-canvas")),
      graph: /** @type {SVGSVGElement} */ (shell.querySelector(".mm-graph")),
      mapEmpty: /** @type {HTMLElement} */ (shell.querySelector(".mm-map-empty")),
      mapNote: /** @type {HTMLElement} */ (shell.querySelector(".mm-map-note")),
      graphSelection: /** @type {HTMLElement} */ (shell.querySelector(".mm-graph-selection")),
      viewport: null
    };
  }

  #attachEvents() {
    const state = this.#requireState();
    const els = this.#requireEls();
    els.search.addEventListener("input", () => {
      state.query = els.search.value;
      els.clear.hidden = !state.query;
      els.kbdHint.hidden = Boolean(state.query);
      this.#refreshResults();
    });
    els.filters.addEventListener("click", event => {
      const target = closestInteractive(event.target, "[data-filter]");
      if (!target) return;
      event.preventDefault();
      state.filter = /** @type {ModuleFilter} */ (target.dataset.filter ?? "all");
      this.#refreshResults();
      /** @type {HTMLElement | null} */ (els.filters.querySelector(`[data-filter="${state.filter}"]`))?.focus({preventScroll: true});
    });
    els.shell.addEventListener("mousedown", event => {
      if (event.button === 0 && closestInteractive(event.target, ".mm-row__switch, .mm-details-switch")) {
        event.preventDefault();
      }
    });
    els.shell.addEventListener("change", event => {
      const input = /** @type {HTMLInputElement | null} */ (closestInteractive(event.target, 'input[data-action="toggle-module"]'));
      if (input?.dataset.nodeId) {
        const control = input.dataset.control ?? "switch";
        void this.#requestToggle(input.dataset.nodeId, input.checked, control);
      }
    });
    els.shell.addEventListener("click", event => {
      if (event.defaultPrevented) return;
      const switchLabel = closestInteractive(event.target, ".mm-row__switch, .mm-details-switch");
      if (switchLabel) {
        const input = /** @type {HTMLInputElement | null} */ (switchLabel.querySelector('input[data-action="toggle-module"]'));
        if (event.target === input) return;
        event.preventDefault();
        event.stopPropagation();
        if (!input || input.disabled || !input.dataset.nodeId) return;
        const next = !input.checked;
        input.checked = next;
        input.focus({preventScroll: true});
        void this.#requestToggle(input.dataset.nodeId, next, input.dataset.control ?? "switch");
        return;
      }
      const actionTarget = closestInteractive(event.target, "[data-action]");
      if (actionTarget && actionTarget.dataset.action === "toggle-module") return;
      if (actionTarget) {
        const action = actionTarget.dataset.action ?? "";
        if (action === "toggle-pin") {
          event.preventDefault();
          event.stopPropagation();
          const control = actionTarget.dataset.control ?? "pin";
          void this.#togglePin(actionTarget.dataset.nodeId ?? closestInteractive(actionTarget, "[data-node-id]")?.dataset.nodeId, control);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        void this.#handleAction(action, actionTarget);
        return;
      }
      const node = closestInteractive(event.target, "[data-node-id]");
      if (node && !els.graphOverlay.contains(node) && node.dataset.nodeId) {
        const anchor = closestInteractive(node, ".mm-row");
        this.#select(node.dataset.nodeId, {scroll: false, anchor});
      }
    });
    els.shell.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const node = closestInteractive(event.target, "[data-node-id]");
      if (!node || els.graphOverlay.contains(node) || closestInteractive(event.target, "button, input, select, textarea")) return;
      if (!node.dataset.nodeId) return;
      event.preventDefault();
      const anchor = closestInteractive(node, ".mm-row");
      this.#select(node.dataset.nodeId, {scroll: false, anchor});
    });
    this.#attachGraphEvents();
    if (this.#boundKeydown) document.removeEventListener("keydown", this.#boundKeydown, true);
    this.#boundKeydown = event => this.#onDocumentKeydown(event);
    document.addEventListener("keydown", this.#boundKeydown, true);
  }

  #attachGraphEvents() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const canvas = els.mapCanvas;
    canvas.addEventListener("wheel", event => this.#onGraphWheel(event), {passive: false});
    canvas.addEventListener("pointerdown", event => this.#onGraphPointerDown(event));
    canvas.addEventListener("pointermove", event => this.#onGraphPointerMove(event));
    canvas.addEventListener("pointerup", event => this.#onGraphPointerUp(event));
    canvas.addEventListener("pointercancel", event => this.#onGraphPointerUp(event));
    canvas.addEventListener("click", event => {
      if (closestInteractive(event.target, ".mm-graph-selection, .mm-map-empty, button, input, label")) return;
      if (this.#suppressGraphClick) {
        this.#suppressGraphClick = false;
        return;
      }
      const node = closestInteractive(event.target, "[data-node-id]");
      if (node?.dataset.nodeId) this.#select(node.dataset.nodeId, {scroll: false});
    });
    canvas.addEventListener("keydown", event => this.#onGraphKeyDown(event));
    canvas.addEventListener("pointerover", event => {
      const node = closestInteractive(event.target, "[data-node-id]");
      if (!node || els.graphSelection.contains(node) || !node.dataset.nodeId) return;
      if (state.hoveredId !== node.dataset.nodeId) {
        state.hoveredId = node.dataset.nodeId;
        this.#applyGraphHighlight();
      }
    });
    canvas.addEventListener("pointerout", event => {
      const node = closestInteractive(event.target, "[data-node-id]");
      if (!node || els.graphSelection.contains(node)) return;
      if (event.relatedTarget && node.contains(/** @type {Node} */ (event.relatedTarget))) return;
      if (state.hoveredId === node.dataset.nodeId) {
        state.hoveredId = null;
        this.#applyGraphHighlight();
      }
    });
  }

  #observeResize() {
    const state = this.#requireState();
    const els = this.#requireEls();
    this.#resizeObserver?.disconnect();
    if (typeof ResizeObserver === "undefined") return;
    this.#resizeObserver = new ResizeObserver(() => {
      if (!state.graphOpen) return;
      clearTimeout(this.#resizeTimer);
      this.#resizeTimer = setTimeout(() => {
        if (!state.graphOpen) return;
        this.#refreshGraph();
        this.#fitGraph();
      }, 120);
    });
    this.#resizeObserver.observe(els.mapCanvas);
  }

  /** @param {KeyboardEvent} event */
  #onDocumentKeydown(event) {
    if (event.defaultPrevented) return;
    const state = this.#requireState();
    const els = this.#requireEls();
    const active = document.activeElement;
    if (event.key === "Escape") {
      const targetWindow = closestInteractive(event.target, ".application, .app.dialog, dialog");
      if (targetWindow && targetWindow !== this.element) return;
      const {graphOpen, selectedId, query} = state;
      const clearQuery = active === els.search && Boolean(query);
      const closeDetails = Boolean(selectedId) && Boolean(this.element?.contains(active));
      if (!graphOpen && !clearQuery && !closeDetails) return;
      // Native modal dialogs use the top layer; other Foundry dialogs use an inline z-index.
      const dialogAbove = Array.from(document.querySelectorAll("dialog[open], .app.dialog:not([hidden])")).some(dialog =>
        dialog.matches(":modal") || Number(/** @type {HTMLElement} */ (dialog).style?.zIndex ?? "") > Number(this.element?.style?.zIndex ?? "")
      );
      if (dialogAbove) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (graphOpen) this.#closeGraph();
      else if (clearQuery) this.#clearSearch();
      else this.#closeDetails();
      return;
    }
    if (state.graphOpen) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "/" || isEditableTarget(event.target)) return;
    if (active !== document.body && !this.element?.contains(active)) return;
    event.preventDefault();
    els.search.focus();
  }

  /**
   * @param {string} action
   * @param {InteractiveElement} target
   */
  async #handleAction(action, target) {
    const state = this.#requireState();
    switch (action) {
      case "clear-search":
        this.#clearSearch();
        break;
      case "reset-filters":
        this.#resetFilters();
        break;
      case "view-grouped":
        if (state.viewMode !== "grouped") {
          state.viewMode = "grouped";
          this.#renderViewControls();
          this.#renderCatalog();
        }
        break;
      case "view-flat":
        if (state.viewMode !== "flat") {
          state.viewMode = "flat";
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
        state.starredCollapsed = !state.starredCollapsed;
        this.#renderStarred();
        break;
      case "focus-group":
        this.#focusGroup(target.dataset.groupId);
        break;
      case "open-graph": {
        const {catalog, selectedId, pinned} = state;
        /** @type {GraphScope} */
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
        const groupId = target.dataset.groupId ?? null;
        const group = state.catalog.groups.find(item => item.id === groupId);
        if (!group) break;
        const targetId = state.selectedId && group.memberIds.has(state.selectedId)
          ? state.selectedId
          : (group.anchorIds[0] ?? group.items[0]?.id ?? null);
        this.#openGraph({scope: "group", groupId, selectedId: targetId, triggerEl: target});
        break;
      }
      case "open-graph-module": {
        const id = target.dataset.nodeId ?? null;
        const groupId = id ? (state.catalog.moduleGroupId?.get(id) ?? null) : null;
        this.#openGraph({scope: "focus", selectedId: id, groupId, triggerEl: target});
        break;
      }
      case "close-graph":
        this.#closeGraph();
        break;
      case "scope-group":
        if (state.graphGroupId) {
          state.scope = "group";
          this.#refreshGraph();
          this.#renderGraphSelection();
          this.#syncGraphControls();
        }
        break;
      case "scope-all":
        state.scope = "all";
        this.#refreshGraph();
        this.#renderGraphSelection();
        this.#syncGraphControls();
        break;
      case "scope-focus": {
        state.scope = "focus";
        if (!state.selectedId || !state.catalog.entries.has(state.selectedId)) {
          const focus = pickFocusEntry(state.catalog, state.pinned);
          if (focus) state.selectedId = focus.id;
        }
        this.#refreshAll({preserveScroll: true});
        break;
      }
      case "scope-pinned":
        state.scope = "pinned";
        this.#refreshGraph();
        this.#renderGraphSelection();
        this.#syncGraphControls();
        break;
      case "toggle-isolated":
        state.showIsolated = !state.showIsolated;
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
        if (state.selectedId) {
          state.scope = "focus";
          this.#refreshGraph();
          this.#renderGraphSelection();
          this.#syncGraphControls();
        }
        break;
      case "locate-selection": {
        const id = state.selectedId;
        this.#closeGraph();
        if (id) this.#select(id, {expandGroup: true, scroll: true, animate: true, pulse: true});
        break;
      }
      case "open-native":
        new foundry.applications.sidebar.apps.ModuleManagement().render({force: true});
        break;
      case "disable-cold-vault":
        await this.#requestDisableColdVault();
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
        if (target.dataset.nodeId) {
          this.#select(target.dataset.nodeId, {expandGroup: true, scroll: true, animate: true, pulse: true});
        }
        break;
      default:
        break;
    }
  }

  #clearSearch() {
    const state = this.#requireState();
    const els = this.#requireEls();
    state.query = "";
    els.search.value = "";
    els.clear.hidden = true;
    els.kbdHint.hidden = false;
    this.#refreshResults();
    els.search.focus();
  }

  #resetFilters() {
    this.#requireState().filter = "all";
    this.#clearSearch();
  }

  #isFiltered() {
    const state = this.#requireState();
    return Boolean(state.query.trim() || state.filter !== "all");
  }

  /** @param {string | undefined} groupId */
  #toggleGroup(groupId) {
    if (!groupId) return;
    const state = this.#requireState();
    const els = this.#requireEls();
    if (this.#isFiltered()) return;
    if (state.collapsedGroups.has(groupId)) state.collapsedGroups.delete(groupId);
    else state.collapsedGroups.add(groupId);
    this.#renderViewControls();
    this.#renderCatalog();
    /** @type {HTMLElement | null} */ (els.groups.querySelector(`[data-group-id="${CSS.escape(groupId)}"] [data-action="toggle-group"]`))?.focus({preventScroll: true});
  }

  #toggleCollapseAll() {
    const state = this.#requireState();
    if (this.#isFiltered() || state.viewMode !== "grouped") return;
    const ids = state.grouped.map(group => group.id);
    const allCollapsed = ids.length > 0 && ids.every(id => state.collapsedGroups.has(id));
    if (allCollapsed) {
      state.collapsedGroups.clear();
    } else {
      for (const id of ids) state.collapsedGroups.add(id);
    }
    this.#renderViewControls();
    this.#renderCatalog();
  }

  /** @param {string | undefined} groupId */
  #focusGroup(groupId) {
    if (!groupId) return;
    const state = this.#requireState();
    const els = this.#requireEls();
    const needsRender = state.viewMode !== "grouped" || state.collapsedGroups.has(groupId);
    state.viewMode = "grouped";
    state.collapsedGroups.delete(groupId);
    if (needsRender) {
      this.#renderViewControls();
      this.#renderCatalog();
    }
    const card = /** @type {HTMLElement | null} */ (els.groups.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`));
    this.#scrollGroupIntoView(card, {animate: true});
  }

  /* -------------------------------------------- */
  /*  Refresh orchestration                       */
  /* -------------------------------------------- */

  /**
   * @param {{
   *   preserveScroll?: boolean,
   *   anchorId?: string | null,
   *   anchorZone?: "starred" | "catalog" | null
   * }} [options]
   */
  #refreshAll({preserveScroll = false, anchorId = null, anchorZone = null} = {}) {
    const state = this.#requireState();
    const scrollSnapshot = preserveScroll ? this.#captureMainScrollSnapshot(anchorId, anchorZone) : null;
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
    this.#renderColdStrip();
    this.#renderStarred();
    this.#renderCatalog();
    this.#renderDetails();
    this.#renderFooter();
    if (scrollSnapshot) this.#restoreMainScrollSnapshot(scrollSnapshot);
    if (state.graphOpen) {
      this.#refreshGraph();
      this.#renderGraphSelection();
      this.#syncGraphControls();
    }
  }

  /**
   * @param {string | null} anchorId
   * @param {"starred" | "catalog" | null} anchorZone
   * @returns {MainScrollSnapshot | null}
   */
  #captureMainScrollSnapshot(anchorId, anchorZone) {
    const els = this.#requireEls();
    const main = els.main;
    if (!main) return null;
    const scrollTop = main.scrollTop;
    const mainRect = main.getBoundingClientRect();
    /** @type {MainScrollAnchor[]} */
    const anchors = [];
    if (mainRect.height > 0) {
      if (anchorId && anchorZone === "starred" && !els.starred.hidden && !els.starredGrid.hidden) {
        const card = /** @type {HTMLElement | null} */ (
          els.starredGrid.querySelector(`.mm-starred-card[data-node-id="${CSS.escape(anchorId)}"]`)
        );
        const rect = card?.getBoundingClientRect();
        if (rect && rect.height > 0) {
          anchors.push({zone: "starred", id: anchorId, relTop: rect.top - mainRect.top});
        }
      }
      /** @type {number | null} */
      let anchorTop = null;
      if (anchorId && anchorZone === "catalog") {
        const row = /** @type {HTMLElement | null} */ (
          els.catalog.querySelector(`.mm-row[data-node-id="${CSS.escape(anchorId)}"]`)
        );
        const rect = row?.getBoundingClientRect();
        if (rect && rect.height > 0) {
          anchorTop = rect.top;
          anchors.push({zone: "row", id: anchorId, relTop: rect.top - mainRect.top});
        }
      }
      if (scrollTop > 0 || anchorZone === "catalog") {
        /** @type {MainScrollAnchor[]} */
        const above = [];
        /** @type {MainScrollAnchor[]} */
        const below = [];
        for (const node of els.catalog.querySelectorAll(".mm-row")) {
          const row = /** @type {HTMLElement} */ (node);
          const id = row.dataset.nodeId;
          if (!id || (anchorZone === "catalog" && id === anchorId)) continue;
          const rect = row.getBoundingClientRect();
          if (rect.height <= 0 || rect.bottom <= mainRect.top || rect.top >= mainRect.bottom) continue;
          const item = /** @type {MainScrollAnchor} */ ({zone: "row", id, relTop: rect.top - mainRect.top});
          if (anchorTop !== null && rect.top < anchorTop) above.push(item);
          else below.push(item);
        }
        if (anchorTop !== null) {
          above.reverse();
          anchors.push(...above, ...below);
        } else {
          anchors.push(...below);
        }
        for (const node of els.groups.querySelectorAll(".mm-group")) {
          const group = /** @type {HTMLElement} */ (node);
          const id = group.dataset.groupId;
          if (!id) continue;
          const rect = group.getBoundingClientRect();
          if (rect.height <= 0 || rect.bottom <= mainRect.top || rect.top >= mainRect.bottom) continue;
          anchors.push({zone: "group", id, relTop: rect.top - mainRect.top});
        }
      }
    }
    return {scrollTop, anchors};
  }

  /** @param {MainScrollSnapshot} snapshot */
  #restoreMainScrollSnapshot(snapshot) {
    const state = this.#requireState();
    const els = this.#requireEls();
    const main = els.main;
    if (!main) return;
    const mainRect = main.getBoundingClientRect();
    if (snapshot.anchors.length && mainRect.height > 0) {
      for (const anchor of snapshot.anchors) {
        /** @type {HTMLElement | null} */
        let target = null;
        if (anchor.zone === "starred") {
          if (!els.starred.hidden && !els.starredGrid.hidden) {
            target = /** @type {HTMLElement | null} */ (
              els.starredGrid.querySelector(`.mm-starred-card[data-node-id="${CSS.escape(anchor.id)}"]`)
            );
          }
        } else if (anchor.zone === "row") {
          target = /** @type {HTMLElement | null} */ (
            els.catalog.querySelector(`.mm-row[data-node-id="${CSS.escape(anchor.id)}"]`)
          );
        } else if (anchor.zone === "group" && !els.groups.hidden) {
          target = /** @type {HTMLElement | null} */ (
            els.groups.querySelector(`.mm-group[data-group-id="${CSS.escape(anchor.id)}"]`)
          );
        }
        const afterRect = target?.getBoundingClientRect();
        if (!afterRect || afterRect.height <= 0) continue;
        const delta = (afterRect.top - mainRect.top) - anchor.relTop;
        if (Math.abs(delta) >= 0.5) {
          main.scrollTop = Math.max(0, main.scrollTop + delta);
        }
        return;
      }
    }
    if (state.selection.matched.length > 0 && main.scrollTop !== snapshot.scrollTop) {
      const hasScrollBox = main.scrollHeight > 0 || main.clientHeight > 0;
      const maxScroll = Math.max(0, main.scrollHeight - main.clientHeight);
      main.scrollTop = hasScrollBox ? Math.max(0, Math.min(maxScroll, snapshot.scrollTop)) : snapshot.scrollTop;
    }
  }

  #refreshResults() {
    this.#refreshAll();
  }

  #renderFilters() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const {counts, filter} = state;
    const focusWasInside = els.filters.contains(document.activeElement);
    const filters = els.filters;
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
    if (focusWasInside) {
      /** @type {HTMLElement | null} */ (filters.querySelector('[aria-pressed="true"]'))?.focus({preventScroll: true});
    }
  }

  #renderViewControls() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const grouped = state.viewMode === "grouped";
    els.viewGrouped.classList.toggle("is-active", grouped);
    els.viewGrouped.setAttribute("aria-pressed", String(grouped));
    els.viewFlat.classList.toggle("is-active", !grouped);
    els.viewFlat.setAttribute("aria-pressed", String(!grouped));

    const canCollapse = grouped && !this.#isFiltered() && state.grouped.length > 0;
    const collapseAll = els.collapseAll;
    collapseAll.hidden = !canCollapse;
    if (canCollapse) {
      const allCollapsed = state.grouped.every(group => state.collapsedGroups.has(group.id));
      const label = allCollapsed ? l("Groups.ExpandAll") : l("Groups.CollapseAll");
      collapseAll.setAttribute("aria-label", label);
      collapseAll.dataset.tooltip = label;
      const glyph = collapseAll.querySelector("i");
      if (glyph) glyph.className = allCollapsed ? "fa-solid fa-angles-down" : "fa-solid fa-angles-up";
    }
  }

  /**
   * @param {ColdVaultDisableSkipped} item
   * @returns {string}
   */
  #coldVaultSkippedMessage(item) {
    const blockers = listFormat(item.blockers.map(blocker => blocker.title));
    if (item.reason === "mandatory") return t("ColdVault.SkippedMandatory", {title: item.title});
    if (item.reason === "requiredByMandatory") {
      return t("ColdVault.SkippedRequiredByMandatory", {title: item.title, blockers});
    }
    return t("ColdVault.SkippedDependent", {title: item.title, blockers});
  }

  #renderColdStrip() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const strip = els.coldStrip;
    strip.replaceChildren();
    if (!state.coldVaultMap?.size) {
      strip.hidden = true;
      return;
    }
    const plan = planDisableColdVault(state.catalog, state.draft, {coldVault: state.coldVault});
    if (!plan.targets.length && !plan.skipped.length) {
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    const info = element("div", "mm-cold-strip__info");
    info.append(icon("fa-solid fa-snowflake"));
    if (plan.targets.length) {
      info.append(element("span", "mm-cold-strip__text", plural(plan.targets.length, "ColdVault.ActiveSummaryOne", "ColdVault.ActiveSummary", {
        packCount: plan.totalPacks,
        entryCount: plan.totalEntries
      })));
    }
    if (plan.skipped.length) {
      info.append(element("span", "mm-cold-strip__skipped", t("ColdVault.SkippedMeta", {count: plan.skipped.length})));
    }
    strip.append(info);
    if (state.editable && plan.targets.length) {
      const btn = button({
        action: "disable-cold-vault",
        iconClass: "fa-solid fa-power-off",
        label: plural(plan.targets.length, "ColdVault.DisableAllOne", "ColdVault.DisableAll"),
        className: "mm-button mm-cold-strip__btn"
      });
      btn.disabled = state.busy;
      strip.append(btn);
    }
  }

  /* -------------------------------------------- */
  /*  Starred shelf                               */
  /* -------------------------------------------- */

  /**
   * @param {HTMLElement | null | undefined} container
   * @param {Element | null} [active]
   * @returns {ZoneFocus | null}
   */
  #captureZoneFocus(container, active = document.activeElement) {
    if (!active || !container?.contains(active)) return null;
    const activeEl = /** @type {InteractiveElement} */ (active);
    const control = activeEl.dataset?.control;
    const id = activeEl.dataset?.nodeId ?? closestInteractive(activeEl, "[data-node-id]")?.dataset.nodeId;
    const groupId = activeEl.dataset?.groupId ?? closestInteractive(activeEl, "[data-group-id]")?.dataset.groupId;
    return control ? {control, id: id ?? null, groupId: groupId ?? null} : null;
  }

  /**
   * @param {HTMLElement | null | undefined} container
   * @param {ZoneFocus | null | undefined} focus
   * @returns {boolean}
   */
  #restoreZoneFocus(container, focus) {
    if (!container || !focus || (!focus.id && !focus.groupId)) return false;
    const key = focus.id ? "node" : "group";
    const id = CSS.escape(focus.id ?? focus.groupId ?? "");
    const target = /** @type {InteractiveElement | null} */ (
      container.querySelector(`[data-${key}-id="${id}"][data-control="${CSS.escape(focus.control)}"]`)
    );
    target?.focus({preventScroll: true});
    return Boolean(target && target === document.activeElement);
  }

  #renderStarred() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const {catalog, pinned, draft, report, filter, starredCollapsed, selectedId} = state;
    const section = els.starred;
    const grid = els.starredGrid;

    const entries = [...pinned]
      .map(id => catalog.entries.get(id))
      .filter(/** @returns {entry is ModuleEntry} */ entry => Boolean(entry))
      .sort((a, b) => a.title.localeCompare(b.title, catalog.locale));

    if (!entries.length || filter === "pinned") {
      section.hidden = true;
      grid.replaceChildren();
      return;
    }

    section.hidden = false;
    section.classList.toggle("is-collapsed", starredCollapsed);
    grid.hidden = starredCollapsed;
    els.starredToggle.setAttribute("aria-expanded", String(!starredCollapsed));
    const toggleIcon = els.starredToggle.querySelector("i");
    if (toggleIcon) toggleIcon.className = starredCollapsed ? "fa-solid fa-chevron-right" : "fa-solid fa-chevron-down";

    els.starredCount.textContent = String(entries.length);

    if (starredCollapsed) {
      grid.replaceChildren();
      return;
    }

    const existingCards = Array.from(grid.children);
    const canSyncInPlace = existingCards.length === entries.length && existingCards.every((node, index) => {
      const card = /** @type {HTMLElement} */ (node);
      return card.classList.contains("mm-starred-card") && card.dataset.nodeId === entries[index].id;
    });

    if (canSyncInPlace) {
      for (const [index, entry] of entries.entries()) {
        const card = /** @type {HTMLElement} */ (existingCards[index]);
        const active = getState(draft, entry.id);
        const info = report.get(entry.id);
        const errors = info?.errorCount ?? 0;
        const warnings = info?.warningCount ?? 0;
        card.classList.toggle("is-selected", entry.id === selectedId);
        card.classList.toggle("is-inactive", !active);
        card.classList.toggle("has-error", errors > 0);
        card.classList.toggle("has-warning", !errors && warnings > 0);
        card.querySelector(".mm-starred-card__main")?.setAttribute("aria-current", String(entry.id === selectedId));
        const switchLabel = /** @type {HTMLElement | null} */ (card.querySelector(".mm-row__switch"));
        if (switchLabel) this.#syncModuleSwitch(switchLabel, entry, active);
      }
      return;
    }

    const focus = this.#captureZoneFocus(els.starred);
    grid.replaceChildren();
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

  /** @param {string} id */
  #groupForModule(id) {
    const state = this.#requireState();
    const groupId = state.catalog.moduleGroupId?.get(id);
    if (!groupId) return null;
    return state.catalog.groups.find(group => group.id === groupId) ?? null;
  }

  /**
   * @param {ProjectedModuleGroup | import('../../types/catalog.d.ts').ModuleGroup | null | undefined} group
   * @returns {string}
   */
  #groupDisplayTitle(group) {
    if (!group) return "";
    if (group.kind === "libraries") return l("Groups.LibrariesTitle");
    if (group.kind === "standalone") return l("Groups.StandaloneTitle");
    return group.title ?? "";
  }

  /**
   * @param {boolean} isFiltered
   * @returns {boolean}
   */
  #canSyncCatalogInPlace(isFiltered) {
    const state = this.#requireState();
    const els = this.#requireEls();
    if (state.query !== this.#renderedCatalogQuery) return false;
    if (!state.selection.matched.length || !els.listEmpty.hidden) return false;
    if (state.viewMode === "grouped") {
      if (els.groups.hidden || !els.flatList.hidden) return false;
      const sections = els.groups.children;
      if (sections.length !== state.grouped.length) return false;
      for (const [index, group] of state.grouped.entries()) {
        const section = /** @type {HTMLElement} */ (sections[index]);
        const isCollapsed = !isFiltered && state.collapsedGroups.has(group.id);
        if (section.dataset.groupId !== group.id) return false;
        if (section.classList.contains("is-collapsed") !== isCollapsed) return false;
        const list = section.querySelector(".mm-group__list");
        if (!list) return false;
        if (isCollapsed) continue;
        const expectedItems = group.items.filter(item => Boolean(item.entry));
        const rows = list.children;
        if (rows.length !== expectedItems.length) return false;
        for (const [rowIndex, item] of expectedItems.entries()) {
          const row = /** @type {HTMLElement} */ (rows[rowIndex]);
          if (row.dataset.nodeId !== item.id) return false;
          if (row.dataset.depth !== String(item.effectiveDepth)) return false;
          if (row.classList.contains("has-children") !== item.hasDisplayedChildren) return false;
          if (Boolean(row.querySelector(".mm-row__breadcrumb")) !== item.parentHidden) return false;
          const tree = row.querySelector(".mm-tree");
          if (!tree || tree.children.length !== item.treeGuides.length) return false;
          for (const [segIndex, guide] of item.treeGuides.entries()) {
            if (!tree.children[segIndex].classList.contains(`mm-tree__seg--${guide}`)) return false;
          }
        }
      }
      return true;
    }
    if (els.flatList.hidden || !els.groups.hidden) return false;
    const rows = els.flatList.children;
    if (rows.length !== state.selection.matched.length) return false;
    for (const [index, entry] of state.selection.matched.entries()) {
      const row = /** @type {HTMLElement} */ (rows[index]);
      if (row.dataset.nodeId !== entry.id) return false;
    }
    return true;
  }

  #renderCatalog() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const {viewMode, selection, grouped, pinned, filter} = state;
    const isFiltered = this.#isFiltered();
    const matched = selection.matched;
    const relations = this.#selectionRelations();

    if (this.#canSyncCatalogInPlace(isFiltered)) {
      if (viewMode === "grouped") {
        const sections = els.groups.children;
        for (const [index, group] of grouped.entries()) {
          const section = /** @type {HTMLElement} */ (sections[index]);
          const isCollapsed = !isFiltered && state.collapsedGroups.has(group.id);
          this.#syncGroupHeader(section, group, isCollapsed);
          if (isCollapsed) continue;
          const rows = section.querySelector(".mm-group__list")?.children;
          if (!rows) continue;
          let rowIndex = 0;
          for (const item of group.items) {
            if (!item.entry) continue;
            const row = /** @type {HTMLElement | undefined} */ (rows[rowIndex++]);
            if (row) this.#syncRow(row, item.entry, relations);
          }
        }
      } else {
        const rows = els.flatList.children;
        for (const [index, entry] of matched.entries()) {
          const row = /** @type {HTMLElement | undefined} */ (rows[index]);
          if (row) this.#syncRow(row, entry, relations);
        }
      }
      return;
    }

    const focus = this.#captureZoneFocus(els.catalog);
    const groupsEl = els.groups;
    const flatEl = els.flatList;
    const emptyEl = els.listEmpty;

    groupsEl.replaceChildren();
    flatEl.replaceChildren();
    emptyEl.replaceChildren();

    if (!matched.length) {
      groupsEl.hidden = true;
      flatEl.hidden = true;
      emptyEl.hidden = false;
      this.#renderedCatalogQuery = state.query;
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
    if (viewMode === "grouped") {
      groupsEl.hidden = false;
      flatEl.hidden = true;
      const fragment = document.createDocumentFragment();
      for (const group of grouped) {
        fragment.append(this.#buildGroupCard(group, relations));
      }
      groupsEl.append(fragment);
      this.#renderedCatalogQuery = state.query;
      this.#restoreZoneFocus(groupsEl, focus);
    } else {
      groupsEl.hidden = true;
      flatEl.hidden = false;
      const fragment = document.createDocumentFragment();
      for (const entry of matched) {
        fragment.append(this.#buildRow(entry, {relations}));
      }
      flatEl.append(fragment);
      this.#renderedCatalogQuery = state.query;
      this.#restoreZoneFocus(flatEl, focus);
    }
  }

  /**
   * @param {ProjectedModuleGroup} group
   * @param {{ groupId: string | undefined, upstream: Set<string>, downstream: Set<string> | undefined } | null} relations
   * @returns {HTMLElement}
   */
  #buildGroupCard(group, relations) {
    const state = this.#requireState();
    const isCollapsed = !this.#isFiltered() && state.collapsedGroups.has(group.id);
    const title = this.#groupDisplayTitle(group);

    const section = element("section", `mm-group mm-group--${group.kind}`);
    section.dataset.groupId = group.id;

    const head = element("header", "mm-group__head");
    const toggle = element("button", "mm-group__toggle");
    toggle.type = "button";
    toggle.dataset.action = "toggle-group";
    toggle.dataset.groupId = group.id;
    toggle.dataset.control = "group-toggle";
    toggle.append(icon("fa-solid fa-chevron-down mm-group__chevron"));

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
    toggle.append(titleWrap);
    head.append(toggle);

    const headRight = element("div", "mm-group__right");
    headRight.append(element("span", "mm-group__ratio"));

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
    if (!isCollapsed) {
      const fragment = document.createDocumentFragment();
      for (const item of group.items) {
        if (!item.entry) continue;
        fragment.append(this.#buildRow(item.entry, {item, relations}));
      }
      list.append(fragment);
    }
    section.append(list);
    this.#syncGroupHeader(section, group, isCollapsed);
    return section;
  }

  /**
   * @param {HTMLElement} section
   * @param {ProjectedModuleGroup} group
   * @param {boolean} isCollapsed
   */
  #syncGroupHeader(section, group, isCollapsed) {
    const {catalog} = this.#requireState();
    const title = this.#groupDisplayTitle(group);
    const {activeCount, totalCount, pinnedCount, errorCount, modifiedCount} = group.stats;
    const ratioLabel = t("Groups.RatioTooltip", {active: activeCount, total: totalCount});

    section.classList.toggle("is-collapsed", isCollapsed);
    const list = /** @type {HTMLElement | null} */ (section.querySelector(".mm-group__list"));
    if (list) list.hidden = isCollapsed;

    const toggle = /** @type {HTMLButtonElement | null} */ (section.querySelector(".mm-group__toggle"));
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(!isCollapsed));
      toggle.setAttribute("aria-label", t("Groups.Toggle", {title}));
      const chevron = toggle.querySelector(".mm-group__chevron");
      if (chevron) {
        chevron.className = isCollapsed ? "fa-solid fa-chevron-right mm-group__chevron" : "fa-solid fa-chevron-down mm-group__chevron";
      }

      const summary = [ratioLabel];
      if (group.externalDeps.length) {
        const names = group.externalDeps.map(id => catalog.entries.get(id)?.title ?? id);
        summary.push(t("Groups.ExternalDeps", {list: listFormat(names)}));
      }
      if (group.externalReferenceCount) {
        summary.push(t("Groups.UsedAcrossGroups", {count: group.externalReferenceCount}));
      }

      const titleWrap = toggle.querySelector(".mm-group__heading");
      if (titleWrap) {
        for (const pill of titleWrap.querySelectorAll(".mm-group__pill")) pill.remove();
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
      }

      setTextTooltip(toggle, [title, ...summary].join(" · "));
      toggle.setAttribute("aria-description", summary.join(" · "));
    }

    const ratio = /** @type {HTMLElement | null} */ (section.querySelector(".mm-group__ratio"));
    if (ratio) {
      ratio.textContent = `${activeCount}/${totalCount}`;
      ratio.dataset.tooltip = ratioLabel;
    }
  }

  /**
   * @param {ModuleEntry} entry
   * @param {{
   *   item?: ProjectedGroupItem | null,
   *   relations?: { groupId: string | undefined, upstream: Set<string>, downstream: Set<string> | undefined } | null
   * }} [options]
   * @returns {HTMLLIElement}
   */
  #buildRow(entry, {item = null, relations = null} = {}) {
    const {catalog, draft} = this.#requireState();
    const active = getState(draft, entry.id);

    const row = element("li", "mm-row");
    row.dataset.nodeId = entry.id;
    row.dataset.depth = String(item?.effectiveDepth ?? 0);
    if (item?.hasDisplayedChildren) row.classList.add("has-children");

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
      const parentTitle = (item.parentId ? catalog.entries.get(item.parentId)?.title : undefined) ?? item.parentId ?? "";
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
      element("span", "mm-row__statuses"),
      this.#buildModuleActions(entry.id, "row")
    );
    this.#syncRow(row, entry, relations);
    return row;
  }

  /**
   * @param {HTMLElement} row
   * @param {ModuleEntry} entry
   * @param {{ groupId: string | undefined, upstream: Set<string>, downstream: Set<string> | undefined } | null} relations
   */
  #syncRow(row, entry, relations) {
    const {catalog, draft, selectedId} = this.#requireState();
    const active = getState(draft, entry.id);
    const isSelected = entry.id === selectedId;
    const sameGroup = Boolean(!isSelected && relations && relations.groupId === catalog.moduleGroupId.get(entry.id));

    row.classList.toggle("is-inactive", !active);
    row.classList.toggle("is-selected", isSelected);
    row.classList.toggle("is-upstream", Boolean(sameGroup && relations?.upstream.has(entry.id)));
    row.classList.toggle("is-downstream", Boolean(sameGroup && relations?.downstream?.has(entry.id)));
    row.querySelector(".mm-row__main")?.setAttribute("aria-current", String(isSelected));

    const switchLabel = /** @type {HTMLElement | null} */ (row.querySelector(".mm-row__switch"));
    if (switchLabel) this.#syncModuleSwitch(switchLabel, entry, active);

    const statuses = row.querySelector(".mm-row__statuses");
    if (statuses) statuses.replaceChildren(...this.#buildRowStatus(entry, active).childNodes);

    const pin = /** @type {HTMLButtonElement | null} */ (row.querySelector(".mm-row__pin"));
    if (pin) this.#syncPinButton(pin, entry.id);
  }

  /**
   * @param {ModuleEntry} entry
   * @param {boolean} active
   * @param {string} control
   * @returns {HTMLLabelElement}
   */
  #buildModuleSwitch(entry, active, control) {
    const switchLabel = element("label", "mm-row__switch");
    const input = element("input");
    input.type = "checkbox";
    input.dataset.action = "toggle-module";
    input.dataset.nodeId = entry.id;
    input.dataset.control = control;
    switchLabel.append(input, element("span", "mm-row__switch-track"));
    this.#syncModuleSwitch(switchLabel, entry, active);
    return switchLabel;
  }

  /**
   * @param {HTMLElement} switchLabel
   * @param {ModuleEntry} entry
   * @param {boolean} active
   */
  #syncModuleSwitch(switchLabel, entry, active) {
    const {editable, busy} = this.#requireState();
    const input = /** @type {HTMLInputElement | null} */ (switchLabel.querySelector('input[data-action="toggle-module"]'));
    if (!input) return;
    input.checked = active;
    input.disabled = !editable || busy || entry.mandatory || (!active && (!entry.systemSupported || entry.coreIncompatible));
    input.setAttribute("aria-label", active ? t("Row.DisableTitle", {title: entry.title}) : t("Row.EnableTitle", {title: entry.title}));
    let title = active ? l("Row.Disable") : l("Row.Enable");
    if (entry.mandatory) title = l("Row.Required");
    else if (!editable) title = l("Row.ReadOnly");
    else if (input.disabled && !busy) title = this.#firstBlockingIssue(entry);
    switchLabel.title = title;
  }

  /** @param {string} id */
  #syncSwitchState(id) {
    const state = this.#requireState();
    const els = this.#requireEls();
    const entry = state.catalog.entries.get(id);
    if (!entry) return;
    const active = getState(state.draft, id);
    const selector = `input[data-action="toggle-module"][data-node-id="${CSS.escape(id)}"]`;
    for (const node of els.shell.querySelectorAll(selector)) {
      const switchLabel = /** @type {HTMLElement | null} */ (node.closest(".mm-row__switch, .mm-details-switch"));
      if (switchLabel) this.#syncModuleSwitch(switchLabel, entry, active);
      else /** @type {HTMLInputElement} */ (node).checked = active;
    }
  }

  /**
   * @param {ModuleEntry} entry
   * @param {string} className
   * @param {string} control
   * @returns {HTMLButtonElement}
   */
  #buildModuleTitle(entry, className, control) {
    const state = this.#requireState();
    const main = element("button", className);
    main.type = "button";
    main.dataset.nodeId = entry.id;
    main.dataset.control = control;
    main.setAttribute("aria-label", t("Row.Open", {title: entry.title}));
    main.setAttribute("aria-current", String(entry.id === state.selectedId));
    setTextTooltip(main, [entry.id, versionLabel(entry.version)].filter(Boolean).join(" · "));
    return main;
  }

  /**
   * @param {ModuleEntry} entry
   * @param {boolean} active
   * @returns {HTMLSpanElement}
   */
  #buildRowStatus(entry, active) {
    const state = this.#requireState();
    const status = element("span", "mm-row__statuses");
    const info = state.report.get(entry.id);
    if (entry.mandatory) status.append(this.#statusIcon("required", l("Row.Required"), "fa-solid fa-lock"));
    if (active !== entry.configured) {
      status.append(this.#statusIcon("unsaved", active ? l("Row.UnsavedEnable") : l("Row.UnsavedDisable"), "fa-solid fa-pen"));
    } else if (entry.configured !== entry.active) {
      status.append(this.#statusIcon("pending", l("Row.PendingReload"), "fa-solid fa-clock"));
    }
    const error = info?.issues.find(issue => issue.severity === "error");
    if (error) {
      const message = issueText(error);
      const label = info && info.errorCount > 1 ? t("Row.MoreErrors", {message, count: info.errorCount}) : message;
      status.append(this.#statusIcon("error", label, "fa-solid fa-triangle-exclamation"));
    }
    const sealed = state.coldVaultMap?.get(entry.id) ?? null;
    if (sealed) {
      status.append(this.#statusIcon("cold-vault", coldVaultStatusTooltip(sealed, active), "fa-solid fa-snowflake"));
    }
    const warning = info?.issues.find(issue => issue.severity === "warning");
    if (warning) status.append(this.#statusIcon("warning", issueText(warning)));
    return status;
  }

  /**
   * @param {string} kind
   * @param {string} label
   * @param {string | null} [iconClass]
   * @returns {HTMLSpanElement}
   */
  #statusIcon(kind, label, iconClass = null) {
    const status = element("span", `mm-row__status mm-row__status--${kind}`);
    status.setAttribute("role", "img");
    status.setAttribute("aria-label", label);
    setTextTooltip(status, label);
    if (iconClass) status.append(icon(iconClass));
    return status;
  }

  /**
   * @param {HTMLButtonElement} pin
   * @param {string} id
   */
  #syncPinButton(pin, id) {
    const pinned = this.#requireState().pinned.has(id);
    const tooltip = pinned ? l("Pins.Unpin") : l("Pins.Pin");
    pin.classList.toggle("is-pinned", pinned);
    pin.setAttribute("aria-pressed", String(pinned));
    pin.dataset.tooltip = tooltip;
    pin.setAttribute("aria-label", tooltip);
    const glyph = pin.querySelector("i");
    if (glyph) glyph.className = pinned ? "fa-solid fa-star" : "fa-regular fa-star";
  }

  /**
   * @param {string} id
   * @param {string} context
   * @returns {HTMLSpanElement}
   */
  #buildModuleActions(id, context) {
    const starred = context === "starred";
    const pin = button({
      action: "toggle-pin",
      iconClass: "fa-regular fa-star",
      className: "mm-row__pin"
    });
    pin.dataset.nodeId = id;
    pin.dataset.control = starred ? "starred-pin" : "pin";
    this.#syncPinButton(pin, id);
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

  /**
   * @param {string} kind
   * @param {string} iconClass
   * @param {string} label
   * @returns {HTMLSpanElement}
   */
  #badge(kind, iconClass, label) {
    const badge = element("span", `mm-badge mm-badge--${kind}`, label);
    badge.prepend(icon(iconClass));
    return badge;
  }

  /**
   * @param {HTMLElement} container
   * @param {string} text
   * @param {string[]} tokens
   */
  #appendHighlighted(container, text, tokens) {
    if (!tokens.length) {
      container.textContent = text;
      return;
    }
    const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
    /** @type {Array<[number, number]>} */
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
    /** @type {Array<[number, number]>} */
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([range[0], range[1]]);
    }
    let cursor = 0;
    for (const [start, end] of merged) {
      if (start > cursor) container.append(document.createTextNode(text.slice(cursor, start)));
      container.append(element("mark", "", text.slice(start, end)));
      cursor = end;
    }
    if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)));
  }

  /** @returns {string[]} */
  #queryTokens() {
    const normalized = String(this.#requireState().query ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/\s+/g, " ").trim();
    return normalized ? normalized.split(" ").filter(Boolean) : [];
  }

  #selectionRelations() {
    const {catalog, selectedId} = this.#requireState();
    if (!selectedId) return null;
    const selectedEntry = catalog.entries.get(selectedId);
    if (!selectedEntry) return null;
    return {
      groupId: catalog.moduleGroupId.get(selectedId),
      upstream: new Set(selectedEntry.requires.filter(relation => relation.installed).map(relation => relation.id)),
      downstream: catalog.dependents.get(selectedId)
    };
  }

  #syncSelection() {
    const {catalog, selectedId} = this.#requireState();
    const els = this.#requireEls();
    const relations = this.#selectionRelations();
    for (const node of els.starredGrid.querySelectorAll(".mm-starred-card")) {
      const card = /** @type {HTMLElement} */ (node);
      const id = card.dataset.nodeId;
      const isSelected = Boolean(id && id === selectedId);
      card.classList.toggle("is-selected", isSelected);
      card.querySelector(".mm-starred-card__main")?.setAttribute("aria-current", String(isSelected));
    }
    for (const node of els.catalog.querySelectorAll(".mm-row")) {
      const row = /** @type {HTMLElement} */ (node);
      const id = row.dataset.nodeId;
      const isSelected = Boolean(id && id === selectedId);
      const sameGroup = Boolean(!isSelected && id && relations && relations.groupId === catalog.moduleGroupId.get(id));
      row.classList.toggle("is-selected", isSelected);
      row.classList.toggle("is-upstream", Boolean(sameGroup && id && relations?.upstream.has(id)));
      row.classList.toggle("is-downstream", Boolean(sameGroup && id && relations?.downstream?.has(id)));
      row.querySelector(".mm-row__main")?.setAttribute("aria-current", String(isSelected));
    }
  }

  /**
   * @param {string} id
   * @param {{ animate?: boolean, pulse?: boolean }} [options]
   * @returns {boolean}
   */
  #scrollListTo(id, {animate = true, pulse = false} = {}) {
    const els = this.#requireEls();
    const row = /** @type {HTMLElement | null} */ (els.catalog.querySelector(`.mm-row[data-node-id="${CSS.escape(id)}"]`));
    const main = els.main;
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

  /**
   * @param {HTMLElement | null} card
   * @param {{ animate?: boolean }} [options]
   */
  #scrollGroupIntoView(card, {animate = true} = {}) {
    const main = this.#requireEls().main;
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

  /** @param {HTMLElement | null} row */
  #pulseRow(row) {
    if (!row || prefersReducedMotion()) return;
    const els = this.#requireEls();
    clearTimeout(this.#arriveTimer);
    this.#arriveTimer = undefined;
    for (const active of els.catalog.querySelectorAll(".mm-row.is-arriving")) {
      active.classList.remove("is-arriving");
    }
    void row.offsetWidth;
    row.classList.add("is-arriving");
    this.#arriveTimer = setTimeout(() => {
      row.classList.remove("is-arriving");
      this.#arriveTimer = undefined;
    }, 520);
  }

  /** @returns {HTMLElement | null} */
  #findCatalogViewportAnchor() {
    const els = this.#requireEls();
    const main = els.main;
    if (!main || main.scrollTop <= 0) return null;
    const mainRect = main.getBoundingClientRect();
    if (mainRect.height <= 0) return null;
    for (const row of els.catalog.querySelectorAll(".mm-row")) {
      const rect = row.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > mainRect.top) return /** @type {HTMLElement} */ (row);
    }
    return null;
  }

  /**
   * @param {string | null} id
   * @param {{
   *   expandGroup?: boolean,
   *   scroll?: boolean,
   *   animate?: boolean,
   *   pulse?: boolean,
   *   anchor?: InteractiveElement | null
   * }} [options]
   */
  #select(id, {expandGroup = false, scroll = false, animate = true, pulse = false, anchor = null} = {}) {
    const state = this.#requireState();
    const els = this.#requireEls();
    const prevSelectedId = state.selectedId;
    let expanded = false;
    if (expandGroup && id) {
      const groupId = state.catalog.moduleGroupId?.get(id);
      if (groupId) expanded = state.collapsedGroups.delete(groupId);
    }
    const changed = id !== prevSelectedId;
    if (!changed && !expanded && !scroll) return;

    const detailsLayoutChanging = Boolean(prevSelectedId) !== Boolean(id);
    const compensationAnchor = !scroll && !expanded && detailsLayoutChanging && anchor?.isConnected ? anchor : null;
    const beforeTop = compensationAnchor ? compensationAnchor.getBoundingClientRect().top : null;

    state.selectedId = id;
    if (expanded) {
      this.#renderViewControls();
      this.#renderCatalog();
    }
    this.#syncSelection();
    if (changed || (id && !els.details)) {
      this.#renderDetails();
      if (changed && els.details) els.details.scrollTop = 0;
    }

    if (compensationAnchor && compensationAnchor.isConnected && beforeTop !== null && els.main) {
      const afterTop = compensationAnchor.getBoundingClientRect().top;
      const delta = afterTop - beforeTop;
      if (Math.abs(delta) >= 0.5) {
        els.main.scrollTop = Math.max(0, els.main.scrollTop + delta);
      }
    }

    if (state.graphOpen) {
      if (state.scope === "focus") this.#refreshGraph();
      else this.#applyGraphHighlight();
      this.#renderGraphSelection();
    }
    if (id && scroll) this.#scrollListTo(id, {animate, pulse});
  }

  /* -------------------------------------------- */
  /*  On-demand Dependency Graph Modal            */
  /* -------------------------------------------- */

  /**
   * @param {{
   *   scope?: GraphScope | null,
   *   selectedId?: string | null,
   *   groupId?: string | null,
   *   triggerEl?: Element | null
   * }} [options]
   */
  #openGraph({scope = null, selectedId = undefined, groupId = undefined, triggerEl = null} = {}) {
    const state = this.#requireState();
    const els = this.#requireEls();
    const trigger = triggerEl ?? document.activeElement;
    state.graphReturnFocus = {
      trigger,
      replacement: this.#captureZoneFocus(els.shell, trigger)
    };
    if (groupId !== undefined) state.graphGroupId = groupId;
    if (selectedId !== undefined) state.selectedId = selectedId;
    if (scope) state.scope = scope;
    state.graphOpen = true;
    els.graphOverlay.hidden = false;
    els.graphOverlay.setAttribute("aria-hidden", "false");
    this.#renderStarred();
    this.#renderCatalog();
    this.#renderDetails();
    this.#syncGraphControls();
    this.#refreshGraph();
    this.#renderGraphSelection();
    els.mapCanvas?.focus({preventScroll: true});
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!this.rendered || !state.graphOpen) return;
        this.#refreshGraph();
        this.#fitGraph();
      });
    }
  }

  #closeGraph() {
    const state = this.#requireState();
    const els = this.#requireEls();
    if (!state.graphOpen) return;
    state.graphOpen = false;
    this.#drag = null;
    els.graphOverlay.hidden = true;
    els.graphOverlay.setAttribute("aria-hidden", "true");
    const {trigger, replacement} = state.graphReturnFocus ?? {trigger: null, replacement: null};
    state.graphReturnFocus = null;
    if (trigger?.isConnected) {
      /** @type {InteractiveElement} */ (trigger).focus?.({preventScroll: true});
      if (document.activeElement === trigger && els.shell.contains(trigger)) return;
    }
    if (!this.#restoreZoneFocus(els.shell, replacement)) els.search.focus({preventScroll: true});
  }

  #refreshGraph() {
    const state = this.#requireState();
    const els = this.#requireEls();
    if (!state.graphOpen) return;

    const group = state.graphGroupId
      ? state.catalog.groups.find(item => item.id === state.graphGroupId) ?? null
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
    } else if (signature !== this.#layoutSignature || !this.#positions) {
      this.#layoutSignature = signature;
      const layout = layoutGraph(graph.nodes, graph.edges, {aspectRatio});
      this.#positions = layout.positions;
      this.#bounds = layout.bounds;
      this.#view = fitViewport(layout.bounds, this.#canvasSize());
    }
    const activeEl = /** @type {InteractiveElement | null} */ (document.activeElement);
    const focused = activeEl?.dataset?.nodeId ?? closestInteractive(activeEl, "[data-node-id]")?.dataset.nodeId;
    els.graph.replaceChildren();
    els.mapStats.textContent = graph.nodes.length
      ? plural(graph.stats.nodes, "Graph.StatsOne", "Graph.Stats", {nodes: graph.stats.nodes, edges: graph.stats.edges})
      : "";
    this.#renderGraphNote(graph, group);
    this.#renderGraphEmpty(graph);
    if (!graph.nodes.length) {
      els.mapEmpty.hidden = false;
      els.viewport = null;
      return;
    }
    els.mapEmpty.hidden = true;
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
    els.viewport = viewport;
    const edgeLayer = svgElement("g", {class: "mm-graph__edges"});
    const nodeLayer = svgElement("g", {class: "mm-graph__nodes"});
    const positions = this.#positions;
    for (const edge of graph.edges) {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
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
      const position = positions.get(node.id);
      if (!position) continue;
      nodeLayer.append(this.#buildGraphNode(node, position));
    }
    viewport.append(edgeLayer, nodeLayer);
    els.graph.append(defs, viewport);
    this.#applyView();
    this.#applyGraphHighlight();
    if (focused && els.graph.contains(document.activeElement)) {
      /** @type {InteractiveElement | null} */ (els.graph.querySelector(`[data-node-id="${CSS.escape(focused)}"]`))?.focus({preventScroll: true});
    }
  }

  /**
   * @param {GraphViewNode} node
   * @param {PositionedNode} position
   * @returns {SVGGElement}
   */
  #buildGraphNode(node, position) {
    const state = this.#requireState();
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

  /**
   * @param {GraphViewNode} node
   * @param {boolean} active
   * @returns {string}
   */
  #nodeAriaLabel(node, active) {
    const state = this.#requireState();
    if (node.missing) return t("Graph.MissingNode", {title: node.title});
    const stateLabel = active ? l("State.Active") : l("State.Inactive");
    return t("Graph.NodeLabel", {
      title: node.title,
      state: stateLabel,
      requires: node.requires.length,
      dependents: catalogDependents(state.catalog, node.id)
    });
  }

  /**
   * @param {GraphViewNode} node
   * @param {boolean} active
   * @returns {string}
   */
  #nodeTitle(node, active) {
    const state = this.#requireState();
    if (node.missing) return t("Graph.MissingNode", {title: node.title});
    const parts = [`${node.title} · ${versionLabel(node.version)}`, active ? l("State.Active") : l("State.Inactive")];
    if (node.requires.length) parts.push(t("Graph.RequiresCount", {count: node.requires.length}));
    const dependents = catalogDependents(state.catalog, node.id);
    if (dependents) parts.push(plural(dependents, "Graph.DependentsCountOne", "Graph.DependentsCount"));
    return parts.join(" · ");
  }

  /**
   * @param {GraphViewResult} graph
   * @param {import('../../types/catalog.d.ts').ModuleGroup | null} [group]
   */
  #renderGraphNote(graph, group = null) {
    const state = this.#requireState();
    const note = this.#requireEls().mapNote;
    note.replaceChildren();
    if (graph.hiddenIsolated > 0) {
      note.append(element("span", "", t("Graph.HiddenIsolated", {count: graph.hiddenIsolated})));
      note.append(button({action: "toggle-isolated", label: l("Graph.Show"), className: "mm-inline-action"}));
    }
    if (graph.contextIds.size) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", t("Graph.Context", {count: graph.contextIds.size})));
    }
    if (state.scope === "group" && group) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", t("Graph.ScopeGroupNote", {title: this.#groupDisplayTitle(group)})));
    } else if (state.scope === "pinned") {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", l("Graph.ScopePinnedNote")));
    } else if (state.scope === "focus" && state.selectedId) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", t("Graph.FocusNote", {title: state.catalog.entries.get(state.selectedId)?.title ?? state.selectedId})));
    }
    if (state.scope === "all" && graph.nodes.length > 45) {
      if (note.childElementCount) note.append(element("span", "mm-note-sep", " · "));
      note.append(element("span", "", l("Graph.DenseHint")));
    }
  }

  /** @param {GraphViewResult} graph */
  #renderGraphEmpty(graph) {
    const state = this.#requireState();
    const empty = this.#requireEls().mapEmpty;
    empty.replaceChildren();
    if (graph.nodes.length) return;
    empty.hidden = false;
    empty.append(icon("fa-solid fa-diagram-project"));
    if (state.scope === "focus" && (!state.selectedId || !state.catalog.entries.has(state.selectedId))) {
      empty.append(element("p", "", l("Graph.NoFocus")));
      empty.append(button({action: "scope-all", label: l("Graph.ScopeAll"), className: "mm-button mm-button--quiet"}));
    } else if (state.scope === "pinned" && !state.pinned.size) {
      empty.append(element("p", "", l("Graph.NoPins")));
      empty.append(button({action: "scope-all", label: l("Graph.ScopeAll"), className: "mm-button mm-button--quiet"}));
    } else {
      empty.append(element("p", "", l("Graph.Empty")));
      empty.append(button({action: "scope-all", label: l("Graph.ScopeAll"), className: "mm-button mm-button--quiet"}));
    }
  }

  #renderGraphSelection() {
    const els = this.#requireEls();
    const box = els.graphSelection;
    const focus = this.#captureZoneFocus(box);
    box.replaceChildren();
    const {graphOpen, selectedId, catalog, draft, pinned, editable, busy, scope} = this.#requireState();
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
    const rect = this.#requireEls().mapCanvas?.getBoundingClientRect();
    return {
      width: Math.max(320, Math.round(rect?.width || 900)),
      height: Math.max(240, Math.round(rect?.height || 600))
    };
  }

  #applyView() {
    this.#requireEls().viewport?.setAttribute("transform", `translate(${this.#view.x.toFixed(2)} ${this.#view.y.toFixed(2)}) scale(${this.#view.scale.toFixed(4)})`);
  }

  #fitGraph() {
    if (!this.#positions || !this.#bounds) return;
    this.#view = fitViewport(this.#bounds, this.#canvasSize());
    this.#applyView();
  }

  /**
   * @param {number} factor
   * @param {{ x: number, y: number } | null} [center]
   */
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

  /** @param {WheelEvent} event */
  #onGraphWheel(event) {
    if (!this.#positions) return;
    event.preventDefault();
    const rect = this.#requireEls().mapCanvas.getBoundingClientRect();
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.#zoom(factor, {x: event.clientX - rect.left, y: event.clientY - rect.top});
  }

  /** @param {PointerEvent} event */
  #onGraphPointerDown(event) {
    if (event.button !== 0) return;
    if (closestInteractive(event.target, ".mm-graph-selection, .mm-map-empty, button, a, input, label, select, textarea")) return;
    const node = closestInteractive(event.target, "[data-node-id]");
    const nodeId = node?.dataset.nodeId;
    const position = nodeId ? this.#positions?.get(nodeId) : null;
    if (node && !position) return;
    event.preventDefault();
    this.#requireEls().mapCanvas.setPointerCapture?.(event.pointerId);
    if (node && nodeId && position) {
      node.focus({preventScroll: true});
      this.#drag = {
        type: "node",
        id: nodeId,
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

  /** @param {PointerEvent} event */
  #onGraphPointerMove(event) {
    if (!this.#drag || event.pointerId !== this.#drag.pointerId) return;
    const els = this.#requireEls();
    const dx = event.clientX - this.#drag.startX;
    const dy = event.clientY - this.#drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 4) this.#drag.moved = true;
    if (this.#drag.type === "pan") {
      this.#view.x = this.#drag.viewX + dx;
      this.#view.y = this.#drag.viewY + dy;
      this.#applyView();
      return;
    }
    const positions = this.#positions;
    if (!positions) return;
    const current = positions.get(this.#drag.id);
    if (!current) return;
    const next = {
      ...current,
      x: this.#drag.x + dx / this.#view.scale,
      y: this.#drag.y + dy / this.#view.scale
    };
    positions.set(this.#drag.id, next);
    const node = els.graph.querySelector(`[data-node-id="${CSS.escape(this.#drag.id)}"]`);
    node?.setAttribute("transform", `translate(${next.x.toFixed(2)} ${next.y.toFixed(2)})`);
    for (const el of els.graph.querySelectorAll("path[data-from], path[data-to]")) {
      const path = /** @type {SVGPathElement} */ (el);
      if (path.dataset.from !== this.#drag.id && path.dataset.to !== this.#drag.id) continue;
      const from = path.dataset.from ? positions.get(path.dataset.from) : undefined;
      const to = path.dataset.to ? positions.get(path.dataset.to) : undefined;
      const kind = /** @type {"requires" | "recommends" | "conflicts" | undefined} */ (path.dataset.kind);
      if (from && to) path.setAttribute("d", edgePath(from, to, kind));
    }
  }

  /** @param {PointerEvent} event */
  #onGraphPointerUp(event) {
    if (!this.#drag || event.pointerId !== this.#drag.pointerId) return;
    const els = this.#requireEls();
    const drag = this.#drag;
    this.#drag = null;
    if (els.mapCanvas.hasPointerCapture?.(event.pointerId)) {
      els.mapCanvas.releasePointerCapture?.(event.pointerId);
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

  /** @param {KeyboardEvent} event */
  #onGraphKeyDown(event) {
    const els = this.#requireEls();
    const node = closestInteractive(event.target, "[data-node-id]");
    if (node && !els.graphSelection.contains(node) && node.dataset.nodeId && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      this.#select(node.dataset.nodeId, {scroll: false});
      return;
    }
    if (closestInteractive(event.target, "input, textarea, select, button")) return;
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
    const state = this.#requireState();
    const els = this.#requireEls();
    if (!els.graph || !state.graphOpen) return;
    const selected = state.selectedId && state.graph?.nodes.some(node => node.id === state.selectedId)
      ? state.selectedId
      : null;
    /** @type {Set<string>} */
    const upstream = new Set();
    /** @type {Set<string>} */
    const downstream = new Set();
    if (selected) {
      if (state.catalog.entries.has(selected)) {
        for (const id of upstreamClosure(state.catalog, selected)) upstream.add(id);
      } else {
        for (const edge of state.catalog.edges) {
          if (edge.kind === "requires" && edge.to === selected) upstream.add(edge.from);
        }
      }
      const queue = [selected];
      while (queue.length) {
        const current = queue.shift();
        if (!current) continue;
        for (const dependent of state.catalog.dependents.get(current) ?? []) {
          if (downstream.has(dependent) || dependent === selected) continue;
          downstream.add(dependent);
          queue.push(dependent);
        }
      }
    }
    const related = new Set([...(selected ? [selected] : []), ...upstream, ...downstream]);
    const hovered = state.hoveredId;
    for (const el of els.graph.querySelectorAll("[data-node-id]")) {
      const node = /** @type {InteractiveElement} */ (el);
      const nodeId = node.dataset.nodeId ?? "";
      node.classList.toggle("is-selected", nodeId === selected);
      node.classList.toggle("is-upstream", upstream.has(nodeId));
      node.classList.toggle("is-downstream", downstream.has(nodeId));
      node.classList.toggle("is-related", related.has(nodeId));
      node.classList.toggle("is-dimmed", Boolean(selected) && !related.has(nodeId));
      node.classList.toggle("is-hovered", nodeId === hovered);
    }
    for (const el of els.graph.querySelectorAll(".mm-edge")) {
      const edge = /** @type {SVGPathElement} */ (el);
      const from = edge.dataset.from ?? "";
      const to = edge.dataset.to ?? "";
      const fromRelated = related.has(from);
      const toRelated = related.has(to);
      const isUpstream = upstream.has(to) && (fromRelated || upstream.has(from));
      const isDownstream = downstream.has(from) && (toRelated || downstream.has(to));
      edge.classList.toggle("is-related", Boolean(selected) && fromRelated && toRelated);
      edge.classList.toggle("is-upstream", Boolean(selected) && isUpstream);
      edge.classList.toggle("is-downstream", Boolean(selected) && isDownstream);
      edge.classList.toggle("is-dimmed", Boolean(selected) && !(fromRelated && toRelated));
      edge.classList.toggle("is-hovered", Boolean(hovered) && (from === hovered || to === hovered));
    }
  }

  #syncGraphControls() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const scopeGroup = /** @type {HTMLButtonElement | null} */ (els.shell.querySelector('[data-action="scope-group"]'));
    const scopeAll = /** @type {HTMLButtonElement | null} */ (els.shell.querySelector('[data-action="scope-all"]'));
    const scopeFocus = /** @type {HTMLButtonElement | null} */ (els.shell.querySelector('[data-action="scope-focus"]'));
    const scopePinned = /** @type {HTMLButtonElement | null} */ (els.shell.querySelector('[data-action="scope-pinned"]'));
    const isolated = /** @type {HTMLButtonElement | null} */ (els.shell.querySelector('[data-action="toggle-isolated"]'));
    const activeGroup = state.graphGroupId
      ? state.catalog.groups.find(group => group.id === state.graphGroupId)
      : null;
    if (scopeGroup) {
      scopeGroup.hidden = !activeGroup;
      scopeGroup.classList.toggle("is-active", state.scope === "group");
      scopeGroup.setAttribute("aria-pressed", String(state.scope === "group"));
    }
    scopeAll?.classList.toggle("is-active", state.scope === "all");
    scopeAll?.setAttribute("aria-pressed", String(state.scope === "all"));
    scopeFocus?.classList.toggle("is-active", state.scope === "focus");
    scopeFocus?.setAttribute("aria-pressed", String(state.scope === "focus"));
    scopePinned?.classList.toggle("is-active", state.scope === "pinned");
    scopePinned?.setAttribute("aria-pressed", String(state.scope === "pinned"));
    scopePinned?.classList.toggle("is-disabled", state.pinned.size === 0);
    isolated?.classList.toggle("is-active", state.showIsolated);
    isolated?.setAttribute("aria-pressed", String(state.showIsolated));
  }

  /* -------------------------------------------- */
  /*  Module Details                              */
  /* -------------------------------------------- */

  #renderDetails() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const id = state.selectedId;
    const {workspace} = els;
    workspace.classList.toggle("has-selection", Boolean(id));
    if (!id) {
      els.details?.remove();
      els.details = null;
      return;
    }
    if (!els.details) {
      const details = element("aside", "mm-details");
      details.tabIndex = -1;
      details.setAttribute("aria-label", l("Details.Title"));
      workspace.append(details);
      els.details = details;
    }
    const details = els.details;
    const prevScrollTop = details.scrollTop;
    const focus = this.#captureZoneFocus(details);
    details.replaceChildren();
    const entry = state.catalog.entries.get(id);
    if (!entry) this.#renderMissingDetails(details, id);
    else this.#renderModuleDetails(details, entry);
    details.scrollTop = prevScrollTop;
    this.#restoreZoneFocus(details, focus);
  }

  #closeDetails() {
    const state = this.#requireState();
    const els = this.#requireEls();
    const id = state.selectedId;
    if (!id) return;
    const anchor = this.#findCatalogViewportAnchor();
    this.#select(null, {scroll: false, anchor});

    const moduleSelector = `[data-node-id="${CSS.escape(id)}"]`;
    const row = els.catalog.querySelector(`.mm-row__main${moduleSelector}`);
    const card = els.starredGrid.querySelector(`.mm-starred-card__main${moduleSelector}`);
    const groupId = state.catalog.moduleGroupId.get(id);
    const group = groupId ? els.groups.querySelector(`.mm-group__toggle[data-group-id="${CSS.escape(groupId)}"]`) : null;
    const target = /** @type {HTMLElement | null} */ (row ?? card ?? group) ?? els.search;
    target.focus({preventScroll: true});
  }

  /**
   * @param {HTMLElement} details
   * @param {string} id
   */
  #renderMissingDetails(details, id) {
    const state = this.#requireState();
    const header = element("header", "mm-details-head");
    const titles = element("div", "mm-details-title");
    titles.append(element("h3", "", l("Details.MissingTitle")));
    titles.append(element("span", "mm-details-id", id));
    header.append(titles);
    header.append(button({action: "close-details", iconClass: "fa-solid fa-xmark", className: "mm-icon-button", tooltip: l("Details.Close")}));
    details.append(header);
    details.append(element("p", "mm-details-description", l("Details.MissingBody")));
    const dependents = state.catalog.edges
      .filter(edge => edge.kind === "requires" && edge.to === id)
      .map(edge => state.catalog.entries.get(edge.from))
      .filter(/** @returns {entry is ModuleEntry} */ entry => Boolean(entry));
    if (dependents.length) {
      details.append(this.#relationSection(l("Details.RequiredBy"), dependents, "requires"));
    }
  }

  /**
   * @param {HTMLElement} details
   * @param {ModuleEntry} entry
   */
  #renderModuleDetails(details, entry) {
    const state = this.#requireState();
    const {draft, report, pinned} = state;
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
    input.dataset.action = "toggle-module";
    input.dataset.nodeId = entry.id;
    input.dataset.control = "details-switch";
    switchLabel.append(input, element("span", "mm-row__switch-track"));
    this.#syncModuleSwitch(switchLabel, entry, active);
    stateRow.append(switchLabel, element("strong", "", active ? l("State.Active") : l("State.Inactive")));
    if (pending) {
      stateRow.append(this.#badge("pending", "fa-solid fa-clock", l("State.Pending")));
    }
    const sealed = state.coldVaultMap?.get(entry.id) ?? null;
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
    const dependents = [...(state.catalog.dependents.get(entry.id) ?? [])]
      .map(depId => state.catalog.entries.get(depId))
      .filter(/** @returns {dep is ModuleEntry} */ dep => Boolean(dep))
      .sort((a, b) => a.title.localeCompare(b.title, state.catalog.locale));
    if (dependents.length) details.append(this.#relationSection(l("Details.RequiredBy"), dependents, "dependents"));
    if (entry.recommends.length) details.append(this.#relationSection(l("Details.Recommends"), entry.recommends, "recommends"));
    const conflicts = entry.conflicts.map(relation => ({
      ...relation,
      active: getState(draft, relation.id)
    }));
    if (conflicts.length) details.append(this.#relationSection(l("Details.Conflicts"), conflicts, "conflicts"));
  }

  /**
   * @param {ModuleEntry} entry
   * @returns {string}
   */
  #firstBlockingIssue(entry) {
    const issue = entry.baseIssues.find(item => ["systemUnsupported", "systemVersion", "coreIncompatible"].includes(item.code));
    return issue ? issueText(issue) : "";
  }

  /**
   * @param {HTMLDListElement} list
   * @param {string} label
   * @param {string} value
   */
  #metaRow(list, label, value) {
    list.append(element("dt", "", label), element("dd", "", value));
  }

  /**
   * @param {string} title
   * @param {RelationDisplayItem[]} items
   * @param {string} kind
   * @returns {HTMLElement}
   */
  #relationSection(title, items, kind) {
    const stateObj = this.#requireState();
    const section = element("section", "mm-relation-section");
    const head = element("header", "mm-section-head");
    head.append(element("h4", "", title), element("span", "mm-count", items.length));
    section.append(head);
    const list = element("ul", "mm-relation-list");
    for (const item of items) {
      const entry = stateObj.catalog.entries.get(item.id);
      const missing = item.missing ?? item.installed === false;
      const row = element("li", "mm-relation");
      const open = element("button", "mm-relation__open");
      open.type = "button";
      open.dataset.nodeId = item.id;
      open.dataset.action = "select-module";
      const state = entry ? getState(stateObj.draft, item.id) : false;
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
    const state = this.#requireState();
    const els = this.#requireEls();
    const unsaved = diffDraft(state.catalog, state.draft).length;
    const pending = state.catalog.entries.size
      ? [...state.catalog.entries.values()].filter(entry => entry.configured !== entry.active).length
      : 0;
    els.save.disabled = !state.editable || state.busy || unsaved === 0;
    els.discard.disabled = !state.editable || state.busy || unsaved === 0;
    els.reload.hidden = pending === 0;
    els.statusDot.className = "mm-status-dot";
    if (!state.editable) {
      els.statusText.textContent = l("Footer.ReadOnly");
      els.statusDot.classList.add("is-readonly");
    } else if (state.busy) {
      els.statusText.textContent = l("Footer.Saving");
      els.statusDot.classList.add("is-pending");
    } else if (unsaved) {
      els.statusText.textContent = plural(unsaved, "Footer.UnsavedOne", "Footer.Unsaved");
      els.statusDot.classList.add("is-unsaved");
    } else if (pending) {
      els.statusText.textContent = plural(pending, "Footer.PendingReloadOne", "Footer.PendingReload");
      els.statusDot.classList.add("is-pending");
    } else {
      els.statusText.textContent = l("Footer.Saved");
      els.statusDot.classList.add("is-saved");
    }
  }

  /**
   * @param {string | undefined} id
   * @param {string} [control]
   */
  async #togglePin(id, control = "pin") {
    if (!id) return;
    const state = this.#requireState();
    const entry = state.catalog.entries.get(id);
    if (!entry) return;
    const anchorZone = control.startsWith("starred-") ? "starred" : control === "pin" ? "catalog" : null;
    const next = new Set(state.pinned);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    const previous = state.pinned;
    state.pinned = next;
    if (state.scope === "pinned" && next.size === 0) state.scope = "all";
    this.#refreshAll({preserveScroll: true, anchorId: id, anchorZone});
    this.#restoreActionFocus(id, control);
    try {
      await (typeof game !== "undefined" ? game.settings?.set(MODULE_ID, SETTINGS.PINNED, [...next]) : undefined);
    } catch (error) {
      console.error("mod-manager | Failed to save pinned modules", error);
      state.pinned = previous;
      this.#refreshAll({preserveScroll: true, anchorId: id, anchorZone});
      if (typeof ui !== "undefined") ui.notifications?.error(l("Notify.PinFailed"));
    }
  }

  /**
   * @param {string} id
   * @param {boolean} next
   * @param {string} [control]
   */
  async #requestToggle(id, next, control = "switch") {
    const state = this.#requireState();
    const els = this.#requireEls();
    const anchorZone = control.startsWith("starred-") ? "starred" : control === "switch" ? "catalog" : null;
    if (!state.editable || state.busy) {
      this.#syncSwitchState(id);
      return;
    }
    const plan = planToggle(state.catalog, state.draft, id, next, {coldVault: state.coldVault});
    if (!plan.ok) {
      this.#syncSwitchState(id);
      const anchor = anchorZone === "catalog"
        ? /** @type {InteractiveElement | null} */ (els.catalog.querySelector(`.mm-row[data-node-id="${CSS.escape(id)}"]`))
        : this.#findCatalogViewportAnchor();
      this.#select(id, {scroll: false, anchor});
      this.#showMessages(l("Dialog.BlockedTitle"), plan.errors.map(issueWithModule));
      return;
    }
    if (!next && plan.changes.length > 1) {
      const proceed = await this.#confirmCascade(id, plan);
      if (!proceed) {
        this.#syncSwitchState(id);
        this.#restoreActionFocus(id, control);
        return;
      }
    }
    if (next && plan.conflicts.length) {
      const proceed = await this.#confirmConflicts(plan.conflicts);
      if (!proceed) {
        this.#syncSwitchState(id);
        this.#restoreActionFocus(id, control);
        return;
      }
    }
    if (next && plan.sealed?.length) {
      const proceed = await this.#confirmColdVault(plan.sealed);
      if (!proceed) {
        this.#syncSwitchState(id);
        this.#restoreActionFocus(id, control);
        return;
      }
    }
    state.draft = applyPlan(state.draft, plan);
    this.#refreshAll({preserveScroll: true, anchorId: id, anchorZone});
    this.#restoreActionFocus(id, control);
  }

  /**
   * @param {string} id
   * @param {string} control
   */
  #restoreActionFocus(id, control) {
    const els = this.#requireEls();
    const container = control.startsWith("starred-")
      ? els.starredGrid
      : control.startsWith("details-")
        ? els.details
        : control.startsWith("graph-")
          ? els.graphSelection
          : els.catalog;
    const selector = `[data-node-id="${CSS.escape(id)}"][data-control="${CSS.escape(control)}"]`;
    const target = /** @type {HTMLElement | null | undefined} */ (container?.querySelector(selector));
    if (target) {
      if (document.activeElement !== target) target.focus({preventScroll: true});
    } else if (control === "starred-pin") {
      const fallback = /** @type {HTMLElement | null} */ (els.catalog.querySelector(`[data-node-id="${CSS.escape(id)}"] [data-control="pin"]`));
      if (fallback && document.activeElement !== fallback) fallback.focus({preventScroll: true});
    }
  }

  #blurMainFocusBeforeDialog() {
    const els = this.#requireEls();
    const active = document.activeElement;
    if (active instanceof HTMLElement && (els.main.contains(active) || els.details?.contains(active))) {
      active.blur();
    }
  }

  /**
   * @param {string} id
   * @param {TogglePlan} plan
   * @returns {Promise<boolean>}
   */
  async #confirmCascade(id, plan) {
    this.#blurMainFocusBeforeDialog();
    const state = this.#requireState();
    const entry = state.catalog.entries.get(id);
    const dependents = plan.changes.filter(change => change.reason === "dependent").map(change => state.catalog.entries.get(change.id)?.title ?? change.id);
    const content = element("div");
    content.append(element("p", "", plural(dependents.length, "Confirm.Cascade.BodyOne", "Confirm.Cascade.Body", {title: entry?.title ?? id})));
    const list = element("ul");
    for (const title of dependents) list.append(element("li", "", title));
    content.append(list);
    content.append(element("p", "mm-dialog-hint", l("Confirm.Cascade.Hint")));
    return Boolean(await foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.Cascade.Title")},
      content,
      yes: {label: l("Confirm.Cascade.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    }));
  }

  /**
   * @param {TogglePlan["conflicts"]} conflicts
   * @returns {Promise<boolean>}
   */
  async #confirmConflicts(conflicts) {
    this.#blurMainFocusBeforeDialog();
    const content = element("div");
    content.append(element("p", "", l("Confirm.Conflicts.Body")));
    const list = element("ul");
    for (const conflict of conflicts) list.append(element("li", "", conflict.title));
    content.append(list);
    return Boolean(await foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.Conflicts.Title")},
      content,
      yes: {label: l("Confirm.Conflicts.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    }));
  }

  /**
   * @param {ColdVaultSealedNotice[]} sealed
   * @returns {Promise<boolean>}
   */
  async #confirmColdVault(sealed) {
    this.#blurMainFocusBeforeDialog();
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
    return Boolean(await foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.ColdVault.Title")},
      content,
      yes: {label: l("Confirm.ColdVault.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    }));
  }

  /**
   * @param {ColdVaultDisablePlan} plan
   * @returns {Promise<boolean>}
   */
  async #confirmDisableColdVault(plan) {
    this.#blurMainFocusBeforeDialog();
    const content = element("div");
    content.append(element("p", "", plural(plan.targets.length, "Confirm.ColdVaultDisable.BodyOne", "Confirm.ColdVaultDisable.Body", {
      packCount: plan.totalPacks,
      entryCount: plan.totalEntries
    })));
    const list = element("ul", "mm-cold-confirm-list");
    for (const item of plan.targets) {
      const meta = t("Confirm.ColdVault.ItemMeta", {packCount: item.packCount, entryCount: item.entryCount});
      list.append(element("li", "", `${item.title} (${meta})`));
    }
    content.append(list);
    if (plan.skipped.length) {
      content.append(element("p", "mm-cold-confirm-subheading", l("Confirm.ColdVaultDisable.SkippedHeading")));
      const skippedList = element("ul", "mm-cold-confirm-list");
      for (const skipped of plan.skipped) {
        skippedList.append(element("li", "", this.#coldVaultSkippedMessage(skipped)));
      }
      content.append(skippedList);
    }
    content.append(element("p", "mm-dialog-hint", l("Confirm.ColdVaultDisable.Hint")));
    return Boolean(await foundry.applications.api.DialogV2.confirm({
      modal: true,
      window: {title: l("Confirm.ColdVaultDisable.Title")},
      content,
      yes: {label: l("Confirm.ColdVaultDisable.Yes")},
      no: {label: l("Confirm.Cancel"), default: true}
    }));
  }

  async #requestDisableColdVault() {
    const state = this.#requireState();
    const els = this.#requireEls();
    if (!state.editable) {
      if (typeof ui !== "undefined") ui.notifications?.error?.(l("Footer.ReadOnly"));
      return;
    }
    if (state.busy) return;
    const plan = planDisableColdVault(state.catalog, state.draft, {coldVault: state.coldVault});
    if (!plan.targets.length) {
      if (plan.skipped.length) {
        this.#showMessages(l("ColdVault.AllSkippedTitle"), plan.skipped.map(item => this.#coldVaultSkippedMessage(item)));
      } else if (typeof ui !== "undefined") {
        ui.notifications?.info?.(l("ColdVault.NothingToDisable"));
      }
      return;
    }
    const proceed = await this.#confirmDisableColdVault(plan);
    if (!proceed) return;
    state.draft = applyPlan(state.draft, plan);
    this.#refreshAll({preserveScroll: true});
    els.save?.focus?.({preventScroll: true});
  }

  /**
   * Apply caller-requested filter, search query, or one-shot actions after rendering.
   * @param {ModManagerOpenOptions} [options]
   * @returns {Promise<void>}
   */
  async applyOpenOptions(options = {}) {
    if (!this.rendered || !this.#state || !this.#els) return;
    const state = this.#state;
    const els = this.#els;
    let changed = false;
    if (options.filter && MODULE_FILTERS.includes(options.filter) && state.filter !== options.filter) {
      state.filter = options.filter;
      changed = true;
    }
    if (typeof options.query === "string" && state.query !== options.query) {
      state.query = options.query;
      els.search.value = state.query;
      els.clear.hidden = !state.query;
      els.kbdHint.hidden = Boolean(state.query);
      changed = true;
    }
    if (changed) this.#refreshAll();
    if (options.action === "disable-cold-vault") {
      await (this.#coldVaultHydration ?? this.#hydrateColdVault());
      await this.#requestDisableColdVault();
    }
  }

  /**
   * @param {string} title
   * @param {string[]} messages
   */
  #showMessages(title, messages) {
    this.#blurMainFocusBeforeDialog();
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
    const state = this.#requireState();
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
    this.#refreshAll({preserveScroll: true});
  }

  async #save() {
    const state = this.#requireState();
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
      await (typeof game !== "undefined" ? game.settings?.set("core", "moduleConfiguration", configuration) : undefined);
      for (const entry of state.catalog.entries.values()) entry.configured = getState(state.draft, entry.id);
      state.originalConfig = configuration;
      state.draft = createDraft(state.catalog);
      this.#refreshAll({preserveScroll: true});
      await this.#promptReload();
    } catch (error) {
      console.error("mod-manager | Failed to save module configuration", error);
      if (typeof ui !== "undefined") ui.notifications?.error(l("Notify.SaveFailed"));
    } finally {
      state.busy = false;
      this.#renderFooter();
    }
  }

  async #promptReload() {
    const state = this.#requireState();
    const pending = [...state.catalog.entries.values()].filter(entry => entry.configured !== entry.active).length;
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
    if (typeof game !== "undefined") game.socket?.emit("reload");
    foundry.utils.debouncedReload();
  }
}

/**
 * @param {ModuleCatalog} catalog
 * @param {Set<string>} pins
 * @returns {ModuleEntry | null}
 */
function pickFocusEntry(catalog, pins) {
  const pinned = [...pins].map(id => catalog.entries.get(id)).filter(/** @returns {entry is ModuleEntry} */ entry => Boolean(entry));
  if (pinned.length) return pinned[0];
  const candidates = [...catalog.entries.values()]
    .filter(entry => entry.active && entry.degree > 0)
    .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title, catalog.locale));
  if (candidates.length) return candidates[0];
  const active = [...catalog.entries.values()].find(entry => entry.active);
  return active ?? catalog.order[0] ?? null;
}

/**
 * @param {unknown} version
 * @returns {string}
 */
function versionLabel(version) {
  const value = String(version ?? "").trim();
  if (!value) return "";
  return value.startsWith("v") ? value : `v${value}`;
}

/**
 * @param {ModuleCatalog} catalog
 * @param {string} id
 * @returns {number}
 */
function catalogDependents(catalog, id) {
  return catalog.dependents.get(id)?.size ?? 0;
}

/**
 * Open the singleton manager, or focus/refresh an existing window.
 * @returns {ModManagerApp}
 */
export function openModManager() {
  if (activeApp?.rendered) {
    activeApp.render({force: true});
    /** @type {HTMLInputElement | null | undefined} */ (activeApp.element?.querySelector(".mm-search input"))?.focus();
    return activeApp;
  }
  activeApp = new ModManagerApp();
  activeApp.render({force: true});
  return activeApp;
}

/**
 * Open or focus Mod Manager and await post-render options or batch actions.
 * @param {ModManagerOpenOptions} [options]
 * @returns {Promise<ModManagerApp>}
 */
export async function openModManagerAsync(options = {}) {
  let app = activeApp?.rendered ? activeApp : null;
  if (!app) {
    app = new ModManagerApp();
    activeApp = app;
  }
  await app.render({force: true});
  if (app.rendered) {
    await app.applyOpenOptions(options);
    if (!options?.action) {
      /** @type {HTMLInputElement | null | undefined} */ (app.element?.querySelector(".mm-search input"))?.focus();
    }
  }
  return app;
}

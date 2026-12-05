import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {JSDOM} from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {url: "http://localhost/"});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Event = dom.window.Event;
globalThis.KeyboardEvent = dom.window.KeyboardEvent;
globalThis.MouseEvent = dom.window.MouseEvent;
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.CSS = {escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`)};
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};

const messages = [];
const confirmations = [];
const hooks = new Map();
let configured = {};
let pinned = [];
let dialogConfirm = false;

globalThis.Hooks = {
  on(event, fn) {
    if (!hooks.has(event)) hooks.set(event, []);
    hooks.get(event).push(fn);
    return fn;
  },
  off(event, fn) {
    const list = hooks.get(event);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  },
  callAll(event, ...args) {
    for (const fn of [...(hooks.get(event) ?? [])]) fn(...args);
  }
};

class ApplicationV2 {
  static DEFAULT_OPTIONS = {position: {}};
  static #instances = 0;
  element = null;
  options = {};
  rendered = false;
  constructor(options = {}) {
    this.options = {...this.constructor.DEFAULT_OPTIONS, ...options};
    this.options.position = {...(this.constructor.DEFAULT_OPTIONS.position ?? {}), ...(options.position ?? {})};
    this.id = `app-${ApplicationV2.#instances++}`;
  }
  _initializeApplicationOptions(options) { return options; }
  async render() {
    const frame = document.createElement("div");
    frame.className = "application";
    const content = document.createElement("div");
    content.className = "window-content mod-manager-content";
    frame.append(content);
    this.element = frame;
    const result = await this._renderHTML({}, {isFirstRender: true});
    this._replaceHTML(result, content, {});
    document.body.append(frame);
    this.rendered = true;
    await this._onRender({}, {isFirstRender: true});
    return this;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
  async _onRender() {}
  _onClose() {}
  _onPosition() {}
  async close() {
    this.rendered = false;
    this.element?.remove();
    this.element = null;
    this._onClose();
    return this;
  }
}

class DialogV2 {
  static async confirm(options) {
    confirmations.push(options);
    return dialogConfirm;
  }
  constructor(options) { this.options = options; }
  render() { return this; }
}

const enTable = JSON.parse(readFileSync(new URL("../module/lang/en.json", import.meta.url), "utf8"));
const localize = key => enTable[key] ?? key;

globalThis.foundry = {
  applications: {
    api: {
      ApplicationV2,
      DialogV2
    },
    sidebar: {apps: {ModuleManagement: class { render() {} }}}
  },
  utils: {
    debouncedReload: () => { messages.push("reload"); }
  }
};

globalThis.game = {
  modules: [],
  system: {id: "dnd5e", version: "5.2.5", relationships: {requires: []}},
  world: {relationships: {requires: []}},
  user: {can: () => true},
  i18n: {
    lang: "en",
    localize,
    format: (key, data = {}) => localize(key).replace(/\{(\w+)\}/g, (_, name) => String(data[name] ?? "")),
    getListFormatter: () => ({format: values => values.join(", ")})
  },
  settings: {
    get(namespace, key) {
      if (namespace === "core" && key === "moduleConfiguration") return {...configured};
      if (namespace === "mod-manager" && key === "pinnedModules") return [...pinned];
      return {};
    },
    async set(namespace, key, value) {
      if (namespace === "core" && key === "moduleConfiguration") configured = {...value};
      if (namespace === "mod-manager" && key === "pinnedModules") pinned = [...value];
    }
  },
  socket: {emit: () => {}}
};

globalThis.ui = {notifications: {error: message => messages.push(message), info: message => messages.push(message)}};

const {ModManagerApp, openModManagerAsync} = await import("../module/scripts/app.mjs");

function mod(id, overrides = {}) {
  return {
    id,
    title: overrides.title ?? id,
    version: overrides.version ?? "1.0.0",
    active: overrides.active ?? false,
    description: "<p>A module</p>",
    authors: [{name: "Tester"}],
    tags: [],
    relationships: overrides.relationships ?? {},
    availability: overrides.availability ?? 1,
    incompatibleWithCoreVersion: overrides.incompatibleWithCoreVersion ?? false,
    packs: [],
    scripts: [],
    esmodules: [],
    ...(overrides.api !== undefined ? {api: overrides.api} : {})
  };
}

function reset(modules, config = {}, initialPins = []) {
  configured = {...config};
  pinned = [...initialPins];
  messages.length = 0;
  confirmations.length = 0;
  hooks.clear();
  dialogConfirm = false;
  game.modules = modules;
  game.world.relationships.requires = [];
  document.body.replaceChildren();
}

async function render() {
  const app = new ModManagerApp();
  await app.render({force: true});
  return app;
}

function row(app, id) {
  return app.element.querySelector(`.mm-row[data-node-id="${id}"]`);
}

function keydown(target, key) {
  const event = new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true});
  target.dispatchEvent(event);
  return event;
}

const nextTurn = () => new Promise(resolve => setTimeout(resolve, 0));

test("renders compact grouped rows with aligned controls and no default details", async () => {
  reset([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [{id: "lib", type: "module"}]}}),
    mod("grandchild", {active: false, relationships: {requires: [{id: "feature", type: "module"}]}}),
    mod("deep", {relationships: {requires: [{id: "grandchild"}]}}),
    mod("side", {relationships: {requires: [{id: "lib"}]}}),
    mod("idle")
  ], {lib: true, feature: true});
  const app = await render();
  assert.equal(app.element.querySelectorAll(".mm-group").length, 2);
  assert.equal(app.element.querySelectorAll(".mm-row").length, 6);
  for (const [id, guides] of [
    ["lib", []], ["feature", ["tee"]], ["grandchild", ["pipe", "elbow"]],
    ["deep", ["pipe", "blank", "elbow"]], ["side", ["elbow"]], ["idle", []]
  ]) {
    const item = row(app, id);
    assert.equal(item.dataset.depth, String(guides.length));
    assert.equal(item.firstElementChild.className, "mm-row__switch");
    assert.equal(item.querySelector("button, input"), item.firstElementChild.querySelector('input[type="checkbox"]'));
    assert.deepEqual(Array.from(item.children, child => child.className), [
      "mm-row__switch", "mm-row__name", "mm-row__statuses", "mm-row__actions"
    ]);
    const tree = item.querySelector(".mm-tree");
    assert.equal(tree.getAttribute("aria-hidden"), "true");
    assert.deepEqual(Array.from(tree.children, segment => [...segment.classList]), guides.map(guide => ["mm-tree__seg", `mm-tree__seg--${guide}`]));
    assert.equal(item.querySelector(".mm-row__main").dataset.tooltip, `${id} · v1.0.0`);
    assert.doesNotMatch(item.textContent, /v1\.0\.0|Tester/);
  }
  assert.equal(row(app, "lib").classList.contains("has-children"), true);
  assert.equal(row(app, "idle").classList.contains("has-children"), false);
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, true);
  assert.equal(app.element.querySelectorAll(".mm-node").length, 0);
  assert.match(app.element.querySelector(".mm-footer-status").textContent, /All changes saved/);
  assert.equal(app.element.querySelector(".mm-summary, .mm-banner, .mm-catalog__head, .mm-row__meta, .mm-overview, .mm-details"), null);
  assert.equal(app.element.querySelector(".mm-workspace").classList.contains("has-selection"), false);
  await app.close({allowUnsaved: true});
});

test("graph opens on demand across triggers and closes cleanly with Escape", async () => {
  reset([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [{id: "lib", type: "module"}]}}),
    mod("idle")
  ], {lib: true, feature: true}, ["feature"]);
  const app = await render();

  // Toolbar trigger opens graph overlay.
  const graph = app.element.querySelector('.mm-toolbar [data-action="open-graph"]');
  graph.click();
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, false);
  assert.ok(app.element.querySelectorAll(".mm-node").length >= 2);

  // Escape closes only the graph overlay, leaving the manager open.
  keydown(document.activeElement, "Escape");
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, true);
  assert.equal(app.rendered, true);
  assert.equal(document.activeElement, graph);

  // Group header trigger opens in group scope.
  app.element.querySelector('[data-group-id="eco:lib"] [data-action="open-graph-group"]').click();
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, false);
  assert.equal(app.element.querySelector('[data-action="scope-group"]').hidden, false);
  assert.equal(app.element.querySelector('[data-action="scope-group"]').getAttribute("aria-pressed"), "true");
  assert.equal(app.element.querySelectorAll(".mm-node").length, 2);
  keydown(document.activeElement, "Escape");
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, true);
  assert.equal(document.activeElement, app.element.querySelector('[data-group-id="eco:lib"] [data-action="open-graph-group"]'));
  document.activeElement.click();

  // Clicking a graph node updates quickbar and allows locating back in main list.
  app.element.querySelector('.mm-node[data-node-id="lib"]').dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true}));
  assert.equal(app.element.querySelector(".mm-graph-selection").hidden, false);
  assert.match(app.element.querySelector(".mm-graph-selection").textContent, /lib/);
  app.element.querySelector('[data-action="locate-selection"]').click();
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, true);
  assert.equal(app.element.querySelector('.mm-row[data-node-id="lib"]').classList.contains("is-selected"), true);
  await app.close({allowUnsaved: true});
});

test("starred shelf appears, allows direct toggling, and persists stars", async () => {
  reset([mod("lib"), mod("feature", {relationships: {requires: [{id: "lib"}]}})]);
  const app = await render();
  assert.equal(app.element.querySelector(".mm-starred").hidden, true);

  app.element.querySelector('.mm-row[data-node-id="feature"] [data-action="toggle-pin"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(pinned, ["feature"]);
  assert.equal(app.element.querySelector(".mm-starred").hidden, false);
  assert.equal(app.element.querySelector(".mm-starred__count").textContent, "1");
  assert.equal(app.element.querySelector(".mm-starred__active, .mm-starred-card__meta"), null);
  const card = app.element.querySelector(".mm-starred-card");
  const pinnedGraph = app.element.querySelector('[data-action="open-graph-pinned"]');
  assert.equal(pinnedGraph.textContent, "");
  assert.equal(pinnedGraph.getAttribute("aria-label"), pinnedGraph.dataset.tooltip);
  assert.equal(card.textContent, "feature");
  assert.equal(card.querySelector("button, input"), card.firstElementChild.querySelector("input"));
  assert.ok(card.querySelector('.mm-row__actions [aria-pressed="true"] .fa-solid.fa-star'));
  assert.ok(card.querySelector(".mm-row__actions [data-action='open-graph-module']"));

  const starredInput = app.element.querySelector('.mm-starred-card[data-node-id="feature"] input[data-action="toggle-module"]');
  starredInput.checked = true;
  starredInput.dispatchEvent(new dom.window.Event("change", {bubbles: true}));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(app.element.querySelector('.mm-row[data-node-id="lib"] input').checked, true);
  assert.equal(app.element.querySelector('.mm-row[data-node-id="feature"] input').checked, true);

  app.element.querySelector('.mm-starred-card[data-node-id="feature"] [data-action="toggle-pin"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(pinned, []);
  assert.equal(app.element.querySelector(".mm-starred").hidden, true);
  await app.close({allowUnsaved: true});
});

test("group collapse persists across renders, auto-expands on search, and switches to flat view", async () => {
  reset([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [{id: "lib"}]}}),
    mod("idle")
  ], {lib: true, feature: true});
  const app = await render();

  app.element.querySelector('[data-group-id="eco:lib"] [data-action="toggle-group"]').click();
  assert.equal(app.element.querySelector('[data-group-id="eco:lib"]').classList.contains("is-collapsed"), true);
  assert.equal(app.element.querySelectorAll('[data-group-id="eco:lib"] .mm-row').length, 0);

  // Searching auto-expands without losing the collapsed state for when cleared.
  const search = app.element.querySelector(".mm-search input");
  search.value = "feature";
  search.dispatchEvent(new dom.window.Event("input", {bubbles: true}));
  assert.equal(app.element.querySelectorAll(".mm-row").length, 1);
  assert.equal(app.element.querySelector('[data-group-id="eco:lib"]').classList.contains("is-collapsed"), false);
  assert.equal(row(app, "feature").dataset.depth, "0");
  assert.equal(row(app, "feature").querySelectorAll(".mm-tree__seg").length, 0);
  const breadcrumb = row(app, "feature").querySelector(".mm-row__breadcrumb");
  assert.equal(breadcrumb.firstElementChild.textContent, "lib");
  assert.equal(breadcrumb.lastElementChild.textContent, "›");
  assert.equal(row(app, "feature").querySelector(".mm-row__title mark").textContent, "feature");
  assert.equal(app.element.querySelector('[data-group-id="eco:lib"] .mm-group__ratio').textContent, "2/2");

  search.value = "";
  search.dispatchEvent(new dom.window.Event("input", {bubbles: true}));
  assert.equal(app.element.querySelector('[data-group-id="eco:lib"]').classList.contains("is-collapsed"), true);

  // Switch to flat view and filter.
  app.element.querySelector('[data-action="view-flat"]').click();
  assert.equal(app.element.querySelector(".mm-groups").hidden, true);
  assert.equal(app.element.querySelector(".mm-list--flat").hidden, false);
  assert.equal(app.element.querySelectorAll(".mm-list--flat .mm-row").length, 3);
  assert.equal(app.element.querySelector(".mm-tree"), null);
  assert.equal(row(app, "feature").textContent, "feature");

  app.element.querySelector('[data-filter="inactive"]').click();
  assert.equal(app.element.querySelectorAll(".mm-list--flat .mm-row").length, 1);
  assert.equal(app.element.querySelector(".mm-list--flat .mm-row").dataset.nodeId, "idle");
  await app.close({allowUnsaved: true});
});

test("toolbar icons name the actions and change when all groups are collapsed", async () => {
  reset([mod("idle")], {idle: false});
  const app = await render();
  const controls = app.element.querySelectorAll(".mm-toolbar__actions button");
  assert.equal(controls.length, 4);
  for (const control of controls) {
    assert.equal(control.textContent, "");
    assert.ok(control.dataset.tooltip);
    assert.equal(control.getAttribute("aria-label"), control.dataset.tooltip);
    assert.equal(control.tabIndex, 0);
  }

  const collapse = app.element.querySelector('[data-action="toggle-collapse-all"]');
  assert.equal(collapse.getAttribute("aria-label"), "Collapse all");
  assert.ok(collapse.querySelector(".fa-angles-up"));
  collapse.click();
  assert.ok(app.element.querySelector(".mm-group.is-collapsed"));
  assert.equal(collapse.getAttribute("aria-label"), "Expand all");
  assert.equal(collapse.dataset.tooltip, "Expand all");
  assert.ok(collapse.querySelector(".fa-angles-down"));
  collapse.click();
  assert.equal(app.element.querySelector(".mm-group.is-collapsed"), null);
  assert.equal(collapse.dataset.tooltip, "Collapse all");
  await app.close({allowUnsaved: true});
});

test("optional filters stay available at zero only while selected", async () => {
  reset([
    mod("normal", {active: true}),
    mod("conflicting", {relationships: {conflicts: [{id: "normal"}]}})
  ]);
  const app = await render();
  const filter = key => app.element.querySelector(`[data-filter="${key}"]`);
  const count = key => filter(key)?.querySelector(".mm-filter__count").textContent;
  const toggle = id => row(app, id).querySelector("input").click();
  const pin = () => row(app, "normal").querySelector('[data-action="toggle-pin"]').click();

  assert.deepEqual(["all", "active", "inactive"].map(count), ["2", "1", "1"]);
  for (const key of ["pinned", "issues", "pending"]) assert.equal(filter(key), null);

  pin();
  assert.equal(count("pinned"), "1");
  filter("pinned").click();
  pin();
  assert.equal(count("pinned"), "0");
  assert.equal(filter("pinned").getAttribute("aria-pressed"), "true");
  assert.equal(app.element.querySelectorAll(".mm-row").length, 0);
  filter("all").click();
  assert.equal(filter("pinned"), null);

  dialogConfirm = true;
  toggle("conflicting");
  await nextTurn();
  assert.equal(count("issues"), "2");
  assert.equal(count("pending"), "1");
  assert.equal(count("inactive"), "0");
  filter("issues").click();
  toggle("conflicting");
  assert.equal(count("issues"), "0");
  assert.equal(filter("issues").getAttribute("aria-pressed"), "true");
  filter("all").click();
  assert.equal(filter("issues"), null);

  toggle("normal");
  assert.equal(count("pending"), "1");
  assert.equal(count("active"), "0");
  filter("pending").click();
  toggle("normal");
  assert.equal(count("pending"), "0");
  assert.equal(filter("pending").getAttribute("aria-pressed"), "true");
  filter("all").click();
  assert.equal(filter("pending"), null);
  await app.close({allowUnsaved: true});
});

test("enabling a dependency updates the draft and footer", async () => {
  reset([mod("lib"), mod("feature", {relationships: {requires: [{id: "lib"}]}})]);
  const app = await render();
  const input = app.element.querySelector('.mm-row[data-node-id="feature"] input[data-action="toggle-module"]');
  input.checked = true;
  input.dispatchEvent(new dom.window.Event("change", {bubbles: true}));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(app.element.querySelector('.mm-row[data-node-id="feature"] input').checked, true);
  assert.equal(app.element.querySelector('.mm-row[data-node-id="lib"] input').checked, true);
  assert.match(app.element.querySelector(".mm-footer-status").textContent, /2 changes not saved/);
  assert.equal(app.element.querySelector('[data-action="save"]').disabled, false);
  await app.close({allowUnsaved: true});
});

test("details appear on selection and the close button restores focus to the row", async () => {
  reset([mod("lib", {active: true}), mod("feature", {active: true, relationships: {requires: [{id: "lib"}]}})], {lib: true, feature: true});
  const app = await render();
  assert.equal(app.element.querySelector(".mm-details"), null);
  row(app, "feature").querySelector(".mm-row__main").click();
  assert.match(app.element.querySelector(".mm-details").textContent, /feature/);
  assert.match(app.element.querySelector(".mm-details").textContent, /v1\.0\.0/);
  assert.match(app.element.querySelector(".mm-details").textContent, /Tester/);
  assert.match(app.element.querySelector(".mm-details").textContent, /Requires/);
  assert.equal(app.element.querySelector(".mm-workspace").classList.contains("has-selection"), true);
  app.element.querySelector('[data-action="close-details"]').click();
  assert.equal(app.element.querySelector(".mm-details"), null);
  assert.equal(app.element.querySelector(".mm-workspace").classList.contains("has-selection"), false);
  assert.equal(document.activeElement, row(app, "feature").querySelector(".mm-row__main"));
  await app.close({allowUnsaved: true});
});

test("Escape dismisses graph, focused query and details in order before bubbling to Foundry", async () => {
  reset([mod("lib"), mod("feature", {relationships: {requires: [{id: "lib"}]}})]);
  const app = await render();
  const search = app.element.querySelector(".mm-search input");
  const details = () => app.element.querySelector(".mm-details");
  const title = () => row(app, "feature").querySelector(".mm-row__main");
  title().focus();
  title().click();
  assert.equal(keydown(title(), "/").defaultPrevented, true);
  assert.equal(document.activeElement, search);
  search.value = "feature";
  search.dispatchEvent(new Event("input", {bubbles: true}));

  row(app, "feature").querySelector('[data-action="open-graph-module"]').click();
  assert.equal(keydown(document.activeElement, "Escape").defaultPrevented, true);
  assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, true);
  assert.equal(search.value, "feature");
  assert.ok(details());

  search.focus();
  assert.equal(keydown(search, "Escape").defaultPrevented, true);
  assert.equal(search.value, "");
  assert.ok(details());

  let reachedFoundry = 0;
  const foundryKeydown = event => { if (event.key === "Escape") reachedFoundry++; };
  window.addEventListener("keydown", foundryKeydown);
  try {
    assert.equal(keydown(search, "Escape").defaultPrevented, true);
    assert.equal(reachedFoundry, 0);
    assert.equal(details(), null);
    assert.equal(document.activeElement, title());
    assert.equal(app.rendered, true);

    assert.equal(keydown(title(), "Escape").defaultPrevented, false);
    assert.equal(reachedFoundry, 1);
  } finally {
    window.removeEventListener("keydown", foundryKeydown);
  }
  await app.close({allowUnsaved: true});
});

test("Escape leaves details open if focus is elsewhere or another dialog is above", async () => {
  reset([mod("idle")]);
  const app = await render();
  row(app, "idle").querySelector(".mm-row__main").click();
  const details = () => app.element.querySelector(".mm-details");
  const close = details().querySelector('[data-action="close-details"]');
  const dialog = document.createElement("dialog");
  dialog.open = true;
  dialog.style.zIndex = "101";
  app.element.style.zIndex = "100";
  const outside = document.createElement("button");
  dialog.append(outside);
  document.body.append(dialog);

  outside.focus();
  assert.equal(keydown(outside, "Escape").defaultPrevented, false);
  assert.ok(details());
  close.focus();
  assert.equal(keydown(close, "Escape").defaultPrevented, false);
  assert.ok(details());

  dialog.style.zIndex = "99";
  assert.equal(keydown(close, "Escape").defaultPrevented, true);
  assert.equal(details(), null);
  assert.equal(document.activeElement, row(app, "idle").querySelector(".mm-row__main"));
  dialog.remove();
  await app.close({allowUnsaved: true});
});

test("row icons distinguish unsaved edits, saved reloads, errors, warnings and required modules", async () => {
  reset([
    mod("normal"),
    mod("enable"),
    mod("disable", {active: true}),
    mod("saved"),
    mod("reverse-saved"),
    mod("broken", {availability: 2, relationships: {requires: [{id: "missing-a"}, {id: "missing-b"}]}}),
    mod("wrong-system", {relationships: {systems: [{id: "pf2e"}]}}),
    mod("wrong-core", {incompatibleWithCoreVersion: true}),
    mod("unverified", {availability: 2}),
    mod("required", {active: true})
  ], {saved: true, "reverse-saved": true});
  game.world.relationships.requires = [{id: "required"}];
  const app = await render();
  const status = (id, kind) => row(app, id).querySelector(`.mm-row__status--${kind}`);
  const assertStatus = (id, kind, expected, iconClass) => {
    const node = status(id, kind);
    assert.equal(node.dataset.tooltip, expected);
    assert.equal(node.getAttribute("aria-label"), expected);
    assert.equal(node.textContent, "");
    if (iconClass) assert.ok(node.querySelector(`.${iconClass}`));
  };

  assert.equal(row(app, "normal").querySelector(".mm-row__status"), null);
  assert.equal(row(app, "normal").classList.contains("is-inactive"), true);
  assertStatus("required", "required", "Required by the world or system", "fa-lock");
  assert.equal(row(app, "required").querySelector("input").disabled, true);
  assertStatus("broken", "error", "Missing required dependency missing-a. (2 errors total)", "fa-triangle-exclamation");
  assertStatus("broken", "warning", "This module is not verified for the current Foundry version.");
  assertStatus("wrong-system", "error", "This module only supports pf2e, not the current system.", "fa-triangle-exclamation");
  assertStatus("wrong-core", "error", "This module is not compatible with the current Foundry version.", "fa-triangle-exclamation");
  assertStatus("unverified", "warning", "This module is not verified for the current Foundry version.");
  assert.equal(status("unverified", "error"), null);
  assertStatus("saved", "pending", "Saved; takes effect after reload", "fa-clock");
  assertStatus("reverse-saved", "pending", "Saved; takes effect after reload", "fa-clock");

  for (const id of ["enable", "disable", "reverse-saved"]) row(app, id).querySelector("input").click();
  assertStatus("enable", "unsaved", "Unsaved: will enable");
  for (const id of ["disable", "reverse-saved"]) assertStatus(id, "unsaved", "Unsaved: will disable");
  assert.equal(status("reverse-saved", "pending"), null);
  assert.equal(row(app, "enable").classList.contains("is-inactive"), false);
  assert.equal(row(app, "disable").classList.contains("is-inactive"), true);
  const group = app.element.querySelector('[data-group-id="sys:standalone"]');
  assert.equal(group.querySelector(".mm-group__pill--modified").textContent, "4");
  assert.equal(group.querySelector(".mm-group__pill--error").textContent, "4");
  assert.equal(group.querySelector(".mm-group__pill--warning"), null);
  assert.match(group.querySelector(".mm-group__toggle").getAttribute("aria-description"), /Unsaved or waiting for reload: 4/);
  await app.close({allowUnsaved: true});
});

test("group tooltips keep cross-group information out of the heading and selection marks direct neighbors", async () => {
  reset([
    mod("shared", {title: "Shared Base", active: true}),
    mod("main", {title: "Main", active: true, relationships: {requires: [{id: "shared"}]}}),
    mod("secondary"),
    mod("feature", {relationships: {requires: [{id: "main"}, {id: "secondary"}, {id: "shared"}]}}),
    mod("child", {relationships: {requires: [{id: "feature"}]}}),
    mod("descendant", {relationships: {requires: [{id: "child"}]}}),
    mod("other", {relationships: {requires: [{id: "shared"}]}}),
    mod("other-child", {relationships: {requires: [{id: "other"}]}}),
    mod("library-consumer", {relationships: {requires: [{id: "shared"}]}})
  ], {}, ["feature"]);
  const app = await render();
  const group = id => app.element.querySelector(`.mm-group[data-group-id="${id}"]`);
  const head = group("eco:main").querySelector(".mm-group__head");
  const toggle = head.querySelector(".mm-group__toggle");
  assert.match(toggle.dataset.tooltip, /Shared libraries: Shared Base/);
  assert.doesNotMatch(head.textContent, /Shared Base|enabled|cross-group/);
  const ratio = head.querySelector(".mm-group__ratio");
  assert.equal(ratio.textContent, "1/5");
  assert.equal(ratio.dataset.tooltip, "Enabled: 1 / Total: 5");
  assert.match(group("lib:shared").querySelector(".mm-group__toggle").dataset.tooltip, /Cross-group references: 3/);
  assert.equal(head.querySelector(".mm-group__pill--pinned"), null);
  toggle.click();
  assert.equal(group("eco:main").querySelector(".mm-group__pill--pinned").textContent, "1");
  group("eco:main").querySelector(".mm-group__toggle").click();

  row(app, "feature").querySelector(".mm-row__main").click();
  const related = className => Array.from(app.element.querySelectorAll(`.mm-row.${className}`), item => item.dataset.nodeId).sort();
  assert.deepEqual(related("is-upstream"), ["main", "secondary"]);
  assert.deepEqual(related("is-downstream"), ["child"]);
  app.element.querySelector('[data-action="close-details"]').click();
  assert.deepEqual(related("is-upstream"), []);
  assert.deepEqual(related("is-downstream"), []);
  await app.close({allowUnsaved: true});
});

test("canceling cascade keeps the draft clean and confirming disables active dependents", async () => {
  reset([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [{id: "lib"}]}})
  ]);
  const app = await render();
  const inputs = () => ["lib", "feature"].map(id => row(app, id).querySelector("input"));
  inputs()[0].click();
  await nextTurn();
  assert.equal(confirmations.at(-1).window.title, "Disable dependent modules?");
  assert.match(confirmations.at(-1).content.textContent, /feature/);
  assert.deepEqual(inputs().map(input => input.checked), [true, true]);
  assert.equal(app.hasUnsavedChanges(), false);

  dialogConfirm = true;
  inputs()[0].click();
  await nextTurn();
  assert.deepEqual(inputs().map(input => input.checked), [false, false]);
  assert.equal(app.hasUnsavedChanges(), true);
  assert.deepEqual(configured, {});
  await app.close({allowUnsaved: true});
});

test("saving writes the world setting and keeps pending reload visible", async () => {
  reset([mod("lib"), mod("feature")]);
  const app = await render();
  const input = app.element.querySelector('.mm-row[data-node-id="feature"] input[data-action="toggle-module"]');
  input.checked = true;
  input.dispatchEvent(new dom.window.Event("change", {bubbles: true}));
  await new Promise(resolve => setTimeout(resolve, 0));
  app.element.querySelector('[data-action="save"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(configured.feature, true);
  assert.match(app.element.querySelector(".mm-footer-status").textContent, /waiting for reload/);
  assert.equal(app.element.querySelector(".mm-banner"), null);
  const reload = app.element.querySelectorAll('[data-action="reload"]');
  assert.equal(reload.length, 1);
  assert.equal(reload[0].hidden, false);
  assert.ok(reload[0].closest(".mm-footer"));
  assert.ok(row(app, "feature").querySelector(".mm-row__status--pending"));
  assert.equal(row(app, "feature").querySelector(".mm-row__status--unsaved"), null);
  await app.close({allowUnsaved: true});
});

test("opening a second manager preserves an existing unsaved draft", async () => {
  reset([mod("idle")]);
  const first = await render();
  const input = first.element.querySelector('.mm-row[data-node-id="idle"] input[data-action="toggle-module"]');
  input.checked = true;
  input.dispatchEvent(new dom.window.Event("change", {bubbles: true}));
  await new Promise(resolve => setTimeout(resolve, 0));
  const second = new ModManagerApp();
  await second.render({force: true});
  assert.equal(first.rendered, true);
  assert.equal(second.rendered, false);
  assert.match(first.element.querySelector(".mm-footer-status").textContent, /change not saved/);
  await first.close({allowUnsaved: true});
});

test("closing with a dirty draft asks for confirmation", async () => {
  reset([mod("idle")]);
  const app = await render();
  const input = app.element.querySelector('.mm-row[data-node-id="idle"] input[data-action="toggle-module"]');
  input.checked = true;
  input.dispatchEvent(new dom.window.Event("change", {bubbles: true}));
  await new Promise(resolve => setTimeout(resolve, 0));
  dialogConfirm = false;
  await app.close();
  assert.equal(app.rendered, true);
  dialogConfirm = true;
  await app.close();
  assert.equal(app.rendered, false);
});

test("displays cold vault status without polluting Issues, confirms re-enable, and hydrates reactively", async () => {
  let currentSealed = {
    active: false,
    snapshotId: null,
    contentHash: null,
    modules: []
  };
  let asyncSealed = {
    active: true,
    snapshotId: "snap-m5",
    contentHash: "abc123",
    modules: [
      {moduleId: "sealed-pack", title: "Sealed Pack", packCount: 3, entryCount: 150, collections: ["sealed-pack.items"]}
    ]
  };
  reset([
    mod("cold-fish", {
      active: true,
      api: {
        getSealedModules: () => currentSealed,
        loadSealedModules: async () => {
          currentSealed = asyncSealed;
          return currentSealed;
        }
      }
    }),
    mod("sealed-pack", {title: "Sealed Pack", active: false})
  ], {"cold-fish": true});

  const app = await render();
  await nextTurn();

  const statusNode = row(app, "sealed-pack").querySelector(".mm-row__status--cold-vault");
  assert.ok(statusNode);
  assert.equal(statusNode.textContent, "");
  assert.equal(statusNode.dataset.tooltip, "Indexed in Cold Vault (3 packs, 150 entries)");
  assert.equal(statusNode.getAttribute("aria-label"), statusNode.dataset.tooltip);
  assert.equal(app.element.querySelector('[data-filter="issues"]'), null);

  row(app, "sealed-pack").querySelector(".mm-row__main").click();
  assert.ok(app.element.querySelector(".mm-badge--cold-vault"));
  assert.match(app.element.querySelector(".mm-details-note--cold-vault").textContent, /3 pack\(s\) \(150 entries\)/);

  // Cancel soft confirmation keeps the sealed module disabled.
  dialogConfirm = false;
  row(app, "sealed-pack").querySelector("input").click();
  await nextTurn();
  assert.equal(confirmations.at(-1).window.title, "Already indexed in Cold Vault");
  assert.equal(row(app, "sealed-pack").querySelector("input").checked, false);
  assert.equal(app.hasUnsavedChanges(), false);

  // Confirm soft prompt enables in draft and surfaces coldVaultActive warning.
  dialogConfirm = true;
  row(app, "sealed-pack").querySelector("input").click();
  await nextTurn();
  assert.equal(row(app, "sealed-pack").querySelector("input").checked, true);
  assert.ok(row(app, "sealed-pack").querySelector(".mm-row__status--warning"));
  assert.ok(app.element.querySelector('[data-filter="issues"]'));

  // Snapshot change hook updates state reactively and detaches on close.
  asyncSealed = {active: true, snapshotId: "snap-m5-2", contentHash: "def456", modules: []};
  currentSealed = asyncSealed;
  Hooks.callAll("coldFishSnapshotChanged");
  await nextTurn();
  assert.equal(row(app, "sealed-pack").querySelector(".mm-row__status--cold-vault"), null);
  assert.equal((hooks.get("coldFishSnapshotChanged") ?? []).length, 1);

  await app.close({allowUnsaved: true});
  assert.equal((hooks.get("coldFishSnapshotChanged") ?? []).length, 0);
});

test("clicking starred cards or catalog rows syncs selection in place without scrolling", async () => {
  reset([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [{id: "lib"}]}}),
    mod("child", {relationships: {requires: [{id: "feature"}]}}),
    mod("idle")
  ], {lib: true, feature: true}, ["feature", "idle"]);

  const app = await render();
  const main = app.element.querySelector(".mm-main");
  const scrollCalls = [];
  main.scrollTo = options => { scrollCalls.push(options); };
  Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
  Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
  main.getBoundingClientRect = () => ({top: 100, bottom: 500, height: 400});

  const featureRow = row(app, "feature");
  const featureBtn = featureRow.querySelector(".mm-row__main");
  const libRow = row(app, "lib");
  const childRow = row(app, "child");
  const idleRow = row(app, "idle");
  const featureCard = app.element.querySelector('.mm-starred-card[data-node-id="feature"]');
  const idleCard = app.element.querySelector('.mm-starred-card[data-node-id="idle"]');

  // Keep rows far below the viewport to verify direct clicks never scroll to them.
  for (const item of [libRow, featureRow, childRow, idleRow]) {
    item.getBoundingClientRect = () => ({top: 900, bottom: 930, height: 30});
  }

  featureCard.querySelector(".mm-starred-card__main").click();
  assert.equal(scrollCalls.length, 0);
  assert.equal(app.element.querySelector('.mm-starred-card[data-node-id="feature"]'), featureCard);
  assert.equal(row(app, "feature"), featureRow);
  assert.equal(featureCard.classList.contains("is-selected"), true);
  assert.equal(featureCard.querySelector(".mm-starred-card__main").getAttribute("aria-current"), "true");
  assert.equal(featureRow.classList.contains("is-selected"), true);
  assert.equal(featureBtn.getAttribute("aria-current"), "true");
  assert.equal(libRow.classList.contains("is-upstream"), true);
  assert.equal(childRow.classList.contains("is-downstream"), true);
  assert.match(app.element.querySelector(".mm-details").textContent, /feature/);

  // Clicking a catalog row updates classes and details in place without rebuilding DOM or scrolling.
  idleRow.querySelector(".mm-row__main").click();
  assert.equal(scrollCalls.length, 0);
  assert.equal(row(app, "feature"), featureRow);
  assert.equal(row(app, "idle"), idleRow);
  assert.equal(app.element.querySelector('.mm-starred-card[data-node-id="idle"]'), idleCard);
  assert.equal(featureRow.classList.contains("is-selected"), false);
  assert.equal(featureBtn.getAttribute("aria-current"), "false");
  assert.equal(libRow.classList.contains("is-upstream"), false);
  assert.equal(childRow.classList.contains("is-downstream"), false);
  assert.equal(featureCard.classList.contains("is-selected"), false);
  assert.equal(idleRow.classList.contains("is-selected"), true);
  assert.equal(idleCard.classList.contains("is-selected"), true);
  assert.match(app.element.querySelector(".mm-details").textContent, /idle/);

  await app.close({allowUnsaved: true});
});

test("opening and closing details compensates scrollTop for starred shelf reflow and prevents focus scroll", async () => {
  reset([
    mod("alpha"),
    mod("beta"),
    mod("gamma")
  ], {}, ["alpha", "beta", "gamma"]);

  const app = await render();
  const workspace = app.element.querySelector(".mm-workspace");
  const main = app.element.querySelector(".mm-main");
  Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
  Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
  main.getBoundingClientRect = () => ({top: 100, bottom: 500, height: 400});
  main.scrollTop = 200;

  const shift = () => (workspace.classList.contains("has-selection") ? 72 : 0);
  row(app, "alpha").getBoundingClientRect = () => ({top: 40 + shift(), bottom: 70 + shift(), height: 30});
  row(app, "beta").getBoundingClientRect = () => ({top: 260 + shift(), bottom: 290 + shift(), height: 30});
  row(app, "gamma").getBoundingClientRect = () => ({top: 320 + shift(), bottom: 350 + shift(), height: 30});

  const betaBtn = row(app, "beta").querySelector(".mm-row__main");
  const focusCalls = [];
  const originalFocus = betaBtn.focus.bind(betaBtn);
  betaBtn.focus = options => {
    focusCalls.push(options);
    originalFocus(options);
  };

  betaBtn.click();
  assert.equal(workspace.classList.contains("has-selection"), true);
  assert.equal(main.scrollTop, 272);

  app.element.querySelector('[data-action="close-details"]').click();
  assert.equal(workspace.classList.contains("has-selection"), false);
  assert.equal(main.scrollTop, 200);
  assert.deepEqual(focusCalls, [{preventScroll: true}]);

  await app.close({allowUnsaved: true});
});

test("explicit jumps scroll smoothly only when offscreen, pulse target row, and respect reduced motion", async () => {
  reset([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [{id: "lib"}], recommends: [{id: "other-a"}]}}),
    mod("child", {relationships: {requires: [{id: "feature"}]}}),
    mod("other-a", {active: true}),
    mod("other-b", {relationships: {requires: [{id: "other-a"}]}})
  ], {lib: true, feature: true});

  const originalMatchMedia = window.matchMedia;
  const originalGetRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  let reducedMotion = false;
  const rowRects = new Map([
    ["lib", {top: 900, bottom: 930, height: 30}],
    ["feature", {top: 220, bottom: 250, height: 30}],
    ["child", {top: 260, bottom: 290, height: 30}],
    ["other-a", {top: 900, bottom: 930, height: 30}],
    ["other-b", {top: 940, bottom: 970, height: 30}]
  ]);
  const groupRects = new Map();
  window.matchMedia = query => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
    media: query,
    addEventListener() {},
    removeEventListener() {}
  });
  dom.window.HTMLElement.prototype.getBoundingClientRect = function() {
    if (this.classList?.contains("mm-row") && rowRects.has(this.dataset.nodeId)) {
      return rowRects.get(this.dataset.nodeId);
    }
    if (this.classList?.contains("mm-group") && groupRects.has(this.dataset.groupId)) {
      return groupRects.get(this.dataset.groupId).card;
    }
    if (this.classList?.contains("mm-group__head")) {
      const groupId = this.closest?.(".mm-group")?.dataset?.groupId;
      if (groupId && groupRects.has(groupId)) return groupRects.get(groupId).head;
    }
    return originalGetRect.call(this);
  };

  try {
    const app = await render();
    const main = app.element.querySelector(".mm-main");
    const scrollCalls = [];
    main.scrollTo = options => {
      scrollCalls.push(options);
      if (typeof options?.top === "number") main.scrollTop = options.top;
    };
    Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
    Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
    main.getBoundingClientRect = () => ({top: 100, bottom: 500, height: 400});
    main.scrollTop = 120;

    // Select feature directly (no scroll), then jump to visible child in Details: no scroll, pulse added.
    row(app, "feature").querySelector(".mm-row__main").click();
    assert.equal(scrollCalls.length, 0);

    app.element.querySelector('.mm-details [data-action="select-module"][data-node-id="child"]').click();
    assert.equal(scrollCalls.length, 0);
    assert.equal(row(app, "child").classList.contains("is-arriving"), true);

    // Jump back to feature, then jump to offscreen lib: scrolls smoothly to center (920 - 185 = 735) and pulses.
    app.element.querySelector('.mm-details [data-action="select-module"][data-node-id="feature"]').click();
    scrollCalls.length = 0;
    app.element.querySelector('.mm-details [data-action="select-module"][data-node-id="lib"]').click();
    assert.deepEqual(scrollCalls, [{top: 735, behavior: "smooth"}]);
    assert.equal(row(app, "lib").classList.contains("is-arriving"), true);

    // Focus group: skips scroll when tall group header is visible; scrolls with 10px top margin when offscreen.
    groupRects.set("eco:lib", {
      card: {top: 110, bottom: 610, height: 500},
      head: {top: 110, bottom: 144, height: 34}
    });
    scrollCalls.length = 0;
    app.element.querySelector('.mm-details [data-action="focus-group"]').click();
    assert.equal(scrollCalls.length, 0);

    main.scrollTop = 120;
    groupRects.set("eco:lib", {
      card: {top: 850, bottom: 1350, height: 500},
      head: {top: 850, bottom: 884, height: 34}
    });
    app.element.querySelector('.mm-details [data-action="focus-group"]').click();
    assert.deepEqual(scrollCalls, [{top: 860, behavior: "smooth"}]);

    // Jumping via select-module to a collapsed group expands it and scrolls smoothly to the newly created row.
    row(app, "feature").querySelector(".mm-row__main").click();
    app.element.querySelector('[data-group-id="eco:other-a"] [data-action="toggle-group"]').click();
    assert.equal(app.element.querySelector('[data-group-id="eco:other-a"]').classList.contains("is-collapsed"), true);
    assert.equal(row(app, "other-a"), null);
    scrollCalls.length = 0;
    main.scrollTop = 120;
    app.element.querySelector('.mm-details [data-action="select-module"][data-node-id="other-a"]').click();
    assert.equal(app.element.querySelector('[data-group-id="eco:other-a"]').classList.contains("is-collapsed"), false);
    assert.deepEqual(scrollCalls, [{top: 735, behavior: "smooth"}]);
    assert.equal(row(app, "other-a").classList.contains("is-arriving"), true);

    // Locating from the graph with reduced motion uses instant scroll and skips the arrival pulse.
    app.element.querySelector('[data-group-id="eco:lib"] [data-action="toggle-group"]').click();
    app.element.querySelector('.mm-toolbar [data-action="open-graph"]').click();
    app.element.querySelector('.mm-node[data-node-id="lib"]').dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true}));
    scrollCalls.length = 0;
    reducedMotion = true;
    main.scrollTop = 120;
    app.element.querySelector('[data-action="locate-selection"]').click();
    assert.equal(app.element.querySelector(".mm-graph-overlay").hidden, true);
    assert.equal(app.element.querySelector('[data-group-id="eco:lib"]').classList.contains("is-collapsed"), false);
    assert.deepEqual(scrollCalls, [{top: 735, behavior: "auto"}]);
    assert.equal(row(app, "lib").classList.contains("is-arriving"), false);

    await app.close({allowUnsaved: true});
  } finally {
    window.matchMedia = originalMatchMedia;
    dom.window.HTMLElement.prototype.getBoundingClientRect = originalGetRect;
  }
});

test("cold vault batch strip plans safe disables cleanly and supports openModManagerAsync action", async () => {
  const sealedState = {
    active: true,
    snapshotId: "snap-batch",
    contentHash: "hash-batch",
    modules: [
      {moduleId: "sealed-safe-a", title: "Sealed Safe A", packCount: 2, entryCount: 25, collections: ["sealed-safe-a.items"]},
      {moduleId: "sealed-safe-b", title: "Sealed Safe B", packCount: 3, entryCount: 45, collections: ["sealed-safe-b.spells"]},
      {moduleId: "sealed-blocked", title: "Sealed Blocked", packCount: 1, entryCount: 12, collections: ["sealed-blocked.misc"]}
    ]
  };
  let hydrated = false;
  reset([
    mod("cold-fish", {
      active: true,
      api: {
        getSealedModules: () => (hydrated ? sealedState : {active: false, snapshotId: null, contentHash: null, modules: []}),
        loadSealedModules: async () => {
          hydrated = true;
          return sealedState;
        }
      }
    }),
    mod("sealed-safe-a", {title: "Sealed Safe A", active: true}),
    mod("sealed-safe-b", {title: "Sealed Safe B", active: true}),
    mod("sealed-blocked", {title: "Sealed Blocked", active: true}),
    mod("hot-user", {title: "Hot User", active: true, relationships: {requires: [{id: "sealed-blocked"}]}})
  ], {
    "cold-fish": true,
    "sealed-safe-a": true,
    "sealed-safe-b": true,
    "sealed-blocked": true,
    "hot-user": true
  });

  // Read-only user sees no batch disable button on strip.
  const prevCan = game.user.can;
  game.user.can = () => false;
  const readonlyApp = await render();
  await nextTurn();
  const readonlyStrip = readonlyApp.element.querySelector(".mm-cold-strip");
  assert.equal(readonlyStrip.hidden, false);
  assert.equal(readonlyStrip.querySelector('[data-action="disable-cold-vault"]'), null);
  await readonlyApp.close({allowUnsaved: true});
  game.user.can = prevCan;

  // openModManagerAsync with action hydrates Cold Vault and shows confirmation; cancel keeps draft clean.
  hydrated = false;
  dialogConfirm = false;
  const app = await openModManagerAsync({action: "disable-cold-vault"});
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].window.title, "Plan disabling Cold Vault modules?");
  assert.match(confirmations[0].content.textContent, /Sealed Safe A/);
  assert.match(confirmations[0].content.textContent, /Sealed Safe B/);
  assert.match(confirmations[0].content.textContent, /Sealed Blocked/);
  assert.match(confirmations[0].content.textContent, /Hot User/);
  assert.equal(app.hasUnsavedChanges(), false);

  const strip = app.element.querySelector(".mm-cold-strip");
  assert.equal(strip.hidden, false);
  assert.match(strip.textContent, /2 sealed module/);
  assert.match(strip.textContent, /1 kept enabled/);
  const btn = strip.querySelector('[data-action="disable-cold-vault"]');
  assert.ok(btn);

  // Confirming disables safe sealed modules in draft while protecting blocked one and enabling Save.
  dialogConfirm = true;
  btn.click();
  await nextTurn();
  assert.equal(row(app, "sealed-safe-a").querySelector("input").checked, false);
  assert.equal(row(app, "sealed-safe-b").querySelector("input").checked, false);
  assert.equal(row(app, "sealed-blocked").querySelector("input").checked, true);
  assert.equal(app.element.querySelector('[data-action="save"]').disabled, false);
  assert.equal(app.element.querySelector(".mm-cold-strip").hidden, false);
  assert.equal(app.element.querySelector('[data-action="disable-cold-vault"]'), null);
  assert.match(app.element.querySelector(".mm-cold-strip").textContent, /1 kept enabled/);

  await app.close({allowUnsaved: true});
});

test("clicking switches prevents focus scroll, updates DOM in place, and preserves scrollTop", async () => {
  reset([
    mod("lib"),
    mod("feature", {relationships: {requires: [{id: "lib"}]}}),
    mod("idle", {active: true})
  ], {idle: true}, ["idle", "feature"]);

  const app = await render();
  const main = app.element.querySelector(".mm-main");
  Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
  Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
  main.scrollTop = 240;

  const group = app.element.querySelector('[data-group-id="eco:lib"]');
  const libRow = row(app, "lib");
  const featureRow = row(app, "feature");
  const idleRow = row(app, "idle");
  const idleCard = app.element.querySelector('.mm-starred-card[data-node-id="idle"]');
  const featureCard = app.element.querySelector('.mm-starred-card[data-node-id="feature"]');
  const featureInput = featureRow.querySelector("input");
  const focusCalls = [];
  const originalFocus = featureInput.focus.bind(featureInput);
  featureInput.focus = options => {
    focusCalls.push(options);
    originalFocus(options);
  };

  const track = featureRow.querySelector(".mm-row__switch-track");
  const mousedown = new dom.window.MouseEvent("mousedown", {button: 0, bubbles: true, cancelable: true});
  track.dispatchEvent(mousedown);
  assert.equal(mousedown.defaultPrevented, true);

  const click = new dom.window.MouseEvent("click", {bubbles: true, cancelable: true});
  track.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true);
  await nextTurn();

  assert.deepEqual(focusCalls, [{preventScroll: true}]);
  assert.equal(document.activeElement, featureInput);
  assert.equal(app.element.querySelector('[data-group-id="eco:lib"]'), group);
  assert.equal(row(app, "lib"), libRow);
  assert.equal(row(app, "feature"), featureRow);
  assert.equal(row(app, "idle"), idleRow);
  assert.equal(app.element.querySelector('.mm-starred-card[data-node-id="idle"]'), idleCard);
  assert.equal(app.element.querySelector('.mm-starred-card[data-node-id="feature"]'), featureCard);
  assert.equal(featureInput.checked, true);
  assert.equal(libRow.querySelector("input").checked, true);
  assert.ok(featureRow.querySelector(".mm-row__status--unsaved"));
  assert.ok(libRow.querySelector(".mm-row__status--unsaved"));
  assert.equal(group.querySelector(".mm-group__ratio").textContent, "2/2");
  assert.equal(group.querySelector(".mm-group__pill--modified").textContent, "2");
  assert.equal(main.scrollTop, 240);

  // Toggling via details switch preserves both .mm-main.scrollTop and .mm-details.scrollTop.
  idleRow.querySelector(".mm-row__main").click();
  const details = app.element.querySelector(".mm-details");
  details.scrollTop = 150;
  const detailsTrack = details.querySelector(".mm-details-switch .mm-row__switch-track");
  const detailsMousedown = new dom.window.MouseEvent("mousedown", {button: 0, bubbles: true, cancelable: true});
  detailsTrack.dispatchEvent(detailsMousedown);
  assert.equal(detailsMousedown.defaultPrevented, true);
  const detailsClick = new dom.window.MouseEvent("click", {bubbles: true, cancelable: true});
  detailsTrack.dispatchEvent(detailsClick);
  assert.equal(detailsClick.defaultPrevented, true);
  await nextTurn();

  assert.equal(app.element.querySelector(".mm-details").scrollTop, 150);
  assert.equal(main.scrollTop, 240);
  assert.equal(row(app, "idle"), idleRow);
  assert.equal(app.element.querySelector('.mm-starred-card[data-node-id="idle"]'), idleCard);
  assert.equal(idleRow.querySelector("input").checked, false);

  // Flat view also updates rows in place and preserves scrollTop.
  app.element.querySelector('[data-action="view-flat"]').click();
  main.scrollTop = 180;
  const flatIdleRow = row(app, "idle");
  flatIdleRow.querySelector(".mm-row__switch-track").dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true}));
  await nextTurn();
  assert.equal(row(app, "idle"), flatIdleRow);
  assert.equal(flatIdleRow.classList.contains("is-inactive"), false);
  assert.equal(main.scrollTop, 180);

  await app.close({allowUnsaved: true});
});

test("cold vault toggle compensates scrollTop when the cold-vault strip appears or hides", async () => {
  const sealedState = {
    active: true,
    snapshotId: "snap-scroll",
    contentHash: "hash-scroll",
    modules: [
      {moduleId: "sealed", title: "Sealed", packCount: 2, entryCount: 10, collections: ["sealed.items"]}
    ]
  };
  reset([
    mod("cold-fish", {
      active: true,
      api: {
        getSealedModules: () => sealedState,
        loadSealedModules: async () => sealedState
      }
    }),
    mod("sealed", {title: "Sealed", active: false}),
    mod("other")
  ], {"cold-fish": true});

  const app = await render();
  await nextTurn();
  const main = app.element.querySelector(".mm-main");
  Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
  Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
  main.getBoundingClientRect = () => ({top: 100, bottom: 500, height: 400});
  main.scrollTop = 500;

  const strip = app.element.querySelector(".mm-cold-strip");
  const sealedRow = row(app, "sealed");
  const stripShift = () => (strip.hidden ? 0 : 56);
  sealedRow.getBoundingClientRect = () => {
    const top = 300 + stripShift() - (main.scrollTop - 500);
    return {top, bottom: top + 30, height: 30};
  };

  dialogConfirm = true;
  sealedRow.querySelector(".mm-row__switch-track").dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true}));
  await nextTurn();
  assert.equal(strip.hidden, false);
  assert.equal(main.scrollTop, 556);
  assert.equal(sealedRow.getBoundingClientRect().top, 300);

  sealedRow.querySelector(".mm-row__switch-track").dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true}));
  await nextTurn();
  assert.equal(strip.hidden, true);
  assert.equal(main.scrollTop, 500);
  assert.equal(sealedRow.getBoundingClientRect().top, 300);

  await app.close({allowUnsaved: true});
});

test("filtered toggle compensates scrollTop when offscreen upstream and toggled row are removed", async () => {
  reset([
    mod("alpha", {title: "Alpha"}),
    mod("dep", {title: "Beta Dep"}),
    mod("leaf", {title: "Gamma Leaf", relationships: {requires: [{id: "dep"}]}}),
    mod("survivor", {title: "Zulu Survivor"})
  ]);

  const originalGetRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  try {
    const app = await render();
    app.element.querySelector('[data-filter="inactive"]').click();
    const main = app.element.querySelector(".mm-main");
    Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
    Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
    main.getBoundingClientRect = () => ({top: 100, bottom: 500, height: 400});
    main.scrollTop = 300;

    dom.window.HTMLElement.prototype.getBoundingClientRect = function() {
      if (this.classList?.contains("mm-row")) {
        const id = this.dataset.nodeId;
        const removed = !row(app, "dep") && !row(app, "leaf") ? 60 : 0;
        const delta = main.scrollTop - 300;
        if (id === "dep") return {top: 40 - delta, bottom: 70 - delta, height: 30};
        if (id === "leaf") return {top: 140 - delta, bottom: 170 - delta, height: 30};
        if (id === "survivor") {
          const top = 210 - removed - delta;
          return {top, bottom: top + 30, height: 30};
        }
      }
      return originalGetRect.call(this);
    };

    row(app, "leaf").querySelector(".mm-row__switch-track").dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true}));
    await nextTurn();
    assert.equal(row(app, "dep"), null);
    assert.equal(row(app, "leaf"), null);
    assert.equal(main.scrollTop, 240);
    assert.equal(row(app, "survivor").getBoundingClientRect().top, 210);

    await app.close({allowUnsaved: true});
  } finally {
    dom.window.HTMLElement.prototype.getBoundingClientRect = originalGetRect;
  }
});

test("blocked toggle keeps catalog DOM intact, compensates starred reflow, and blurs main focus before dialog", async () => {
  reset([
    mod("blocked", {relationships: {requires: [{id: "missing-pkg"}]}}),
    mod("star-a"),
    mod("star-b"),
    mod("star-c")
  ], {}, ["star-a", "star-b", "star-c"]);

  const originalDialogRender = DialogV2.prototype.render;
  let activeInsideMainAtDialog = null;
  const app = await render();
  const workspace = app.element.querySelector(".mm-workspace");
  const main = app.element.querySelector(".mm-main");
  Object.defineProperty(main, "clientHeight", {value: 400, configurable: true});
  Object.defineProperty(main, "scrollHeight", {value: 1600, configurable: true});
  main.getBoundingClientRect = () => ({top: 100, bottom: 500, height: 400});
  main.scrollTop = 200;

  const blockedRow = row(app, "blocked");
  const shift = () => (workspace.classList.contains("has-selection") ? 72 : 0);
  blockedRow.getBoundingClientRect = () => ({top: 260 + shift() - (main.scrollTop - 200), bottom: 290 + shift() - (main.scrollTop - 200), height: 30});

  DialogV2.prototype.render = function(...args) {
    activeInsideMainAtDialog = main.contains(document.activeElement);
    return originalDialogRender.apply(this, args);
  };
  try {
    blockedRow.querySelector(".mm-row__switch-track").dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true}));
    await nextTurn();
    assert.equal(row(app, "blocked"), blockedRow);
    assert.equal(blockedRow.querySelector("input").checked, false);
    assert.ok(app.element.querySelector(".mm-details"));
    assert.equal(main.scrollTop, 272);
    assert.equal(activeInsideMainAtDialog, false);
  } finally {
    DialogV2.prototype.render = originalDialogRender;
    await app.close({allowUnsaved: true});
  }
});

test("cancelling cascade, conflict, and cold-vault dialogs reverts in place and restores focus without scrolling", async () => {
  const sealedState = {
    active: true,
    snapshotId: "snap-cancel",
    contentHash: "hash-cancel",
    modules: [{moduleId: "sealed-mod", title: "Sealed Mod", packCount: 1, entryCount: 4, collections: ["sealed-mod.items"]}]
  };
  reset([
    mod("lib", {active: true}),
    mod("child", {active: true, relationships: {requires: [{id: "lib"}]}}),
    mod("normal", {active: true}),
    mod("conflict", {relationships: {conflicts: [{id: "normal"}]}}),
    mod("cold-fish", {
      active: true,
      api: {
        getSealedModules: () => sealedState,
        loadSealedModules: async () => sealedState
      }
    }),
    mod("sealed-mod", {active: false})
  ], {lib: true, child: true, normal: true, "cold-fish": true});

  const originalConfirm = DialogV2.confirm;
  const confirmFocusStates = [];
  const app = await render();
  await nextTurn();
  const main = app.element.querySelector(".mm-main");

  DialogV2.confirm = async function(options) {
    confirmFocusStates.push(main.contains(document.activeElement));
    return originalConfirm.call(this, options);
  };

  try {
    dialogConfirm = false;
    for (const [id, expectedChecked] of [["lib", true], ["conflict", false], ["sealed-mod", false]]) {
      const targetRow = row(app, id);
      const input = targetRow.querySelector("input");
      const focusCalls = [];
      const originalFocus = input.focus.bind(input);
      input.focus = options => {
        focusCalls.push(options);
        originalFocus(options);
      };

      targetRow.querySelector(".mm-row__switch-track").dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true}));
      await nextTurn();
      assert.equal(row(app, id), targetRow);
      assert.equal(input.checked, expectedChecked);
      assert.equal(document.activeElement, input);
      assert.ok(focusCalls.length > 0);
      assert.ok(focusCalls.every(call => call?.preventScroll === true));
    }
    assert.deepEqual(confirmFocusStates, [false, false, false]);
  } finally {
    DialogV2.confirm = originalConfirm;
    await app.close({allowUnsaved: true});
  }
});

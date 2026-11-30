import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPlan,
  buildCatalog,
  buildGraphView,
  buildTreeGuides,
  compareVersions,
  countModules,
  createDraft,
  diffDraft,
  evaluateDraft,
  matchesQuery,
  normalizeColdVault,
  pendingReloadIds,
  planDisableColdVault,
  planToggle,
  queryTokens,
  safeLocale,
  selectGroupedModules,
  selectModules,
  toConfiguration,
  upstreamClosure,
  validateChanges,
  validateDraft
} from "../module/scripts/catalog.mjs";

const system = {id: "dnd5e", title: "D&D 5e", version: "5.2.5"};

function mod(id, overrides = {}) {
  return {
    id,
    title: overrides.title ?? id,
    version: overrides.version ?? "1.0.0",
    active: overrides.active ?? false,
    description: overrides.description ?? `<p>${id} description</p>`,
    authors: overrides.authors ?? [{name: "Tester"}],
    tags: overrides.tags ?? [],
    relationships: overrides.relationships ?? {},
    availability: overrides.availability ?? 1,
    incompatibleWithCoreVersion: overrides.incompatibleWithCoreVersion ?? false,
    packs: [],
    scripts: []
  };
}

function relation(id, extra = {}) {
  return {id, type: "module", ...extra};
}

function catalogOf(modules, {configured = {}, world = null} = {}) {
  return buildCatalog({modules, system, world, configured, locale: "en"});
}

test("safeLocale falls back for module-scoped language keys", () => {
  assert.equal(safeLocale("cn.foundry_chn"), "en");
  assert.equal(safeLocale("zh-CN"), "zh-CN");
  assert.equal(safeLocale("cn"), "cn");
});

test("compareVersions follows Foundry's dotted and wildcard semantics", () => {
  assert.equal(compareVersions("13.351", "13.350"), 1);
  assert.equal(compareVersions("13.351", "13.351"), 0);
  assert.equal(compareVersions("13.351", "14"), -1);
  assert.equal(compareVersions("5.2.5", "5.2.x"), -1);
  assert.equal(compareVersions("5.2.0", "5.2.x"), -1);
});

test("normalizes dependencies and reports missing packages", () => {
  const catalog = catalogOf([
    mod("core-lib", {active: true}),
    mod("feature", {
      active: true,
      relationships: {requires: [relation("core-lib"), relation("absent-lib")]}
    })
  ], {configured: {"core-lib": true, feature: true}});

  const feature = catalog.entries.get("feature");
  assert.equal(feature.requires.length, 2);
  assert.equal(feature.requires[0].installed, true);
  assert.equal(feature.requires[1].installed, false);
  assert.equal(feature.requires[0].title, "core-lib");
  assert.ok(feature.baseIssues.some(issue => issue.code === "missingRequirement" && issue.params.id === "absent-lib"));
  assert.equal(catalog.dependents.get("core-lib").has("feature"), true);
});

test("systems entries default to type system and gate enablement", () => {
  const catalog = catalogOf([
    mod("portable"),
    mod("other-system", {relationships: {systems: [{id: "pf2e"}]}}),
    mod("too-new", {relationships: {systems: [{id: "dnd5e", compatibility: {minimum: "6"}}]}})
  ]);
  assert.equal(catalog.entries.get("portable").systemSupported, true);
  assert.equal(catalog.entries.get("other-system").systemSupported, false);
  assert.equal(catalog.entries.get("too-new").systemSupported, false);
  assert.ok(catalog.entries.get("too-new").baseIssues.some(issue => issue.code === "systemVersion"));
});

test("dependency version ranges block incompatible requirements", () => {
  const catalog = catalogOf([
    mod("lib", {version: "2.0.0", active: true}),
    mod("needs-old-lib", {
      relationships: {
        requires: [relation("lib", {compatibility: {minimum: "1.0.0", maximum: "1.9.9"}})]
      }
    })
  ], {configured: {lib: true}});
  const entry = catalog.entries.get("needs-old-lib");
  const issue = entry.baseIssues.find(item => item.code === "incompatibleRequirement");
  assert.ok(issue);
  assert.equal(issue.params.version, "2.0.0");

  const plan = planToggle(catalog, createDraft(catalog), "needs-old-lib", true);
  assert.equal(plan.ok, false);
  assert.ok(plan.errors.some(error => error.code === "incompatibleRequirement"));
});

test("mandatory modules protect their whole dependency closure", () => {
  const world = {relationships: {requires: [{id: "world-lib", type: "module"}]}};
  const catalog = catalogOf([
    mod("foundation"),
    mod("world-lib", {active: true, relationships: {requires: [relation("foundation")]}})
  ], {configured: {"world-lib": true, foundation: true}, world});

  assert.equal(catalog.entries.get("world-lib").mandatory, true);
  assert.equal(catalog.entries.get("foundation").mandatory, true);
  assert.equal(catalog.entries.get("foundation").mandatoryReason.code, "requiredBy");

  const draft = createDraft(catalog);
  const plan = planToggle(catalog, draft, "foundation", false);
  assert.equal(plan.ok, false);
  assert.ok(plan.errors.some(error => error.code === "mandatoryModule"));
});

test("search matches names, authors, descriptions and dependency titles", () => {
  const catalog = catalogOf([
    mod("socketlib", {title: "SocketLib", active: true}),
    mod("combat-helper", {
      title: "Combat Helper",
      description: "<p>Automation for tables</p>",
      relationships: {requires: [relation("socketlib")]}
    })
  ]);
  const byLibrary = selectModules(catalog, {query: "socketlib"});
  assert.deepEqual([...byLibrary.matchedIds].sort(), ["combat-helper", "socketlib"]);
  const byDescription = selectModules(catalog, {query: "automation tables"});
  assert.deepEqual([...byDescription.matchedIds], ["combat-helper"]);
  assert.equal(matchesQuery(catalog.entries.get("combat-helper"), queryTokens("tester")), true);
});

test("filters use the current draft, not only saved configuration", () => {
  const catalog = catalogOf([
    mod("a", {active: true}),
    mod("b", {active: false})
  ], {configured: {a: true, b: false}});
  const draft = createDraft(catalog);
  const report = evaluateDraft(catalog, draft);

  draft.set("a", false);
  draft.set("b", true);
  const nextReport = evaluateDraft(catalog, draft);
  assert.deepEqual([...selectModules(catalog, {filter: "active", draft, report: nextReport}).matchedIds], ["b"]);
  assert.deepEqual([...selectModules(catalog, {filter: "inactive", draft, report: nextReport}).matchedIds], ["a"]);
  assert.equal(countModules(catalog, draft, new Set(), nextReport).pending, 2);
  assert.deepEqual(diffDraft(catalog, draft).sort(), ["a", "b"]);
});

test("pinned modules sort first and have their own filter", () => {
  const catalog = catalogOf([mod("zeta"), mod("alpha"), mod("middle")]);
  const result = selectModules(catalog, {pins: new Set(["zeta"]), filter: "all"});
  assert.deepEqual(result.matched.map(entry => entry.id), ["zeta", "alpha", "middle"]);
  const pinned = selectModules(catalog, {pins: new Set(["zeta"]), filter: "pinned"});
  assert.deepEqual(pinned.matched.map(entry => entry.id), ["zeta"]);
});

test("enabling a module includes required dependencies and reports conflicts", () => {
  const catalog = catalogOf([
    mod("lib-a"),
    mod("lib-b"),
    mod("conflicting", {active: true}),
    mod("feature", {
      relationships: {
        requires: [relation("lib-a"), relation("lib-b")],
        conflicts: [relation("conflicting")]
      }
    })
  ], {configured: {conflicting: true}});
  const draft = createDraft(catalog);
  const plan = planToggle(catalog, draft, "feature", true);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.changes.map(change => change.id).sort(), ["feature", "lib-a", "lib-b"]);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].id, "conflicting");

  const next = applyPlan(draft, plan);
  assert.equal(next.get("feature"), true);
  assert.equal(next.get("lib-a"), true);
  assert.equal(next.get("lib-b"), true);
});

test("disabling cascades through active dependents only", () => {
  const catalog = catalogOf([
    mod("foundation", {active: true}),
    mod("feature", {active: true, relationships: {requires: [relation("foundation")]}}),
    mod("grandchild", {active: true, relationships: {requires: [relation("feature")]}}),
    mod("inactive-child", {active: false, relationships: {requires: [relation("foundation")]}})
  ], {configured: {foundation: true, feature: true, grandchild: true}});
  const draft = createDraft(catalog);
  const plan = planToggle(catalog, draft, "foundation", false);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.changes.map(change => change.id).sort(), ["feature", "foundation", "grandchild"]);
  assert.equal(plan.changes.find(change => change.id === "foundation").reason, "root");
  assert.equal(plan.changes.find(change => change.id === "feature").reason, "dependent");
});

test("disabling is refused when a mandatory dependent would break", () => {
  const world = {relationships: {requires: [{id: "important", type: "module"}]}};
  const catalog = catalogOf([
    mod("shared-lib", {active: true}),
    mod("important", {active: true, relationships: {requires: [relation("shared-lib")]}})
  ], {configured: {"shared-lib": true, important: true}, world});
  const plan = planToggle(catalog, createDraft(catalog), "shared-lib", false);
  assert.equal(plan.ok, false);
  assert.equal(catalog.entries.get("shared-lib").mandatory, true);
  assert.ok(plan.errors.some(error => error.code === "mandatoryModule"));
});

test("validateDraft catches missing and inactive requirements", () => {
  const catalog = catalogOf([
    mod("lib"),
    mod("feature", {relationships: {requires: [relation("lib")]}})
  ]);
  const draft = new Map([["lib", true], ["feature", true]]);
  assert.equal(validateDraft(catalog, draft).errors.length, 0);
  draft.set("lib", false);
  const invalid = validateDraft(catalog, draft);
  assert.ok(invalid.errors.some(error => error.code === "inactiveRequirement"));
});

test("graph view includes direct context, hides isolated modules and adds missing nodes", () => {
  const catalog = catalogOf([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [relation("lib"), relation("absent")]}}),
    mod("lonely")
  ], {configured: {lib: true, feature: true}});
  const result = selectModules(catalog, {query: "feature"});
  const graph = buildGraphView(catalog, {
    matchedIds: result.matchedIds,
    query: "feature",
    filter: "all",
    showIsolated: false
  });
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["absent", "feature", "lib"]);
  assert.equal(graph.nodes.find(node => node.id === "absent").missing, true);
  assert.equal(graph.nodes.find(node => node.id === "lib").context, true);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.hiddenIsolated, 0);

  const all = buildGraphView(catalog, {matchedIds: new Set(catalog.entries.keys())});
  assert.deepEqual(all.nodes.map(node => node.id).sort(), ["absent", "feature", "lib"]);
  assert.equal(all.hiddenIsolated, 1);
});

test("focus graph scope keeps the selected module and direct relationships", () => {
  const catalog = catalogOf([
    mod("lib"),
    mod("pin", {relationships: {requires: [relation("lib")]}}),
    mod("dependent", {relationships: {requires: [relation("pin")]}}),
    mod("unrelated")
  ]);
  const graph = buildGraphView(catalog, {
    matchedIds: new Set(catalog.entries.keys()),
    scope: "focus",
    selectedId: "pin",
    showIsolated: false
  });
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["dependent", "lib", "pin"]);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.nodes.find(node => node.id === "lib").context, true);
});

test("focus graph scope keeps a selected missing dependency", () => {
  const catalog = catalogOf([
    mod("feature", {relationships: {requires: [relation("absent")]}})
  ]);
  const graph = buildGraphView(catalog, {
    matchedIds: new Set(["feature"]),
    scope: "focus",
    selectedId: "absent",
    showIsolated: false
  });
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["absent", "feature"]);
  assert.equal(graph.nodes.find(node => node.id === "absent").missing, true);
});

test("pinned graph scope keeps pin neighborhoods", () => {
  const catalog = catalogOf([
    mod("lib"),
    mod("pin", {relationships: {requires: [relation("lib")]}}),
    mod("dependent", {relationships: {requires: [relation("pin")]}}),
    mod("unrelated")
  ]);
  const matchedIds = new Set(catalog.entries.keys());
  const graph = buildGraphView(catalog, {
    matchedIds,
    pins: new Set(["pin"]),
    scope: "pinned",
    showIsolated: false
  });
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["dependent", "lib", "pin"]);
});

test("cycles are flagged but do not prevent catalog construction", () => {
  const catalog = catalogOf([
    mod("a", {relationships: {requires: [relation("b")]}}),
    mod("b", {relationships: {requires: [relation("a")]}})
  ]);
  assert.equal(catalog.entries.get("a").cycle, true);
  assert.equal(catalog.entries.get("b").cycle, true);
  assert.ok(catalog.entries.get("a").baseIssues.some(issue => issue.code === "dependencyCycle"));
});

test("pending reload and configuration preservation", () => {
  const catalog = catalogOf([
    mod("loaded-on", {active: true}),
    mod("loaded-off", {active: false})
  ], {configured: {"loaded-on": true, "loaded-off": true, "uninstalled": true}});
  assert.deepEqual(pendingReloadIds(catalog), ["loaded-off"]);
  const config = toConfiguration(catalog, createDraft(catalog), {uninstalled: true, extra: false});
  assert.deepEqual(config, {"loaded-on": true, "loaded-off": true, "uninstalled": true, extra: false});
});

test("conflict issues appear only while both modules are enabled in the draft", () => {
  const catalog = catalogOf([
    mod("a", {relationships: {conflicts: [relation("b")]}}),
    mod("b")
  ]);
  const draft = new Map([["a", true], ["b", false]]);
  assert.equal(evaluateDraft(catalog, draft).get("a").hasIssues, false);
  draft.set("b", true);
  const report = evaluateDraft(catalog, draft);
  assert.ok(report.get("a").issues.some(issue => issue.code === "conflictActive"));
  assert.ok(report.get("b").issues.some(issue => issue.code === "conflictActive"));
});

test("upstream closure is transitive and cycle-safe", () => {
  const catalog = catalogOf([
    mod("a", {relationships: {requires: [relation("b")]}}),
    mod("b", {relationships: {requires: [relation("c")]}}),
    mod("c")
  ]);
  assert.deepEqual([...upstreamClosure(catalog, "a")].sort(), ["b", "c"]);
});

test("inactive required dependency is reported for active modules", () => {
  const catalog = catalogOf([
    mod("lib"),
    mod("feature", {active: true, relationships: {requires: [relation("lib")]}})
  ], {configured: {feature: true, lib: false}});
  const report = evaluateDraft(catalog, createDraft(catalog));
  assert.ok(report.get("feature").issues.some(issue => issue.code === "inactiveRequirement"));
});

test("validateChanges ignores pre-existing errors in unrelated modules", () => {
  const catalog = catalogOf([
    mod("broken", {relationships: {requires: [relation("absent")]}}),
    mod("lib"),
    mod("feature")
  ], {configured: {broken: false, lib: false, feature: false}});
  const draft = createDraft(catalog);
  draft.set("feature", true);
  const validation = validateChanges(catalog, draft);
  assert.equal(validation.errors.length, 0);

  // Enabling the broken module is a new error and is still blocked.
  draft.set("broken", true);
  const changedBroken = validateChanges(catalog, draft);
  assert.ok(changedBroken.errors.some(error => error.module?.id === "broken" && error.code === "missingRequirement"));
});

test("validateChanges catches a newly broken unchanged dependent", () => {
  const catalog = catalogOf([
    mod("lib", {active: true}),
    mod("feature", {active: true, relationships: {requires: [relation("lib")]}})
  ], {configured: {lib: true, feature: true}});
  const draft = createDraft(catalog);
  draft.set("lib", false);
  const validation = validateChanges(catalog, draft);
  assert.ok(validation.errors.some(error => error.module?.id === "feature" && error.code === "inactiveRequirement"));
});

test("mandatoryDisabled issue appears when a saved configuration violates the world", () => {
  const world = {relationships: {requires: [{id: "required", type: "module"}]}};
  const catalog = catalogOf([mod("required")], {configured: {required: false}, world});
  const report = evaluateDraft(catalog, createDraft(catalog));
  assert.ok(report.get("required").issues.some(issue => issue.code === "mandatoryDisabled"));
});

test("dependency grouping isolates shared foundation libraries while keeping ecosystems intact", () => {
  const catalog = catalogOf([
    mod("lib-wrapper", {title: "libWrapper"}),
    mod("babele", {title: "Babele", relationships: {requires: [relation("lib-wrapper")]}}),
    mod("babele-patch", {title: "Babele Patch", relationships: {requires: [relation("babele")]}}),
    mod("item-piles", {title: "Item Piles", relationships: {requires: [relation("lib-wrapper")]}}),
    mod("item-piles-5e", {title: "Item Piles 5e", relationships: {requires: [relation("item-piles")]}}),
    mod("solo-lib-user", {title: "Solo Lib User", relationships: {requires: [relation("lib-wrapper")]}}),
    mod("aeris-core", {title: "Aeris Core"}),
    mod("aeris-a", {title: "Aeris A", relationships: {requires: [relation("aeris-core")]}}),
    mod("aeris-b", {title: "Aeris B", relationships: {requires: [relation("aeris-core")]}}),
    mod("aeris-c", {title: "Aeris C", relationships: {requires: [relation("aeris-core")]}}),
    mod("aeris-d", {title: "Aeris D", relationships: {requires: [relation("aeris-core")]}}),
    mod("aeris-e", {title: "Aeris E", relationships: {requires: [relation("aeris-core")]}}),
    mod("lonely", {title: "Lonely"})
  ]);

  const byId = new Map(catalog.groups.map(group => [group.id, group]));
  assert.ok(byId.has("eco:aeris-core"));
  assert.equal(byId.get("eco:aeris-core").items.length, 6);
  assert.ok(byId.has("eco:babele"));
  assert.deepEqual(byId.get("eco:babele").items.map(item => item.id), ["babele", "babele-patch"]);
  assert.deepEqual(byId.get("eco:babele").externalDeps, ["lib-wrapper"]);
  assert.ok(byId.has("eco:item-piles"));
  assert.deepEqual(byId.get("eco:item-piles").items.map(item => item.id), ["item-piles", "item-piles-5e"]);

  assert.ok(byId.has("lib:lib-wrapper"));
  assert.equal(byId.get("lib:lib-wrapper").kind, "library");
  assert.deepEqual(byId.get("lib:lib-wrapper").items.map(item => item.id), ["lib-wrapper", "solo-lib-user"]);
  assert.equal(byId.get("lib:lib-wrapper").externalDependentCount, 2);

  assert.ok(byId.has("sys:standalone"));
  assert.deepEqual(byId.get("sys:standalone").items.map(item => item.id), ["lonely"]);
});

test("unmatched shared libraries collect into sys:libraries and transitive reduction preserves chains", () => {
  const catalog = catalogOf([
    mod("socketlib", {title: "SocketLib"}),
    mod("hub-1", {title: "Hub 1", relationships: {requires: [relation("socketlib")]}}),
    mod("leaf-1", {title: "Leaf 1", relationships: {requires: [relation("hub-1"), relation("socketlib")]}}),
    mod("hub-2", {title: "Hub 2", relationships: {requires: [relation("socketlib")]}}),
    mod("leaf-2", {title: "Leaf 2", relationships: {requires: [relation("hub-2")]}}),
    mod("foundation", {title: "Foundation"}),
    mod("feature", {title: "Feature", relationships: {requires: [relation("foundation")]}}),
    mod("grandchild", {title: "Grandchild", relationships: {requires: [relation("feature"), relation("foundation")]}})
  ]);

  const libraries = catalog.groups.find(group => group.id === "sys:libraries");
  assert.ok(libraries);
  assert.deepEqual(libraries.items.map(item => item.id), ["socketlib"]);
  assert.equal(libraries.items[0].externalDepCount, 3);

  const chainGroup = catalog.groups.find(group => group.id === "eco:foundation");
  assert.ok(chainGroup);
  assert.deepEqual(chainGroup.items.map(item => [item.id, item.depth, item.parentId]), [
    ["foundation", 0, null],
    ["feature", 1, "foundation"],
    ["grandchild", 2, "feature"]
  ]);
  assert.deepEqual(chainGroup.items[2].extraInGroupReqs, ["foundation"]);
});

test("dependency cycles inside an ecosystem produce deterministic cycle-free order", () => {
  const catalog = catalogOf([
    mod("a", {relationships: {requires: [relation("b")]}}),
    mod("b", {relationships: {requires: [relation("a")]}}),
    mod("c", {relationships: {requires: [relation("a")]}})
  ]);
  const group = catalog.groups.find(item => item.kind === "ecosystem");
  assert.ok(group);
  assert.equal(group.items.length, 3);
  assert.equal(group.items[0].depth, 0);
});

test("buildTreeGuides draws ancestor pipes only while a displayed sibling remains", () => {
  const branches = [
    ["root", null, false, true, []],
    ["a", "root", false, true, ["tee"]],
    ["a1", "a", false, true, ["pipe", "tee"]],
    ["deep", "a1", true, false, ["pipe", "pipe", "elbow"]],
    ["a2", "a", true, false, ["pipe", "elbow"]],
    ["b", "root", true, true, ["elbow"]],
    ["b1", "b", true, false, ["blank", "elbow"]],
    ["other-root", null, true, true, []],
    ["other-leaf", "other-root", true, false, ["elbow"]]
  ];
  const items = Object.freeze(branches.map(([id, parentId]) => Object.freeze({id, parentId})));
  assert.deepEqual(buildTreeGuides(items), branches.map(([id, parentId, isLastSibling, hasDisplayedChildren, treeGuides]) => ({
    id, parentId, displayParentId: parentId, isLastSibling, hasDisplayedChildren, treeGuides,
    effectiveDepth: treeGuides.length
  })));
  assert.deepEqual(buildTreeGuides([]), []);
});

test("selectGroupedModules keeps deep and multi-root groups contiguous when filtering cuts a branch", () => {
  const catalog = catalogOf([
    mod("root-a"),
    mod("branch", {relationships: {requires: [relation("root-a")]}}),
    mod("bridge", {relationships: {requires: [relation("branch"), relation("root-b")]}}),
    mod("tip", {relationships: {requires: [relation("bridge")]}}),
    mod("side", {relationships: {requires: [relation("root-a")]}}),
    mod("root-b"),
    mod("other", {relationships: {requires: [relation("root-b")]}})
  ]);
  const [full] = selectGroupedModules(catalog);
  assert.deepEqual(full.items.map(({id, effectiveDepth, treeGuides}) => [id, effectiveDepth, treeGuides]), [
    ["root-a", 0, []],
    ["branch", 1, ["tee"]],
    ["bridge", 2, ["pipe", "elbow"]],
    ["tip", 3, ["pipe", "blank", "elbow"]],
    ["side", 1, ["elbow"]],
    ["root-b", 0, []],
    ["other", 1, ["elbow"]]
  ]);

  const matchedIds = new Set(full.items.map(item => item.id).filter(id => id !== "branch"));
  const [filtered] = selectGroupedModules(catalog, {matchedIds});
  assert.deepEqual(filtered.items.map(({id, displayParentId, parentHidden, isLastSibling, treeGuides}) =>
    [id, displayParentId, parentHidden, isLastSibling, treeGuides]
  ), [
    ["root-a", null, false, false, []],
    ["side", "root-a", false, true, ["elbow"]],
    ["bridge", null, true, false, []],
    ["tip", "bridge", false, true, ["elbow"]],
    ["root-b", null, false, true, []],
    ["other", "root-b", false, true, ["elbow"]]
  ]);
});

test("selectGroupedModules filters groups and adjusts depth when parent is hidden", () => {
  const catalog = catalogOf([
    mod("foundation", {active: true}),
    mod("feature", {active: false, relationships: {requires: [relation("foundation")]}}),
    mod("grandchild", {active: false, relationships: {requires: [relation("feature")]}}),
    mod("lonely", {active: true})
  ], {configured: {foundation: true, feature: false, grandchild: false, lonely: true}});

  const draft = createDraft(catalog);
  const report = evaluateDraft(catalog, draft);
  const inactive = selectModules(catalog, {filter: "inactive", draft, report});
  const grouped = selectGroupedModules(catalog, {
    matchedIds: inactive.matchedIds,
    draft,
    report,
    pins: new Set(["feature"])
  });

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].id, "eco:foundation");
  assert.equal(grouped[0].stats.matchedCount, 2);
  assert.equal(grouped[0].stats.totalCount, 3);
  assert.equal(grouped[0].stats.activeCount, 1);
  assert.equal(grouped[0].stats.pinnedCount, 1);
  assert.deepEqual(grouped[0].items.map(item => [item.id, item.effectiveDepth, item.parentHidden]), [
    ["feature", 0, true],
    ["grandchild", 1, false]
  ]);
  assert.deepEqual(grouped[0].items.map(item => item.treeGuides), [[], ["elbow"]]);
});

test("group graph scope includes group members as matched and cross-group neighbors as context", () => {
  const catalog = catalogOf([
    mod("lib-wrapper", {title: "libWrapper"}),
    mod("babele", {title: "Babele", relationships: {requires: [relation("lib-wrapper")]}}),
    mod("babele-cn", {title: "Babele CN", relationships: {requires: [relation("babele"), relation("absent")]}}),
    mod("item-piles", {title: "Item Piles", relationships: {requires: [relation("lib-wrapper")]}}),
    mod("item-piles-5e", {title: "Item Piles 5e", relationships: {requires: [relation("item-piles")]}}),
    mod("unrelated", {title: "Unrelated"})
  ]);
  const group = catalog.groups.find(item => item.id === "eco:babele");
  const graph = buildGraphView(catalog, {
    scope: "group",
    groupIds: group.memberIds,
    matchedIds: new Set(["unrelated"])
  });
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["absent", "babele", "babele-cn", "lib-wrapper"]);
  assert.equal(graph.nodes.find(node => node.id === "babele").matched, true);
  assert.equal(graph.nodes.find(node => node.id === "babele").context, false);
  assert.equal(graph.nodes.find(node => node.id === "lib-wrapper").context, true);
  assert.equal(graph.nodes.find(node => node.id === "absent").missing, true);
});

test("cold vault sealed metadata warns only when active alongside Cold Fish and plans enable prompt", () => {
  const catalog = catalogOf([
    mod("cold-fish", {active: true}),
    mod("sealed-lib", {title: "Sealed Lib", active: false}),
    mod("sealed-addon", {title: "Sealed Addon", active: false, relationships: {requires: [relation("sealed-lib")]}})
  ], {configured: {"cold-fish": true}});

  const coldVault = {
    active: true,
    snapshotId: "snap-1",
    modules: [
      {moduleId: "sealed-lib", title: "Sealed Lib", packCount: 2, entryCount: 40, collections: ["sealed-lib.a", "sealed-lib.b"]},
      {moduleId: "sealed-addon", title: "Sealed Addon", packCount: 1, entryCount: 12, collections: ["sealed-addon.c"]}
    ]
  };
  assert.equal(normalizeColdVault(coldVault).get("sealed-lib").entryCount, 40);

  const inactiveDraft = createDraft(catalog);
  const inactiveReport = evaluateDraft(catalog, inactiveDraft, {coldVault});
  assert.equal(inactiveReport.get("sealed-lib").hasIssues, false);
  assert.equal(inactiveReport.get("sealed-addon").hasIssues, false);

  const enablePlan = planToggle(catalog, inactiveDraft, "sealed-addon", true, {coldVault});
  assert.equal(enablePlan.ok, true);
  assert.deepEqual(enablePlan.sealed.map(item => item.id), ["sealed-addon", "sealed-lib"]);

  const activeDraft = applyPlan(inactiveDraft, enablePlan);
  const activeReport = evaluateDraft(catalog, activeDraft, {coldVault});
  assert.equal(activeReport.get("sealed-addon").hasIssues, true);
  assert.equal(activeReport.get("sealed-addon").warningCount, 1);
  assert.equal(activeReport.get("sealed-addon").issues.some(issue => issue.code === "coldVaultActive"), true);

  // Disabling Cold Fish in the draft clears both the duplicate warning and enable confirmation.
  const withoutColdFish = new Map(activeDraft);
  withoutColdFish.set("cold-fish", false);
  const cleanReport = evaluateDraft(catalog, withoutColdFish, {coldVault});
  assert.equal(cleanReport.get("sealed-addon").hasIssues, false);

  const switchOverDraft = new Map(inactiveDraft);
  switchOverDraft.set("cold-fish", false);
  const switchOverPlan = planToggle(catalog, switchOverDraft, "sealed-addon", true, {coldVault});
  assert.deepEqual(switchOverPlan.sealed, []);
});

test("planDisableColdVault batches safe sealed modules and protects mandatory or active external dependents", () => {
  const catalog = catalogOf([
    mod("cold-fish", {active: true}),
    mod("sealed-solo", {title: "Sealed Solo", active: true}),
    mod("sealed-base", {title: "Sealed Base", active: true}),
    mod("sealed-addon", {title: "Sealed Addon", active: true, relationships: {requires: [relation("sealed-base")]}}),
    mod("sealed-mand", {title: "Sealed Mandatory", active: true}),
    mod("sealed-mid", {title: "Sealed Mid", active: true}),
    mod("sealed-leaf-hot", {title: "Sealed Leaf Hot", active: true, relationships: {requires: [relation("sealed-mid")]}}),
    mod("hot-consumer", {title: "Hot Consumer", active: true, relationships: {requires: [relation("sealed-leaf-hot")]}}),
    mod("sealed-off", {title: "Sealed Off", active: false})
  ], {
    configured: {
      "cold-fish": true,
      "sealed-solo": true,
      "sealed-base": true,
      "sealed-addon": true,
      "sealed-mand": true,
      "sealed-mid": true,
      "sealed-leaf-hot": true,
      "hot-consumer": true,
      "sealed-off": false
    },
    world: {relationships: {requires: [{id: "sealed-mand", type: "module"}]}}
  });

  const coldVault = {
    active: true,
    snapshotId: "snap-batch",
    modules: [
      {moduleId: "sealed-solo", title: "Sealed Solo", packCount: 2, entryCount: 30, collections: []},
      {moduleId: "sealed-base", title: "Sealed Base", packCount: 1, entryCount: 10, collections: []},
      {moduleId: "sealed-addon", title: "Sealed Addon", packCount: 3, entryCount: 40, collections: []},
      {moduleId: "sealed-mand", title: "Sealed Mandatory", packCount: 1, entryCount: 5, collections: []},
      {moduleId: "sealed-mid", title: "Sealed Mid", packCount: 1, entryCount: 8, collections: []},
      {moduleId: "sealed-leaf-hot", title: "Sealed Leaf Hot", packCount: 1, entryCount: 9, collections: []},
      {moduleId: "sealed-off", title: "Sealed Off", packCount: 4, entryCount: 80, collections: []}
    ]
  };

  const draft = createDraft(catalog);
  const plan = planDisableColdVault(catalog, draft, {coldVault});
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.targets.map(item => item.id), ["sealed-addon", "sealed-base", "sealed-solo"]);
  assert.equal(plan.totalPacks, 6);
  assert.equal(plan.totalEntries, 80);
  assert.deepEqual(
    plan.skipped.map(item => ({id: item.id, reason: item.reason, blockers: item.blockers.map(b => b.id)})),
    [
      {id: "sealed-leaf-hot", reason: "activeDependent", blockers: ["hot-consumer"]},
      {id: "sealed-mand", reason: "mandatory", blockers: []},
      {id: "sealed-mid", reason: "activeDependent", blockers: ["hot-consumer"]}
    ]
  );

  // Applying the plan produces a valid draft with zero new validation errors.
  const nextDraft = applyPlan(draft, plan);
  assert.equal(validateChanges(catalog, nextDraft).errors.length, 0);

  // Once applied, zero disableable targets remain (only skipped items).
  const followUp = planDisableColdVault(catalog, nextDraft, {coldVault});
  assert.equal(followUp.ok, false);
  assert.equal(followUp.targets.length, 0);
  assert.equal(followUp.skipped.length, 3);

  // Inactive Cold Fish disables the planner cleanly.
  const withoutColdFish = new Map(draft);
  withoutColdFish.set("cold-fish", false);
  const disabledPlan = planDisableColdVault(catalog, withoutColdFish, {coldVault});
  assert.equal(disabledPlan.ok, true);
  assert.deepEqual(disabledPlan.targets, []);
  assert.deepEqual(disabledPlan.skipped, []);
});

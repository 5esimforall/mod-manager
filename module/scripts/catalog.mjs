/**
 * Pure domain logic for Mod Manager.
 *
 * The catalog normalizes Foundry package data into explicit entries, edges and
 * issues. Nothing in this module touches the DOM or the Foundry application
 * lifecycle, which keeps dependency and planning rules directly testable.
 */

export const MODULE_FILTERS = Object.freeze(["all", "active", "inactive", "pinned", "issues", "pending"]);
export const GRAPH_SCOPES = Object.freeze(["all", "focus", "group", "pinned"]);

const AVAILABILITY = Object.freeze({
  UNKNOWN: 0,
  VERIFIED: 1,
  UNVERIFIED_BUILD: 2,
  UNVERIFIED_SYSTEM: 3,
  UNVERIFIED_GENERATION: 4,
  MISSING_SYSTEM: 5,
  MISSING_DEPENDENCY: 6,
  REQUIRES_CORE_DOWNGRADE: 7,
  REQUIRES_CORE_UPGRADE_STABLE: 8,
  REQUIRES_CORE_UPGRADE_UNSTABLE: 9
});

/** Return an iterable value as an array without copying plain arrays twice. */
export function toArray(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.values === "function") return Array.from(value.values());
  if (typeof value[Symbol.iterator] === "function") return Array.from(value);
  return [];
}

/** Normalize user-facing text for search. */
export function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip HTML to readable text without requiring a DOM. */
export function htmlToText(value) {
  return String(value ?? "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Return a locale usable by Intl, falling back to English for module-scoped keys. */
export function safeLocale(locale) {
  try {
    Intl.getCanonicalLocales(String(locale || "en"));
    return String(locale || "en");
  } catch {
    return "en";
  }
}

/** Compare dotted package versions, treating a trailing numeric part as newest. */
export function compareVersions(left, right) {
  // Match Foundry's isNewerVersion semantics so wildcard ranges such as
  // "5.2.x" and numeric version segments behave exactly like core.
  const a = String(left ?? "0").split(".");
  const b = String(right ?? "0").split(".");
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (y === undefined) return 1;
    const xNumeric = x !== "" && !Number.isNaN(Number(x));
    const yNumeric = y !== "" && !Number.isNaN(Number(y));
    if (xNumeric && yNumeric) {
      if (Number(x) !== Number(y)) return Number(x) > Number(y) ? 1 : -1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  if (b.length > a.length) return -1;
  return 0;
}

/** True when the first version is newer than the second. */
export function isNewerVersion(left, right) {
  return compareVersions(left, right) > 0;
}

/** Describe a dependency compatibility range in a UI-friendly shape. */
export function compatibilityRange(compatibility) {
  const minimum = compatibility?.minimum ?? null;
  const maximum = compatibility?.maximum ?? null;
  const verified = compatibility?.verified ?? null;
  if (!minimum && !maximum && !verified) return null;
  return {minimum, maximum, verified};
}

/** Return a version problem for a declared compatibility range, if any. */
export function compatibilityProblem(compatibility, actualVersion) {
  if (!compatibility) return null;
  const {minimum, maximum} = compatibility;
  if (minimum && isNewerVersion(minimum, actualVersion)) return {kind: "minimum", expected: minimum, actual: actualVersion};
  if (maximum && isNewerVersion(actualVersion, maximum)) return {kind: "maximum", expected: maximum, actual: actualVersion};
  return null;
}

/** Read a state value from a Map or plain object draft. */
export function getState(state, id) {
  if (state instanceof Map) return state.get(id) === true;
  return Boolean(state?.[id]);
}

/** Create a mutable draft copied from the saved module configuration. */
export function createDraft(catalog) {
  return new Map(catalog.entries.keys().map(id => [id, catalog.entries.get(id).configured]));
}

/** Return the configured state as a plain object, preserving unknown installed entries. */
export function toConfiguration(catalog, draft, original = {}) {
  const configuration = {...original};
  for (const [id] of catalog.entries) configuration[id] = getState(draft, id);
  return configuration;
}

/** Return ids whose draft state differs from the saved configuration. */
export function diffDraft(catalog, draft) {
  return [...catalog.entries.keys()].filter(id => getState(draft, id) !== catalog.entries.get(id).configured);
}

function relationshipType(relation) {
  return relation?.type ?? "module";
}

function readRelation(relation, defaultType = "module") {
  if (relation == null) return null;
  if (typeof relation === "string") return {id: relation, type: defaultType, compatibility: null};
  const id = relation.id;
  if (!id) return null;
  return {
    id: String(id),
    type: relation.type ?? defaultType,
    compatibility: relation.compatibility ?? null,
    manifest: relation.manifest ?? null,
    reason: relation.reason ?? null
  };
}

function readRelations(value, {systemsOnly = false} = {}) {
  return toArray(value)
    .map(relation => readRelation(relation, systemsOnly ? "system" : "module"))
    .filter(Boolean)
    .filter(relation => systemsOnly ? relation.type === "system" : relation.type === "module");
}

function readAuthors(value) {
  return toArray(value)
    .map(author => typeof author === "string" ? author : author?.name)
    .filter(Boolean)
    .map(String);
}

function readTags(value) {
  return toArray(value).filter(tag => typeof tag === "string");
}

/**
 * Build the immutable catalog used by the UI.
 *
 * @param {object} input
 * @param {Iterable<object>} input.modules Installed Foundry modules.
 * @param {object|null} input.system Current game system.
 * @param {object|null} input.world Current world.
 * @param {object|Map} input.configured Saved core.moduleConfiguration setting.
 * @param {string} [input.locale] Locale used for alphabetical sorting.
 */
export function buildCatalog({modules = [], system = null, world = null, configured = {}, locale = "en"} = {}) {
  locale = safeLocale(locale);
  const configuredObject = configured instanceof Map ? Object.fromEntries(configured) : (configured ?? {});
  const entries = new Map();
  const missingRequirements = new Map();

  for (const module of toArray(modules)) {
    if (!module?.id) continue;
    const id = String(module.id);
    const active = module.active === true;
    const configuredState = Object.hasOwn(configuredObject, id) ? configuredObject[id] === true : active;
    const relationships = module.relationships ?? {};
    const rawRequires = readRelations(relationships.requires);
    const requires = rawRequires.map(relation => ({...relation, installed: false, compatibilityProblem: null}));
    const recommends = readRelations(relationships.recommends);
    const conflicts = readRelations(relationships.conflicts);
    const systems = readRelations(relationships.systems, {systemsOnly: true});
    const authors = readAuthors(module.authors);
    const tags = readTags(module.tags);
    const description = htmlToText(module.description);
    const availability = Number.isFinite(module.availability) ? module.availability : AVAILABILITY.UNKNOWN;
    const coreIncompatible = module.incompatibleWithCoreVersion === true
      || availability === AVAILABILITY.REQUIRES_CORE_DOWNGRADE
      || availability === AVAILABILITY.REQUIRES_CORE_UPGRADE_STABLE
      || availability === AVAILABILITY.REQUIRES_CORE_UPGRADE_UNSTABLE;
    const systemRelation = systems.find(relation => relation.id === system?.id);
    const supportedSystems = systems.map(relation => relation.id);
    const systemUnsupported = Boolean(systems.length && !systemRelation);
    const systemProblem = systemRelation ? compatibilityProblem(systemRelation.compatibility, system?.version) : null;
    const systemSupported = !systemUnsupported && !systemProblem;

    entries.set(id, {
      id,
      title: String(module.title ?? id),
      version: String(module.version ?? ""),
      active,
      configured: configuredState,
      description,
      authors,
      tags,
      requires,
      recommends,
      conflicts,
      systems,
      supportedSystems,
      systemSupported,
      systemProblem,
      coreIncompatible,
      availability,
      packCount: toArray(module.packs).length,
      scriptCount: toArray(module.scripts).length + toArray(module.esmodules).length,
      mandatory: false,
      mandatoryReason: null,
      baseIssues: [],
      issues: [],
      hasIssues: false,
      errorCount: 0,
      warningCount: 0,
      cycle: false,
      degree: 0,
      searchText: ""
    });

    for (const relation of requires) {
      if (!entries.has(relation.id)) {
        const list = missingRequirements.get(id) ?? [];
        list.push(relation.id);
        missingRequirements.set(id, list);
      }
    }
  }

  // Resolve dependency installation and version state now that all entries exist.
  for (const entry of entries.values()) {
    for (const relation of entry.requires) {
      const dependency = entries.get(relation.id);
      relation.installed = Boolean(dependency);
      relation.title = dependency?.title ?? relation.id;
      relation.version = dependency?.version ?? null;
      relation.compatibilityProblem = dependency
        ? compatibilityProblem(relation.compatibility, dependency.version)
        : null;
    }
    for (const relation of entry.recommends) {
      const dependency = entries.get(relation.id);
      relation.installed = Boolean(dependency);
      relation.title = dependency?.title ?? relation.id;
      relation.version = dependency?.version ?? null;
    }
    for (const relation of entry.conflicts) {
      const target = entries.get(relation.id);
      relation.title = target?.title ?? relation.id;
      relation.installed = Boolean(target);
    }
  }

  // Mandatory modules are required by the world or system. Their dependency
  // closure is equally protected, because disabling it would break the world.
  const mandatory = new Map();
  const addMandatory = (id, reason) => {
    if (!entries.has(id) || mandatory.has(id)) return;
    mandatory.set(id, reason);
  };
  for (const relation of readRelations(world?.relationships?.requires)) addMandatory(relation.id, {code: "world"});
  for (const relation of readRelations(system?.relationships?.requires)) addMandatory(relation.id, {code: "system"});
  const mandatoryQueue = [...mandatory.keys()];
  while (mandatoryQueue.length) {
    const id = mandatoryQueue.shift();
    const entry = entries.get(id);
    if (!entry) continue;
    for (const relation of entry.requires) {
      if (!entries.has(relation.id) || mandatory.has(relation.id)) continue;
      mandatory.set(relation.id, {code: "requiredBy", id});
      mandatoryQueue.push(relation.id);
    }
  }
  for (const [id, reason] of mandatory) {
    const entry = entries.get(id);
    entry.mandatory = true;
    entry.mandatoryReason = reason;
  }

  // Dependency edges and reverse index.
  const edges = [];
  const edgeKeys = new Set();
  const dependents = new Map([...entries.keys()].map(id => [id, new Set()]));
  const neighbors = new Map([...entries.keys()].map(id => [id, new Set()]));
  const pushEdge = (edge, key = `${edge.kind}:${edge.from}:${edge.to}`) => {
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
    if (entries.has(edge.from)) neighbors.get(edge.from).add(edge.to);
    if (entries.has(edge.to)) neighbors.get(edge.to).add(edge.from);
  };

  for (const entry of entries.values()) {
    for (const relation of entry.requires) {
      pushEdge({from: entry.id, to: relation.id, kind: "requires", missing: !relation.installed});
      if (relation.installed) dependents.get(relation.id).add(entry.id);
    }
    for (const relation of entry.recommends) {
      pushEdge({from: entry.id, to: relation.id, kind: "recommends", missing: !relation.installed});
    }
  }

  // Conflicts are undirected and deduplicated across declarations.
  const conflictNeighbors = new Map([...entries.keys()].map(id => [id, new Set()]));
  for (const entry of entries.values()) {
    for (const relation of entry.conflicts) {
      if (!entries.has(relation.id) || relation.id === entry.id) continue;
      conflictNeighbors.get(entry.id).add(relation.id);
      conflictNeighbors.get(relation.id).add(entry.id);
      const [from, to] = [entry.id, relation.id].sort();
      pushEdge({from, to, kind: "conflicts", missing: false}, `conflicts:${from}:${to}`);
    }
  }

  // Cycle detection over required dependency edges.
  const cycleNodes = new Set();
  const colors = new Map();
  const stack = [];
  const visit = id => {
    const color = colors.get(id) ?? 0;
    if (color === 2) return;
    if (color === 1) {
      const start = stack.indexOf(id);
      if (start >= 0) for (const member of stack.slice(start)) cycleNodes.add(member);
      return;
    }
    colors.set(id, 1);
    stack.push(id);
    for (const relation of entries.get(id)?.requires ?? []) {
      if (entries.has(relation.id)) visit(relation.id);
    }
    stack.pop();
    colors.set(id, 2);
  };
  for (const id of entries.keys()) if (!colors.has(id)) visit(id);
  for (const id of cycleNodes) entries.get(id).cycle = true;

  // Degree is used for layout and for hiding relation-less modules.
  for (const edge of edges) {
    if (entries.has(edge.from)) entries.get(edge.from).degree++;
    if (entries.has(edge.to)) entries.get(edge.to).degree++;
  }

  // Static issues do not depend on the draft. Conflict and inactive-dependency
  // issues are evaluated against the current draft in evaluateDraft().
  for (const entry of entries.values()) {
    const issues = [];
    if (!entry.systemSupported) {
      issues.push({
        code: entry.systemProblem ? "systemVersion" : "systemUnsupported",
        severity: "error",
        params: {
          system: system?.id ?? "",
          systems: entry.supportedSystems,
          version: system?.version ?? "",
          kind: entry.systemProblem?.kind ?? null,
          expected: entry.systemProblem?.expected ?? null,
          actual: entry.systemProblem?.actual ?? null
        }
      });
    }
    if (entry.coreIncompatible) {
      issues.push({code: "coreIncompatible", severity: "error", params: {version: entry.version}});
    }
    if (entry.cycle) {
      issues.push({code: "dependencyCycle", severity: "warning", params: {}});
    }
    if (entry.availability === AVAILABILITY.UNVERIFIED_BUILD
      || entry.availability === AVAILABILITY.UNVERIFIED_GENERATION) {
      issues.push({code: "coreUnverified", severity: "warning", params: {}});
    }
    if (entry.availability === AVAILABILITY.MISSING_SYSTEM) {
      issues.push({code: "missingSystem", severity: "error", params: {system: system?.id ?? ""}});
    }
    for (const relation of entry.requires) {
      if (!relation.installed) {
        issues.push({
          code: "missingRequirement",
          severity: "error",
          params: {id: relation.id, title: relation.id, manifest: relation.manifest ?? null}
        });
      } else if (relation.compatibilityProblem) {
        issues.push({
          code: "incompatibleRequirement",
          severity: "error",
          params: {
            title: relation.title,
            id: relation.id,
            version: relation.version,
            minimum: relation.compatibility?.minimum ?? null,
            maximum: relation.compatibility?.maximum ?? null,
            kind: relation.compatibilityProblem.kind,
            expected: relation.compatibilityProblem.expected
          }
        });
      }
    }
    entry.baseIssues = issues;
    entry.issues = issues;
    entry.errorCount = issues.filter(issue => issue.severity === "error").length;
    entry.warningCount = issues.filter(issue => issue.severity === "warning").length;
    entry.hasIssues = issues.length > 0;
  }

  // Search text deliberately includes relationship titles so searching for a
  // library also finds the modules that depend on it.
  for (const entry of entries.values()) {
    const relationText = [
      ...entry.requires.flatMap(relation => [relation.id, relation.title]),
      ...entry.recommends.flatMap(relation => [relation.id, relation.title]),
      ...entry.conflicts.flatMap(relation => [relation.id, relation.title])
    ];
    entry.searchText = normalizeText([
      entry.id,
      entry.title,
      entry.description,
      ...entry.authors,
      ...entry.tags,
      ...entry.supportedSystems,
      ...relationText
    ].join(" "));
  }

  const order = [...entries.values()].sort((a, b) => a.title.localeCompare(b.title, locale));
  const {groups, moduleGroupId} = buildDependencyGroups(entries, dependents, locale);

  return {
    modules: entries,
    entries,
    order,
    edges,
    dependents,
    neighbors,
    conflictNeighbors,
    missingRequirements,
    groups,
    moduleGroupId,
    locale,
    system
  };
}

/**
 * Group installed modules into readable dependency ecosystems, shared
 * foundation libraries, and standalone modules.
 *
 * Broad foundation libraries (for example libWrapper or socketlib) have zero
 * installed requirements of their own and sit underneath multiple independent
 * feature stacks. Separating them out prevents unrelated ecosystems from
 * collapsing into one mega-group while keeping self-contained suites intact.
 */
function buildDependencyGroups(entries, dependents, locale) {
  const compareTitles = (a, b) =>
    entries.get(a).title.localeCompare(entries.get(b).title, locale) || a.localeCompare(b);

  const installedReqs = new Map();
  const directDeps = new Map();
  for (const [id, entry] of entries) {
    const reqSet = new Set();
    for (const relation of entry.requires) {
      if (relation.id !== id && entries.has(relation.id)) reqSet.add(relation.id);
    }
    installedReqs.set(id, [...reqSet]);

    const depSet = new Set();
    for (const depId of dependents.get(id) ?? []) {
      if (depId !== id && entries.has(depId)) depSet.add(depId);
    }
    directDeps.set(id, [...depSet]);
  }

  const sharedLibraryIds = new Set();
  for (const id of entries.keys()) {
    if (installedReqs.get(id).length > 0) continue;
    const deps = directDeps.get(id);
    let subHubCount = 0;
    for (const depId of deps) {
      if (directDeps.get(depId).length > 0) subHubCount++;
    }
    if (subHubCount >= 2 || (subHubCount >= 1 && deps.length >= 5)) {
      sharedLibraryIds.add(id);
    }
  }

  // Weakly connected components over non-shared modules using installed requires edges.
  const nonShared = [...entries.keys()].filter(id => !sharedLibraryIds.has(id)).sort(compareTitles);
  const nonSharedAdj = new Map(nonShared.map(id => [id, new Set()]));
  for (const id of nonShared) {
    for (const reqId of installedReqs.get(id)) {
      if (sharedLibraryIds.has(reqId)) continue;
      nonSharedAdj.get(id).add(reqId);
      nonSharedAdj.get(reqId).add(id);
    }
  }

  const visited = new Set();
  const components = [];
  for (const startId of nonShared) {
    if (visited.has(startId)) continue;
    visited.add(startId);
    const members = [];
    const queue = [startId];
    while (queue.length) {
      const current = queue.shift();
      members.push(current);
      for (const next of nonSharedAdj.get(current) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        queue.push(next);
      }
    }
    components.push(members);
  }

  const ecosystemGroups = [];
  const libraryConsumers = new Map([...sharedLibraryIds].map(id => [id, []]));
  const standaloneIds = [];

  for (const members of components) {
    if (members.length >= 2) {
      ecosystemGroups.push(buildEcosystemGroup(members, entries, installedReqs, directDeps, locale, compareTitles));
      continue;
    }
    const id = members[0];
    const sharedReqs = installedReqs.get(id).filter(reqId => sharedLibraryIds.has(reqId));
    if (sharedReqs.length) {
      sharedReqs.sort((a, b) => directDeps.get(a).length - directDeps.get(b).length || compareTitles(a, b));
      libraryConsumers.get(sharedReqs[0]).push(id);
    } else {
      standaloneIds.push(id);
    }
  }

  const libraryGroups = [];
  const unmatchedSharedLibs = [];
  for (const libId of [...sharedLibraryIds].sort(compareTitles)) {
    const consumers = libraryConsumers.get(libId) ?? [];
    if (!consumers.length) {
      unmatchedSharedLibs.push(libId);
      continue;
    }
    consumers.sort(compareTitles);
    const memberIds = new Set([libId, ...consumers]);
    const externalDependentCount = Math.max(0, directDeps.get(libId).length - consumers.length);
    const items = [
      {
        id: libId,
        depth: 0,
        parentId: null,
        extraInGroupReqs: [],
        externalReqs: [],
        externalDepCount: externalDependentCount
      },
      ...consumers.map(consumerId => ({
        id: consumerId,
        depth: 1,
        parentId: libId,
        extraInGroupReqs: [],
        externalReqs: installedReqs.get(consumerId)
          .filter(reqId => reqId !== libId)
          .sort((a, b) => directDeps.get(b).length - directDeps.get(a).length || compareTitles(a, b)),
        externalDepCount: 0
      }))
    ];
    libraryGroups.push({
      id: `lib:${libId}`,
      kind: "library",
      title: entries.get(libId).title,
      anchorIds: [libId],
      memberIds,
      items,
      externalDeps: [],
      externalDependentCount
    });
  }

  ecosystemGroups.sort((a, b) =>
    b.items.length - a.items.length
    || a.title.localeCompare(b.title, locale)
    || a.id.localeCompare(b.id)
  );
  libraryGroups.sort((a, b) =>
    (b.items.length + b.externalDependentCount) - (a.items.length + a.externalDependentCount)
    || a.title.localeCompare(b.title, locale)
    || a.id.localeCompare(b.id)
  );

  const groups = [...ecosystemGroups, ...libraryGroups];

  if (unmatchedSharedLibs.length) {
    unmatchedSharedLibs.sort((a, b) => directDeps.get(b).length - directDeps.get(a).length || compareTitles(a, b));
    groups.push({
      id: "sys:libraries",
      kind: "libraries",
      title: null,
      anchorIds: [],
      memberIds: new Set(unmatchedSharedLibs),
      items: unmatchedSharedLibs.map(id => ({
        id,
        depth: 0,
        parentId: null,
        extraInGroupReqs: [],
        externalReqs: [],
        externalDepCount: directDeps.get(id).length
      })),
      externalDeps: [],
      externalDependentCount: 0
    });
  }

  if (standaloneIds.length) {
    standaloneIds.sort(compareTitles);
    groups.push({
      id: "sys:standalone",
      kind: "standalone",
      title: null,
      anchorIds: [],
      memberIds: new Set(standaloneIds),
      items: standaloneIds.map(id => ({
        id,
        depth: 0,
        parentId: null,
        extraInGroupReqs: [],
        externalReqs: [],
        externalDepCount: 0
      })),
      externalDeps: [],
      externalDependentCount: 0
    });
  }

  const moduleGroupId = new Map();
  for (const group of groups) {
    for (const item of group.items) moduleGroupId.set(item.id, group.id);
  }
  return {groups, moduleGroupId};
}

function buildEcosystemGroup(members, entries, installedReqs, directDeps, locale, compareTitles) {
  const memberSet = new Set(members);
  const inReqs = new Map();
  const inDirectDeps = new Map();
  for (const id of members) {
    inReqs.set(id, installedReqs.get(id).filter(reqId => memberSet.has(reqId)));
    inDirectDeps.set(id, directDeps.get(id).filter(depId => memberSet.has(depId)));
  }

  const inTransDeps = new Map();
  for (const id of members) {
    const seen = new Set([id]);
    const queue = [...inDirectDeps.get(id)];
    while (queue.length) {
      const depId = queue.shift();
      if (seen.has(depId)) continue;
      seen.add(depId);
      for (const next of inDirectDeps.get(depId) ?? []) queue.push(next);
    }
    inTransDeps.set(id, seen.size - 1);
  }

  const inReqReach = new Map();
  for (const id of members) {
    const seen = new Set();
    const queue = [...inReqs.get(id)];
    while (queue.length) {
      const reqId = queue.shift();
      if (seen.has(reqId)) continue;
      seen.add(reqId);
      for (const next of inReqs.get(reqId) ?? []) queue.push(next);
    }
    inReqReach.set(id, seen);
  }

  const primaryParent = new Map();
  for (const id of members) {
    const reqs = inReqs.get(id);
    if (!reqs.length) {
      primaryParent.set(id, null);
      continue;
    }
    // Transitive reduction: drop r if another req r2 strictly reaches r (so C -> B -> A prefers B).
    const reduced = reqs.filter(r => !reqs.some(r2 => r2 !== r && inReqReach.get(r2).has(r) && !inReqReach.get(r).has(r2)));
    const candidates = reduced.length ? reduced : [...reqs];
    candidates.sort((a, b) =>
      (inReqs.get(b).length > 0 ? 1 : 0) - (inReqs.get(a).length > 0 ? 1 : 0)
      || (inTransDeps.get(b) ?? 0) - (inTransDeps.get(a) ?? 0)
      || compareTitles(a, b)
    );
    primaryParent.set(id, candidates[0]);
  }

  // Break any parent-pointer cycle deterministically so tree traversal terminates.
  const verifiedTree = new Set();
  for (const startId of [...members].sort(compareTitles)) {
    if (verifiedTree.has(startId)) continue;
    const path = [];
    const indexById = new Map();
    let cursor = startId;
    while (cursor && !verifiedTree.has(cursor)) {
      if (indexById.has(cursor)) {
        const cycle = path.slice(indexById.get(cursor));
        cycle.sort((a, b) => (inTransDeps.get(b) ?? 0) - (inTransDeps.get(a) ?? 0) || compareTitles(a, b));
        primaryParent.set(cycle[0], null);
        break;
      }
      indexById.set(cursor, path.length);
      path.push(cursor);
      cursor = primaryParent.get(cursor);
    }
    for (const nodeId of path) verifiedTree.add(nodeId);
  }

  const childrenMap = new Map(members.map(id => [id, []]));
  const roots = [];
  for (const id of members) {
    const parentId = primaryParent.get(id);
    if (parentId && childrenMap.has(parentId)) childrenMap.get(parentId).push(id);
    else roots.push(id);
  }

  roots.sort((a, b) =>
    (inTransDeps.get(b) ?? 0) - (inTransDeps.get(a) ?? 0)
    || directDeps.get(b).length - directDeps.get(a).length
    || compareTitles(a, b)
  );
  for (const list of childrenMap.values()) {
    list.sort((a, b) => (inTransDeps.get(b) ?? 0) - (inTransDeps.get(a) ?? 0) || compareTitles(a, b));
  }

  const externalDepSet = new Set();
  const items = [];
  const visit = (id, depth, parentId) => {
    const extraInGroupReqs = inReqs.get(id).filter(reqId => reqId !== parentId).sort(compareTitles);
    const externalReqs = installedReqs.get(id)
      .filter(reqId => !memberSet.has(reqId))
      .sort((a, b) => directDeps.get(b).length - directDeps.get(a).length || compareTitles(a, b));
    for (const reqId of externalReqs) externalDepSet.add(reqId);
    const externalDepCount = directDeps.get(id).filter(depId => !memberSet.has(depId)).length;
    items.push({id, depth, parentId, extraInGroupReqs, externalReqs, externalDepCount});
    for (const childId of childrenMap.get(id) ?? []) visit(childId, depth + 1, id);
  };
  for (const rootId of roots) visit(rootId, 0, null);

  const majorRoots = roots.filter(id => (inTransDeps.get(id) ?? 0) >= 2);
  const anchorIds = (majorRoots.length ? majorRoots : [roots[0]]).slice(0, 2);
  const title = anchorIds.map(id => entries.get(id).title).join(" · ");
  const externalDeps = [...externalDepSet].sort((a, b) => directDeps.get(b).length - directDeps.get(a).length || compareTitles(a, b));

  return {
    id: `eco:${anchorIds[0]}`,
    kind: "ecosystem",
    title,
    anchorIds,
    memberIds: memberSet,
    items,
    externalDeps,
    externalDependentCount: 0
  };
}

function addIssue(issues, issue) {
  const key = `${issue.code}:${issue.params?.id ?? ""}:${issue.params?.title ?? ""}:`;
  if (!issues.some(existing => `${existing.code}:${existing.params?.id ?? ""}:${existing.params?.title ?? ""}:` === key)) {
    issues.push(issue);
  }
}

/**
 * Evaluate issues that depend on the current draft, and return a per-module
 * report used by counts, filters, list rows, graph nodes and validation.
 */
export function evaluateDraft(catalog, draft) {
  const report = new Map();
  for (const entry of catalog.entries.values()) {
    const issues = [...entry.baseIssues];
    const active = getState(draft, entry.id);
    if (active) {
      for (const relation of entry.requires) {
        if (relation.installed && !getState(draft, relation.id)) {
          addIssue(issues, {
            code: "inactiveRequirement",
            severity: "error",
            params: {id: relation.id, title: relation.title}
          });
        }
      }
      for (const id of catalog.conflictNeighbors.get(entry.id) ?? []) {
        if (!getState(draft, id)) continue;
        const target = catalog.entries.get(id);
        addIssue(issues, {
          code: "conflictActive",
          severity: "warning",
          params: {id, title: target?.title ?? id}
        });
      }
    }
    if (entry.mandatory && !active) {
      addIssue(issues, {
        code: "mandatoryDisabled",
        severity: "error",
        params: {reason: entry.mandatoryReason?.code ?? "world"}
      });
    }
    const errors = issues.filter(issue => issue.severity === "error");
    const warnings = issues.filter(issue => issue.severity === "warning");
    report.set(entry.id, {
      issues,
      hasIssues: issues.length > 0,
      errorCount: errors.length,
      warningCount: warnings.length
    });
  }
  return report;
}

/** Convert a query to normalized search tokens. */
export function queryTokens(query) {
  const normalized = normalizeText(query);
  return normalized ? normalized.split(" ").filter(Boolean) : [];
}

/** True when all search tokens appear in the entry's searchable text. */
export function matchesQuery(entry, tokens) {
  return tokens.every(token => entry.searchText.includes(token));
}

/** True when the entry belongs to the given filter scope. */
export function matchesFilter(entry, filter, pins = new Set(), info = null) {
  const active = info?.active ?? entry.configured;
  switch (filter) {
    case "active": return active;
    case "inactive": return !active;
    case "pinned": return pins.has(entry.id);
    case "issues": return info ? info.hasIssues : entry.hasIssues;
    case "pending": return info ? info.pending : entry.configured !== entry.active;
    case "all":
    default:
      return true;
  }
}

/**
 * Select modules for the list and for graph matching.
 * @returns {{matched: object[], matchedIds: Set<string>}}
 */
export function selectModules(catalog, {query = "", filter = "all", pins = new Set(), draft = null, report = null} = {}) {
  const tokens = queryTokens(query);
  const draftReport = report ?? (draft ? evaluateDraft(catalog, draft) : null);
  const matched = [];
  for (const entry of catalog.entries.values()) {
    if (!matchesQuery(entry, tokens)) continue;
    const state = draft ? getState(draft, entry.id) : entry.configured;
    const effectiveInfo = {
      ...(draftReport?.get(entry.id) ?? {hasIssues: entry.hasIssues}),
      active: state,
      pending: state !== entry.active
    };
    if (!matchesFilter(entry, filter, pins, effectiveInfo)) continue;
    matched.push(entry);
  }
  matched.sort((a, b) => {
    const pinDifference = Number(pins.has(b.id)) - Number(pins.has(a.id));
    if (pinDifference) return pinDifference;
    return a.title.localeCompare(b.title, catalog.locale);
  });
  return {matched, matchedIds: new Set(matched.map(entry => entry.id))};
}

/**
 * Project a DFS-ordered list onto its displayed forest. A missing parent
 * creates a new root; preserve the relative order of roots and siblings, but
 * keep each displayed subtree together even when filtering cuts a branch.
 */
export function buildTreeGuides(items) {
  const ids = new Set(items.map(item => item.id));
  const children = new Map();
  for (const item of items) {
    const parentId = ids.has(item.parentId) ? item.parentId : null;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(item);
  }

  const projected = [];
  const visit = (displayParentId, ancestorGuides) => {
    const siblings = children.get(displayParentId) ?? [];
    for (const [index, item] of siblings.entries()) {
      const isRoot = displayParentId === null;
      const isLastSibling = index === siblings.length - 1;
      const treeGuides = isRoot ? [] : [...ancestorGuides, isLastSibling ? "elbow" : "tee"];
      const hasDisplayedChildren = children.has(item.id);
      projected.push({
        ...item,
        displayParentId,
        isLastSibling,
        hasDisplayedChildren,
        effectiveDepth: treeGuides.length,
        treeGuides
      });
      if (hasDisplayedChildren) {
        visit(item.id, isRoot ? [] : [...ancestorGuides, isLastSibling ? "blank" : "pipe"]);
      }
    }
  };
  visit(null, []);
  return projected;
}

/** Filter and project dependency groups for the main grouped list. */
export function selectGroupedModules(catalog, {
  matchedIds = new Set(catalog.entries.keys()),
  draft = null,
  report = null,
  pins = new Set()
} = {}) {
  const draftReport = report ?? (draft ? evaluateDraft(catalog, draft) : null);
  const grouped = [];

  for (const group of catalog.groups ?? []) {
    const matchedRaw = group.items.filter(item => matchedIds.has(item.id));
    if (!matchedRaw.length) continue;

    let activeCount = 0;
    let pinnedCount = 0;
    let errorCount = 0;
    let modifiedCount = 0;
    let externalReferenceCount = 0;
    const externalDeps = new Set(group.externalDeps);

    for (const item of group.items) {
      const entry = catalog.entries.get(item.id);
      if (!entry) continue;
      const active = draft ? getState(draft, item.id) : entry.configured;
      if (active) activeCount++;
      if (pins.has(item.id)) pinnedCount++;
      if (active !== entry.configured || entry.configured !== entry.active) modifiedCount++;
      errorCount += draftReport?.get(item.id)?.errorCount ?? entry.errorCount;
      externalReferenceCount += item.externalDepCount;
      for (const id of item.externalReqs) externalDeps.add(id);
    }

    const items = buildTreeGuides(matchedRaw).map(item => ({
      ...item,
      entry: catalog.entries.get(item.id),
      parentHidden: item.parentId !== null && item.displayParentId === null
    }));

    grouped.push({
      ...group,
      items,
      externalDeps: [...externalDeps],
      externalReferenceCount,
      stats: {
        matchedCount: items.length,
        totalCount: group.items.length,
        activeCount,
        pinnedCount,
        errorCount,
        modifiedCount
      }
    });
  }

  return grouped;
}

/** Return draft-aware summary counts. */
export function countModules(catalog, draft, pins = new Set(), report = null) {
  const draftReport = report ?? evaluateDraft(catalog, draft);
  const counts = {
    total: catalog.entries.size,
    active: 0,
    inactive: 0,
    pinned: 0,
    issues: 0,
    pending: 0,
    errors: 0
  };
  for (const entry of catalog.entries.values()) {
    const active = getState(draft, entry.id);
    if (active) counts.active++;
    else counts.inactive++;
    if (pins.has(entry.id)) counts.pinned++;
    const info = draftReport.get(entry.id);
    if (info?.hasIssues) counts.issues++;
    if (active !== entry.active) counts.pending++;
    if (info?.errorCount) counts.errors++;
  }
  return counts;
}

/** Return the full upstream dependency closure for an installed module. */
export function upstreamClosure(catalog, id) {
  const result = new Set();
  const queue = [...(catalog.entries.get(id)?.requires ?? [])].map(relation => relation.id);
  while (queue.length) {
    const current = queue.shift();
    if (result.has(current) || !catalog.entries.has(current)) continue;
    result.add(current);
    for (const relation of catalog.entries.get(current).requires) queue.push(relation.id);
  }
  return result;
}

/**
 * Build the graph view. Matched nodes are solid; direct context neighbors are
 * included so a search result never appears detached from what it requires.
 */
export function buildGraphView(catalog, {
  matchedIds = new Set(),
  pins = new Set(),
  scope = "all",
  selectedId = null,
  groupIds = null,
  showIsolated = false,
  includeContext = true,
  query = "",
  filter = "all"
} = {}) {
  const groupSeedIds = scope === "group"
    ? new Set(toArray(groupIds).filter(id => catalog.entries.has(id)))
    : null;
  const matched = groupSeedIds ?? new Set([...matchedIds].filter(id => catalog.entries.has(id)));
  let base = new Set(matched);
  if (scope === "pinned") base = new Set([...base].filter(id => pins.has(id)));

  const visible = new Set(base);
  const context = new Set();

  const addContext = id => {
    if (!catalog.entries.has(id) || visible.has(id)) return;
    visible.add(id);
    context.add(id);
  };

  if (scope === "focus") {
    visible.clear();
    context.clear();
    if (selectedId && catalog.entries.has(selectedId)) {
      visible.add(selectedId);
      const entry = catalog.entries.get(selectedId);
      for (const relation of [...entry.requires, ...entry.recommends, ...entry.conflicts]) {
        if (catalog.entries.has(relation.id)) addContext(relation.id);
      }
      for (const dependent of catalog.dependents.get(selectedId) ?? []) addContext(dependent);
      for (const neighbor of catalog.conflictNeighbors.get(selectedId) ?? []) addContext(neighbor);
    } else if (selectedId) {
      // A missing dependency can be selected from the graph. Keep it and its
      // installed dependents visible so the relation does not disappear.
      visible.add(selectedId);
      for (const edge of catalog.edges) {
        if (edge.kind === "requires" && edge.to === selectedId) addContext(edge.from);
      }
    }
  } else if (scope === "group") {
    visible.clear();
    context.clear();
    for (const id of matched) visible.add(id);
    for (const id of matched) {
      const entry = catalog.entries.get(id);
      for (const relation of [...entry.requires, ...entry.recommends, ...entry.conflicts]) {
        if (catalog.entries.has(relation.id)) addContext(relation.id);
      }
      for (const dependent of catalog.dependents.get(id) ?? []) addContext(dependent);
      for (const neighbor of catalog.conflictNeighbors.get(id) ?? []) addContext(neighbor);
    }
  } else if (scope === "pinned") {
    for (const id of base) {
      for (const dependency of upstreamClosure(catalog, id)) addContext(dependency);
      for (const dependent of catalog.dependents.get(id) ?? []) addContext(dependent);
    }
  } else if (includeContext && (query || filter !== "all")) {
    for (const id of base) {
      for (const neighbor of catalog.neighbors.get(id) ?? []) addContext(neighbor);
    }
  }

  if (selectedId && catalog.entries.has(selectedId)) visible.add(selectedId);

  // Add missing packages referenced by visible installed modules.
  const missing = new Set();
  for (const id of visible) {
    for (const relation of catalog.entries.get(id)?.requires ?? []) {
      if (!relation.installed) missing.add(relation.id);
    }
  }
  for (const id of missing) visible.add(id);

  // Keep only edges with both endpoints present.
  const edges = catalog.edges.filter(edge => visible.has(edge.from) && visible.has(edge.to));
  const degree = new Map([...visible].map(id => [id, 0]));
  for (const edge of edges) {
    if (degree.has(edge.from)) degree.set(edge.from, degree.get(edge.from) + 1);
    if (degree.has(edge.to)) degree.set(edge.to, degree.get(edge.to) + 1);
  }

  let hiddenIsolated = 0;
  if (!showIsolated) {
    const connected = new Set([...visible].filter(id => (degree.get(id) ?? 0) > 0));
    if (connected.size) {
      if (selectedId && visible.has(selectedId) && !connected.has(selectedId)) connected.add(selectedId);
      hiddenIsolated = visible.size - connected.size;
      for (const id of [...visible]) if (!connected.has(id)) visible.delete(id);
    }
  }

  const nodes = [...visible].map(id => {
    const entry = catalog.entries.get(id);
    if (!entry) {
      return {
        id,
        title: id,
        missing: true,
        matched: false,
        context: true,
        degree: degree.get(id) ?? 0,
        requires: [],
        recommends: [],
        conflicts: []
      };
    }
    return {
      ...entry,
      missing: false,
      matched: matched.has(id),
      context: context.has(id),
      degree: degree.get(id) ?? 0
    };
  });

  const visibleEdges = edges.filter(edge => visible.has(edge.from) && visible.has(edge.to));
  return {
    nodes,
    edges: visibleEdges,
    matchedIds: new Set(matched),
    contextIds: context,
    hiddenIsolated,
    stats: {
      nodes: nodes.length,
      edges: visibleEdges.length,
      requires: visibleEdges.filter(edge => edge.kind === "requires").length,
      recommends: visibleEdges.filter(edge => edge.kind === "recommends").length,
      conflicts: visibleEdges.filter(edge => edge.kind === "conflicts").length
    }
  };
}

function baseError(entry) {
  return entry.baseIssues.find(issue => ["systemVersion", "systemUnsupported", "coreIncompatible", "missingSystem"].includes(issue.code)) ?? null;
}

/**
 * Plan a switch change without mutating the draft.
 *
 * Enabling includes the required installed dependency closure. Disabling
 * includes all currently enabled dependents. Errors make the action
 * impossible; conflicts are returned for a confirmation prompt.
 */
export function planToggle(catalog, draft, id, next) {
  const entry = catalog.entries.get(id);
  if (!entry) return {ok: false, changes: [], errors: [{code: "unknownModule", params: {id}}], conflicts: []};
  const current = getState(draft, id);
  if (current === next) return {ok: true, changes: [], errors: [], conflicts: []};
  return next ? planEnable(catalog, draft, entry) : planDisable(catalog, draft, entry);
}

function planEnable(catalog, draft, entry) {
  const errors = [];
  const changes = [];
  const seen = new Set();
  const blocked = new Set();

  const describe = target => ({id: target.id, title: target.title});

  const visit = target => {
    if (seen.has(target.id) || getState(draft, target.id)) return;
    seen.add(target.id);
    const error = baseError(target);
    if (error) errors.push({...error, module: describe(target)});
    changes.push({id: target.id, next: true, reason: changes.length ? "dependency" : "root"});
    for (const relation of target.requires) {
      const dependency = catalog.entries.get(relation.id);
      if (!dependency) {
        errors.push({
          code: "missingRequirement",
          params: {id: relation.id, title: relation.id, manifest: relation.manifest ?? null},
          module: describe(target)
        });
        continue;
      }
      if (relation.compatibilityProblem) {
        errors.push({
          code: "incompatibleRequirement",
          params: {
            id: relation.id,
            title: dependency.title,
            version: dependency.version,
            minimum: relation.compatibility?.minimum ?? null,
            maximum: relation.compatibility?.maximum ?? null
          },
          module: describe(target)
        });
      }
      if (getState(draft, dependency.id)) blocked.add(dependency.id);
      else visit(dependency);
    }
  };

  visit(entry);
  if (errors.length) return {ok: false, changes: [], errors, conflicts: []};

  // Apply the proposal conceptually to find conflicts that would become active.
  const nextDraft = new Map(draft);
  for (const change of changes) nextDraft.set(change.id, true);
  const conflicts = [];
  const conflictSeen = new Set();
  for (const change of changes) {
    for (const otherId of catalog.conflictNeighbors.get(change.id) ?? []) {
      if (!getState(nextDraft, otherId)) continue;
      if (conflictSeen.has(otherId)) continue;
      conflictSeen.add(otherId);
      const other = catalog.entries.get(otherId);
      conflicts.push({id: otherId, title: other?.title ?? otherId});
    }
  }
  return {ok: true, changes, errors: [], conflicts};
}

function planDisable(catalog, draft, entry) {
  if (entry.mandatory) {
    return {
      ok: false,
      changes: [],
      errors: [{code: "mandatoryModule", params: {reason: entry.mandatoryReason?.code ?? "world"}, module: {id: entry.id, title: entry.title}}],
      conflicts: []
    };
  }
  const changes = [{id: entry.id, next: false, reason: "root"}];
  const seen = new Set([entry.id]);
  const errors = [];
  const queue = [entry.id];
  while (queue.length) {
    const current = queue.shift();
    for (const dependentId of catalog.dependents.get(current) ?? []) {
      if (seen.has(dependentId) || !getState(draft, dependentId)) continue;
      const dependent = catalog.entries.get(dependentId);
      if (!dependent) continue;
      seen.add(dependentId);
      if (dependent.mandatory) {
        errors.push({
          code: "requiredByMandatory",
          params: {title: dependent.title},
          module: {id: dependent.id, title: dependent.title}
        });
        continue;
      }
      changes.push({id: dependentId, next: false, reason: "dependent"});
      queue.push(dependentId);
    }
  }
  if (errors.length) return {ok: false, changes: [], errors, conflicts: []};
  return {ok: true, changes, errors: [], conflicts: []};
}

/** Apply a plan to a copy of the draft. */
export function applyPlan(draft, plan) {
  const next = new Map(draft);
  for (const change of plan.changes) next.set(change.id, change.next);
  return next;
}

/** Validate the complete draft before writing it to the world setting. */
export function validateDraft(catalog, draft) {
  const errors = [];
  const warnings = [];
  for (const entry of catalog.entries.values()) {
    const active = getState(draft, entry.id);
    if (entry.mandatory && !active) {
      errors.push({code: "mandatoryModule", params: {reason: entry.mandatoryReason?.code ?? "world"}, module: {id: entry.id, title: entry.title}});
    }
    if (!active) continue;
    if (!entry.systemSupported) {
      errors.push({
        code: entry.systemProblem ? "systemVersion" : "systemUnsupported",
        params: {system: catalog.system?.id ?? "", systems: entry.supportedSystems},
        module: {id: entry.id, title: entry.title}
      });
    }
    if (entry.coreIncompatible) {
      errors.push({code: "coreIncompatible", params: {version: entry.version}, module: {id: entry.id, title: entry.title}});
    }
    for (const relation of entry.requires) {
      const dependency = catalog.entries.get(relation.id);
      if (!dependency) {
        errors.push({code: "missingRequirement", params: {id: relation.id, title: relation.id}, module: {id: entry.id, title: entry.title}});
        continue;
      }
      if (!getState(draft, dependency.id)) {
        errors.push({code: "inactiveRequirement", params: {id: dependency.id, title: dependency.title}, module: {id: entry.id, title: entry.title}});
      }
      if (relation.compatibilityProblem) {
        errors.push({
          code: "incompatibleRequirement",
          params: {id: dependency.id, title: dependency.title, version: dependency.version},
          module: {id: entry.id, title: entry.title}
        });
      }
    }
    for (const otherId of catalog.conflictNeighbors.get(entry.id) ?? []) {
      if (!getState(draft, otherId)) continue;
      const other = catalog.entries.get(otherId);
      warnings.push({code: "conflictActive", params: {id: otherId, title: other?.title ?? otherId}, module: {id: entry.id, title: entry.title}});
    }
  }
  return {errors, warnings};
}

function validationErrorKey(error) {
  return [error.code, error.module?.id ?? "", error.params?.id ?? "", error.params?.title ?? ""].join(":");
}

/**
 * Validate only errors introduced by the draft. A pre-existing issue in an
 * unrelated, unchanged module must not block saving a different change.
 */
export function validateChanges(catalog, draft) {
  const baseline = validateDraft(catalog, createDraft(catalog));
  const baselineErrors = new Set(baseline.errors.map(validationErrorKey));
  const changed = new Set(diffDraft(catalog, draft));
  const validation = validateDraft(catalog, draft);
  const errors = validation.errors.filter(error => {
    if (changed.has(error.module?.id)) return true;
    return !baselineErrors.has(validationErrorKey(error));
  });
  return {errors, warnings: validation.warnings};
}

/** Return ids whose saved configuration differs from the loaded state. */
export function pendingReloadIds(catalog) {
  return [...catalog.entries.values()].filter(entry => entry.configured !== entry.active).map(entry => entry.id);
}

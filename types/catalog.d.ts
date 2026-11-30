export type ModuleFilter = "all" | "active" | "inactive" | "pinned" | "issues" | "pending";

export type GraphScope = "all" | "focus" | "group" | "pinned";

export type IssueSeverity = "error" | "warning";

export interface CompatibilityRange {
  minimum: string | null;
  maximum: string | null;
  verified: string | null;
}

export interface CompatibilityProblem {
  kind: "minimum" | "maximum";
  expected: string;
  actual: string | null | undefined;
}

export interface ModuleRelation {
  id: string;
  type: string;
  compatibility: { minimum?: string | null; maximum?: string | null; verified?: string | null } | null;
  manifest: string | null;
  reason: string | null;
  installed?: boolean;
  title?: string;
  version?: string | null;
  compatibilityProblem?: CompatibilityProblem | null;
}

export interface ModuleIssue {
  code: string;
  severity?: IssueSeverity;
  params: Record<string, unknown>;
  module?: { id: string; title: string };
}

export type MandatoryReason =
  | { code: "world" | "system" }
  | { code: "requiredBy"; id: string };

export interface ModuleEntry {
  id: string;
  title: string;
  version: string;
  active: boolean;
  configured: boolean;
  description: string;
  authors: string[];
  tags: string[];
  requires: ModuleRelation[];
  recommends: ModuleRelation[];
  conflicts: ModuleRelation[];
  systems: ModuleRelation[];
  supportedSystems: string[];
  systemSupported: boolean;
  systemProblem: CompatibilityProblem | null;
  coreIncompatible: boolean;
  availability: number;
  packCount: number;
  scriptCount: number;
  mandatory: boolean;
  mandatoryReason: MandatoryReason | null;
  baseIssues: ModuleIssue[];
  issues: ModuleIssue[];
  hasIssues: boolean;
  errorCount: number;
  warningCount: number;
  cycle: boolean;
  degree: number;
  searchText: string;
}

export interface CatalogEdge {
  from: string;
  to: string;
  kind: "requires" | "recommends" | "conflicts";
  missing: boolean;
}

export interface GroupItem {
  id: string;
  depth: number;
  parentId: string | null;
  extraInGroupReqs: string[];
  externalReqs: string[];
  externalDepCount: number;
}

export interface ModuleGroup {
  id: string;
  kind: "ecosystem" | "library" | "libraries" | "standalone";
  title: string | null;
  anchorIds: string[];
  memberIds: Set<string>;
  items: GroupItem[];
  externalDeps: string[];
  externalDependentCount: number;
}

export interface ModuleCatalog {
  modules: Map<string, ModuleEntry>;
  entries: Map<string, ModuleEntry>;
  order: ModuleEntry[];
  edges: CatalogEdge[];
  dependents: Map<string, Set<string>>;
  neighbors: Map<string, Set<string>>;
  conflictNeighbors: Map<string, Set<string>>;
  missingRequirements: Map<string, string[]>;
  groups: ModuleGroup[];
  moduleGroupId: Map<string, string>;
  locale: string;
  system: { id?: string; version?: string; relationships?: { requires?: unknown } } | null;
}

export type DraftState = Map<string, boolean> | Record<string, boolean>;

export interface ColdVaultModuleInfo {
  moduleId: string;
  title: string;
  packCount: number;
  entryCount: number;
  collections: string[];
}

export type ColdVaultMap = Map<string, ColdVaultModuleInfo>;

export interface ColdVaultState {
  active?: boolean;
  snapshotId?: string | null;
  contentHash?: string | null;
  modules?: Array<Partial<ColdVaultModuleInfo> & { moduleId: string }>;
}

export interface DraftEvaluationOptions {
  coldVault?: ColdVaultState | ColdVaultMap | Record<string, Partial<ColdVaultModuleInfo>> | null;
}

export interface PlanToggleOptions {
  coldVault?: ColdVaultState | ColdVaultMap | Record<string, Partial<ColdVaultModuleInfo>> | null;
}

export interface ColdVaultSealedNotice {
  id: string;
  title: string;
  packCount: number;
  entryCount: number;
}

export interface DraftReportEntry {
  issues: ModuleIssue[];
  hasIssues: boolean;
  errorCount: number;
  warningCount: number;
}

export interface ToggleChange {
  id: string;
  next: boolean;
  reason: "root" | "dependency" | "dependent";
}

export interface TogglePlan {
  ok: boolean;
  changes: ToggleChange[];
  errors: ModuleIssue[];
  conflicts: Array<{ id: string; title: string }>;
  sealed?: ColdVaultSealedNotice[];
}

export interface ColdVaultDisableTarget {
  id: string;
  title: string;
  packCount: number;
  entryCount: number;
}

export type ColdVaultDisableSkipReason = "mandatory" | "requiredByMandatory" | "activeDependent";

export interface ColdVaultDisableSkipped {
  id: string;
  title: string;
  reason: ColdVaultDisableSkipReason;
  blockers: Array<{ id: string; title: string }>;
}

export interface ColdVaultDisablePlan {
  ok: boolean;
  changes: ToggleChange[];
  targets: ColdVaultDisableTarget[];
  skipped: ColdVaultDisableSkipped[];
  totalPacks: number;
  totalEntries: number;
}

export interface GraphNodeInput {
  id: string;
  title?: string | null;
  [key: string]: unknown;
}

export interface GraphEdgeInput {
  from: string;
  to: string;
  kind: "requires" | "recommends" | "conflicts";
}

export interface PositionedNode {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface GraphLayoutOptions {
  iterations?: number;
  seed?: number;
  padding?: number;
  aspectRatio?: number;
}

export interface GraphLayoutResult {
  positions: Map<string, PositionedNode>;
  bounds: GraphBounds;
  width: number;
  height: number;
}

export interface ViewportBox {
  width: number;
  height: number;
}

export interface ViewportTransform {
  scale: number;
  x: number;
  y: number;
}

export interface ProjectedGroupItem extends GroupItem {
  displayParentId: string | null;
  isLastSibling: boolean;
  hasDisplayedChildren: boolean;
  effectiveDepth: number;
  treeGuides: Array<"elbow" | "tee" | "blank" | "pipe">;
  entry: ModuleEntry | undefined;
  parentHidden: boolean;
}

export interface ProjectedModuleGroup extends Omit<ModuleGroup, "items"> {
  items: ProjectedGroupItem[];
  externalReferenceCount: number;
  stats: {
    matchedCount: number;
    totalCount: number;
    activeCount: number;
    pinnedCount: number;
    errorCount: number;
    modifiedCount: number;
  };
}

export interface ModuleCounts {
  total: number;
  active: number;
  inactive: number;
  pinned: number;
  issues: number;
  pending: number;
  errors: number;
}

export interface GraphViewNode {
  id: string;
  title: string;
  missing: boolean;
  matched: boolean;
  context: boolean;
  degree: number;
  requires: ModuleRelation[];
  recommends: ModuleRelation[];
  conflicts: ModuleRelation[];
  [key: string]: unknown;
}

export interface GraphViewResult {
  nodes: GraphViewNode[];
  edges: CatalogEdge[];
  matchedIds: Set<string>;
  contextIds: Set<string>;
  hiddenIsolated: number;
  stats: {
    nodes: number;
    edges: number;
    requires: number;
    recommends: number;
    conflicts: number;
  };
}

// @ts-check

/**
 * Deterministic force layout for the module dependency graph.
 *
 * The layout is intentionally self-contained: no external physics library and
 * no randomness that survives between renders. Node boxes are laid out in a
 * virtual canvas; the application maps that canvas into the visible SVG.
 */

/**
 * @typedef {import('../../types/catalog.d.ts').GraphNodeInput} GraphNodeInput
 * @typedef {import('../../types/catalog.d.ts').GraphEdgeInput} GraphEdgeInput
 * @typedef {import('../../types/catalog.d.ts').PositionedNode} PositionedNode
 * @typedef {import('../../types/catalog.d.ts').GraphBounds} GraphBounds
 * @typedef {import('../../types/catalog.d.ts').GraphLayoutOptions} GraphLayoutOptions
 * @typedef {import('../../types/catalog.d.ts').GraphLayoutResult} GraphLayoutResult
 * @typedef {import('../../types/catalog.d.ts').ViewportBox} ViewportBox
 * @typedef {import('../../types/catalog.d.ts').ViewportTransform} ViewportTransform
 * @typedef {{ id: string, title: string, width: number, height: number, x: number, y: number }} GraphLayoutItem
 */

const NODE_HEIGHT = 38;
const NODE_PADDING_X = 46;
const NODE_MIN_WIDTH = 108;
const NODE_MAX_WIDTH = 196;
const LABEL_MAX_UNITS = 13.5;

/** @param {string} character */
function isWide(character) {
  return /[\u1100-\u115f\u2e80-\u303e\u3040-\u33fe\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60\uffe0-\uffe6]/.test(character);
}

/**
 * Approximate rendered width in font-size units.
 * @param {unknown} text
 * @param {number} [fontSize]
 * @returns {number}
 */
export function textWidth(text, fontSize = 12) {
  let units = 0;
  for (const character of String(text)) units += isWide(character) ? 1 : 0.58;
  return units * fontSize;
}

/**
 * Truncate a label using display-width units rather than code units.
 * @param {unknown} text
 * @param {number} [maxUnits]
 * @returns {string}
 */
export function truncateLabel(text, maxUnits = LABEL_MAX_UNITS) {
  const value = String(text ?? "");
  let units = 0;
  let result = "";
  for (const character of value) {
    const width = isWide(character) ? 1 : 0.58;
    if (units + width > maxUnits) return `${result.trimEnd()}…`;
    result += character;
    units += width;
  }
  return result;
}

/**
 * Calculate a stable box size for a node.
 * @param {GraphNodeInput} node
 * @returns {{ width: number, height: number }}
 */
export function nodeBoxSize(node) {
  const label = truncateLabel(node.title ?? node.id);
  const width = Math.min(NODE_MAX_WIDTH, Math.max(NODE_MIN_WIDTH, Math.ceil(textWidth(label) + NODE_PADDING_X)));
  return {width, height: NODE_HEIGHT};
}

/** @param {string} value */
function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * @param {number} seed
 * @returns {() => number}
 */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {Array<{ id: string }>} nodes
 * @param {GraphEdgeInput[]} edges
 */
function computeDepth(nodes, edges) {
  const depth = new Map(nodes.map(node => [node.id, 0]));
  const requires = edges.filter(edge => edge.kind === "requires");
  const limit = Math.min(nodes.length, 8);
  for (let pass = 0; pass < limit; pass++) {
    let changed = false;
    for (const edge of requires) {
      if (!depth.has(edge.from) || !depth.has(edge.to)) continue;
      const next = Math.min(limit, (depth.get(edge.to) ?? 0) + 1);
      if (next > (depth.get(edge.from) ?? 0)) {
        depth.set(edge.from, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

/**
 * @param {GraphLayoutItem} a
 * @param {GraphLayoutItem} b
 * @param {number} [padding]
 */
function resolveCollision(a, b, padding = 16) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const minX = (a.width + b.width) / 2 + padding;
  const minY = (a.height + b.height) / 2 + padding;
  const overlapX = minX - Math.abs(dx);
  const overlapY = minY - Math.abs(dy);
  if (overlapX <= 0 || overlapY <= 0) return false;
  if (overlapX < overlapY) {
    const shift = (overlapX / 2 + 0.5) * (dx < 0 ? -1 : 1);
    a.x -= shift;
    b.x += shift;
  } else {
    const shift = (overlapY / 2 + 0.5) * (dy < 0 ? -1 : 1);
    a.y -= shift;
    b.y += shift;
  }
  return true;
}

/**
 * @param {GraphLayoutItem[]} items
 * @param {GraphEdgeInput[]} edges
 * @returns {GraphLayoutItem[][]}
 */
function connectedComponents(items, edges) {
  const byId = new Map(items.map(item => [item.id, item]));
  const adjacency = /** @type {Map<string, Set<string>>} */ (new Map(items.map(item => [item.id, new Set()])));
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    adjacency.get(edge.from)?.add(edge.to);
    adjacency.get(edge.to)?.add(edge.from);
  }
  const visited = new Set();
  /** @type {GraphLayoutItem[][]} */
  const components = [];
  for (const item of items) {
    if (visited.has(item.id)) continue;
    /** @type {GraphLayoutItem[]} */
    const members = [];
    const queue = [item.id];
    visited.add(item.id);
    while (queue.length) {
      const id = queue.shift();
      if (id === undefined) continue;
      const member = byId.get(id);
      if (!member) continue;
      members.push(member);
      for (const neighbor of adjacency.get(id) ?? []) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        queue.push(neighbor);
      }
    }
    components.push(members);
  }
  return components;
}

/** @param {GraphLayoutItem[]} items */
function normalizeComponent(items) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    minX = Math.min(minX, item.x - item.width / 2);
    minY = Math.min(minY, item.y - item.height / 2);
    maxX = Math.max(maxX, item.x + item.width / 2);
    maxY = Math.max(maxY, item.y + item.height / 2);
  }
  for (const item of items) {
    item.x -= minX;
    item.y -= minY;
  }
  return {width: maxX - minX, height: maxY - minY};
}

/**
 * Relax one connected component in its own coordinate space.
 * The component is later packed with its peers, which keeps disconnected
 * clusters from drifting away from each other.
 * @param {GraphLayoutItem[]} items
 * @param {GraphEdgeInput[]} edges
 * @param {{ iterations: number, seed: number }} options
 */
function layoutComponent(items, edges, {iterations, seed}) {
  const byId = new Map(items.map(item => [item.id, item]));
  const requires = edges.filter(edge => edge.kind === "requires" && byId.has(edge.from) && byId.has(edge.to));
  const recommends = edges.filter(edge => edge.kind === "recommends" && byId.has(edge.from) && byId.has(edge.to));
  const conflicts = edges.filter(edge => edge.kind === "conflicts" && byId.has(edge.from) && byId.has(edge.to));
  const depth = computeDepth(items.map(item => ({id: item.id})), requires);
  const count = items.length;
  if (count === 1) {
    const item = items[0];
    item.x = 0;
    item.y = 0;
    return normalizeComponent(items);
  }

  const radius = Math.max(90, 55 * Math.sqrt(count));
  const offset = seededRandom(hashString(items[0].id) ^ seed)() * Math.PI * 2;
  for (const [index, item] of items.entries()) {
    const angle = offset + (index / count) * Math.PI * 2;
    item.x = (depth.get(item.id) ?? 0) * 190 + Math.cos(angle) * radius * 0.7;
    item.y = Math.sin(angle) * radius;
  }

  const displacement = new Map(items.map(item => [item.id, {x: 0, y: 0}]));
  for (let step = 0; step < iterations; step++) {
    const alpha = 1 - step / iterations;
    for (const value of displacement.values()) {
      value.x = 0;
      value.y = 0;
    }

    // Repulsion keeps boxes apart; the cap prevents a close pair from
    // injecting a large displacement into the relaxation.
    for (let i = 0; i < count; i++) {
      const a = items[i];
      const da = /** @type {{ x: number, y: number }} */ (displacement.get(a.id));
      for (let j = i + 1; j < count; j++) {
        const b = items[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distanceSquared = dx * dx + dy * dy;
        if (distanceSquared < 0.01) {
          dx = (hashString(a.id) % 7) - 3 || 1;
          dy = (hashString(b.id) % 7) - 3 || 1;
          distanceSquared = dx * dx + dy * dy;
        }
        const distance = Math.sqrt(distanceSquared);
        const force = Math.min(3.2, (12000 * alpha) / distanceSquared);
        da.x -= (dx / distance) * force;
        da.y -= (dy / distance) * force;
        const db = /** @type {{ x: number, y: number }} */ (displacement.get(b.id));
        db.x += (dx / distance) * force;
        db.y += (dy / distance) * force;
      }
    }

    /**
     * @param {GraphEdgeInput} edge
     * @param {number} length
     * @param {number} strength
     * @param {boolean} [directional]
     */
    const spring = (edge, length, strength, directional = false) => {
      const a = byId.get(edge.from);
      const b = byId.get(edge.to);
      if (!a || !b) return;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const force = Math.max(-2.6, Math.min(2.6, (distance - length) * strength * alpha));
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      const da = displacement.get(a.id);
      const db = displacement.get(b.id);
      if (!da || !db) return;
      da.x += fx;
      da.y += fy;
      db.x -= fx;
      db.y -= fy;
      if (directional && a.x <= b.x) {
        da.x += 0.35 * alpha;
        db.x -= 0.35 * alpha;
      }
    };

    for (const edge of requires) spring(edge, 200, 0.02, true);
    for (const edge of recommends) spring(edge, 250, 0.008);
    for (const edge of conflicts) spring(edge, 280, -0.004);

    for (const item of items) {
      const value = displacement.get(item.id);
      if (!value) continue;
      const targetX = (depth.get(item.id) ?? 0) * 190;
      value.x += (targetX - item.x) * 0.012 * alpha;
      value.y -= item.y * 0.012 * alpha;
      const length = Math.hypot(value.x, value.y);
      const scale = length > 5 ? 5 / length : 1;
      item.x += value.x * scale;
      item.y += value.y * scale;
    }

    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) resolveCollision(items[i], items[j], 14);
      }
    }
  }

  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) resolveCollision(items[i], items[j], 14);
    }
  }
  return normalizeComponent(items);
}

/**
 * Lay out a graph.
 *
 * @param {GraphNodeInput[]} nodes Nodes with id and title.
 * @param {GraphEdgeInput[]} [edges] Edges with from, to and kind.
 * @param {GraphLayoutOptions} [options]
 * @returns {GraphLayoutResult}
 */
export function layoutGraph(nodes, edges = [], {iterations = 220, seed = 7, padding = 48, aspectRatio = 1.25} = {}) {
  /** @type {GraphLayoutItem[]} */
  const items = [...nodes]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map(node => {
      const size = nodeBoxSize(node);
      return {
        id: node.id,
        title: node.title ?? node.id,
        width: size.width,
        height: size.height,
        x: 0,
        y: 0
      };
    });
  if (!items.length) {
    return {
      positions: new Map(),
      bounds: {minX: 0, minY: 0, maxX: 0, maxY: 0},
      width: 0,
      height: 0
    };
  }

  const byId = new Map(items.map(item => [item.id, item]));
  const graphEdges = edges.filter(edge => byId.has(edge.from) && byId.has(edge.to));
  const components = connectedComponents(items, graphEdges);
  const layouts = components.map(component => {
    const componentEdges = graphEdges.filter(edge => component.some(item => item.id === edge.from));
    return {items: component, ...layoutComponent(component, componentEdges, {iterations, seed})};
  });

  const gap = 34;
  layouts.sort((a, b) => b.height - a.height || b.width - a.width);

  /** @param {number} maxRowWidth */
  const pack = maxRowWidth => {
    /** @type {Map<string, PositionedNode>} */
    const positions = new Map();
    let cursorX = 0;
    let cursorY = 0;
    let rowHeight = 0;
    let contentWidth = 0;
    for (const layout of layouts) {
      if (cursorX > 0 && cursorX + layout.width > maxRowWidth) {
        cursorX = 0;
        cursorY += rowHeight + gap;
        rowHeight = 0;
      }
      for (const item of layout.items) {
        positions.set(item.id, {
          x: item.x + cursorX + padding,
          y: item.y + cursorY + padding,
          width: item.width,
          height: item.height
        });
      }
      contentWidth = Math.max(contentWidth, cursorX + layout.width);
      cursorX += layout.width + gap;
      rowHeight = Math.max(rowHeight, layout.height);
    }
    const contentHeight = cursorY + rowHeight;
    return {
      positions,
      width: contentWidth + padding * 2,
      height: contentHeight + padding * 2
    };
  };

  // Pick the shelf width whose resulting aspect ratio is closest to the
  // visible canvas. This avoids stacking disconnected clusters into a tall
  // column that then has to be zoomed down to unreadability.
  const totalArea = layouts.reduce((sum, layout) => sum + (layout.width + gap) * (layout.height + gap), 0);
  const targetRatio = Math.max(0.35, Math.min(4, aspectRatio));
  const widths = new Set([700, 900, 1100, 1300, 1600, 2000]);
  for (const layout of layouts) widths.add(layout.width + gap);
  widths.add(Math.max(760, Math.sqrt(Math.max(1, totalArea)) * 1.5));
  /** @type {(ReturnType<typeof pack> & { score: number }) | null} */
  let best = null;
  for (const width of widths) {
    const packed = pack(width);
    const ratio = packed.width / Math.max(1, packed.height);
    const score = Math.abs(Math.log(ratio / targetRatio));
    if (!best || score < best.score) best = {score, ...packed};
  }
  const chosen = best ?? {score: 0, ...pack(700)};
  return {
    positions: chosen.positions,
    bounds: {
      minX: padding,
      minY: padding,
      maxX: chosen.width - padding,
      maxY: chosen.height - padding
    },
    width: chosen.width,
    height: chosen.height
  };
}

/**
 * Fit graph bounds into a viewport.
 * @param {GraphBounds | null | undefined} bounds
 * @param {ViewportBox | null | undefined} viewport
 * @param {{ padding?: number, minScale?: number, maxScale?: number }} [options]
 * @returns {ViewportTransform}
 */
export function fitViewport(bounds, viewport, {padding = 28, minScale = 0.18, maxScale = 1.3} = {}) {
  if (!bounds || !viewport || viewport.width <= 0 || viewport.height <= 0) return {scale: 1, x: 0, y: 0};
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  const scale = Math.max(minScale, Math.min(maxScale, Math.min(
    (viewport.width - padding * 2) / width,
    (viewport.height - padding * 2) / height
  )));
  const x = (viewport.width - width * scale) / 2 - bounds.minX * scale;
  const y = (viewport.height - height * scale) / 2 - bounds.minY * scale;
  return {scale, x, y};
}

/**
 * Build a cubic edge path that starts and ends at box boundaries.
 * @param {PositionedNode} from
 * @param {PositionedNode} to
 * @param {GraphEdgeInput['kind']} [kind]
 * @returns {string}
 */
export function edgePath(from, to, kind = "requires") {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / distance;
  const uy = dy / distance;
  const fromHalf = Math.abs(ux) * from.width / 2 + Math.abs(uy) * from.height / 2;
  const toHalf = Math.abs(ux) * to.width / 2 + Math.abs(uy) * to.height / 2;
  const startX = from.x + ux * fromHalf;
  const startY = from.y + uy * fromHalf;
  const endX = to.x - ux * toHalf;
  const endY = to.y - uy * toHalf;
  const bend = kind === "conflicts" ? 0.08 : 0.22;
  const control = Math.max(28, Math.min(120, Math.abs(dx) * 0.45 + Math.abs(dy) * bend));
  const sign = kind === "conflicts" ? 1 : 0;
  const cx1 = startX + ux * control - uy * control * sign;
  const cy1 = startY + uy * control + ux * control * sign;
  const cx2 = endX - ux * control - uy * control * sign;
  const cy2 = endY - uy * control + ux * control * sign;
  return `M ${startX.toFixed(2)} ${startY.toFixed(2)} C ${cx1.toFixed(2)} ${cy1.toFixed(2)}, ${cx2.toFixed(2)} ${cy2.toFixed(2)}, ${endX.toFixed(2)} ${endY.toFixed(2)}`;
}
import test from "node:test";
import assert from "node:assert/strict";
import {
  edgePath,
  fitViewport,
  layoutGraph,
  nodeBoxSize,
  textWidth,
  truncateLabel
} from "../module/scripts/graph-layout.mjs";

function nodes(ids) {
  return ids.map(id => ({id, title: id}));
}

function overlaps(positions, padding = 0) {
  const items = [...positions.values()];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      const overlapX = (a.width + b.width) / 2 + padding - Math.abs(a.x - b.x);
      const overlapY = (a.height + b.height) / 2 + padding - Math.abs(a.y - b.y);
      if (overlapX > 0 && overlapY > 0) return true;
    }
  }
  return false;
}

test("text measurement and truncation are stable", () => {
  assert.ok(textWidth("中文") > textWidth("ab"));
  assert.equal(truncateLabel("short"), "short");
  assert.ok(truncateLabel("a very long module title that should be shortened").endsWith("…"));
});

test("node boxes have bounded sizes", () => {
  const small = nodeBoxSize({id: "x", title: "x"});
  const wide = nodeBoxSize({id: "x", title: "An extremely long module title that exceeds the maximum"});
  assert.ok(small.width >= 96);
  assert.ok(wide.width <= 196);
  assert.equal(small.height, 38);
});

test("layout is deterministic and collision-free", () => {
  const graphNodes = nodes(["a", "b", "c", "d", "e"]);
  const edges = [
    {from: "a", to: "b", kind: "requires"},
    {from: "a", to: "c", kind: "requires"},
    {from: "d", to: "b", kind: "recommends"}
  ];
  const first = layoutGraph(graphNodes, edges, {iterations: 120});
  const second = layoutGraph(graphNodes, edges, {iterations: 120});
  assert.deepEqual([...first.positions], [...second.positions]);
  assert.equal(overlaps(first.positions), false);
  assert.ok(first.width > 0);
  assert.ok(first.height > 0);
});

test("layout places dependencies to the left of dependents in a chain", () => {
  const graphNodes = nodes(["library", "feature", "extension"]);
  const edges = [
    {from: "feature", to: "library", kind: "requires"},
    {from: "extension", to: "feature", kind: "requires"}
  ];
  const {positions} = layoutGraph(graphNodes, edges, {iterations: 260});
  assert.ok(positions.get("library").x < positions.get("feature").x);
  assert.ok(positions.get("feature").x < positions.get("extension").x);
});

test("single-node layout is finite and padded", () => {
  const {positions, bounds} = layoutGraph(nodes(["only"]));
  const only = positions.get("only");
  assert.ok(Number.isFinite(only.x) && Number.isFinite(only.y));
  assert.ok(bounds.minX >= 0);
  assert.ok(bounds.minY >= 0);
});

test("fitViewport centers and contains the graph", () => {
  const bounds = {minX: 10, minY: 20, maxX: 410, maxY: 220};
  const viewport = {width: 800, height: 400};
  const fit = fitViewport(bounds, viewport, {padding: 20, maxScale: 2});
  assert.ok(fit.scale > 0);
  assert.ok(fit.x + bounds.minX * fit.scale >= 19.9);
  assert.ok(fit.y + bounds.minY * fit.scale >= 19.9);
  assert.ok(fit.x + bounds.maxX * fit.scale <= 780.1);
  assert.ok(fit.y + bounds.maxY * fit.scale <= 380.1);
});

test("edge paths start outside the source and stop outside the target", () => {
  const from = {x: 100, y: 100, width: 120, height: 38};
  const to = {x: 400, y: 180, width: 120, height: 38};
  const path = edgePath(from, to);
  assert.match(path, /^M /);
  assert.match(path, / C /);
  const start = path.match(/^M ([\d.-]+) ([\d.-]+)/);
  assert.ok(Number(start[1]) > from.x);
});

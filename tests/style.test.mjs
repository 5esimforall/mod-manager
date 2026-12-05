import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../module/${path}`, import.meta.url), "utf8");
const css = read("styles/mod-manager.css");
const app = read("scripts/app.mjs");

test("window and dialogs consume the synced Bifrost theme", () => {
  assert.deepEqual(JSON.parse(read("module.json")).styles, ["styles/shared/theme.css", "styles/mod-manager.css"]);
  assert.match(read("styles/shared/theme.css"), /^\/\* Generated from bifrost\/src\/theme\.css\. /);
  assert.match(app, /classes: \["mod-manager-app", "bifrost-theme"\]/);
  const dialogs = [...app.matchAll(/DialogV2(?:\.confirm)?\(\{([^}]*)/g)];
  assert.ok(dialogs.length >= 9);
  for (const [, options] of dialogs) {
    assert.match(options, /classes: \["mod-manager-dialog", "bifrost-theme"\]/);
  }
});

test("component colors come only from shared tokens", () => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(withoutComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(?:black|white)(?![\w-])/i, "no literal colors");
  assert.doesNotMatch(withoutComments, /--bf-[\w-]+\s*:/, "tokens are defined only by the shared theme");
  assert.doesNotMatch(withoutComments, /--mm-/, "no local palette variables");
  assert.doesNotMatch(withoutComments, /--color-/, "no direct Foundry palette variables");
  assert.doesNotMatch(withoutComments, /theme-(?:light|dark)/, "one rule set serves both schemes");
  for (const status of ["success", "info", "danger", "warning", "preferred"]) {
    assert.ok(withoutComments.includes(`var(--bf-${status})`), status);
  }
  assert.doesNotMatch(withoutComments, /\.window-content\.mod-manager-content \{[^}]*background/, "the shared theme paints the window");
});

test("controls expose keyboard focus and toggle state", () => {
  assert.match(css, /\.mod-manager-app :is\(button, a, input, select, textarea, summary\):focus-visible \{\s*outline: 2px solid var\(--bf-focus\);/);
  assert.match(css, /\.mm-list, \.mm-starred-grid, \.mm-group__head, \.mm-relation-list\) :is\(button, a\):focus-visible \{\s*outline-offset: -2px;/);
  for (const control of ["mm-filter", "mm-segmented__btn", "mm-chip"]) {
    assert.match(css, new RegExp(`\\.${control}\\[aria-pressed="true"\\] \\{[^}]*background: var\\(--bf-selected\\);`), control);
  }
  assert.match(css, /\.mm-row__pin\[aria-pressed="true"\] i \{ color: var\(--bf-preferred\); \}/);
  assert.doesNotMatch(css, /is-pinned|\.mm-(?:filter|chip|segmented__btn)\.is-active/);
  assert.doesNotMatch(app, /classList\.toggle\("is-(?:active|pinned)"|"is-pinned" : ""|"is-active" : ""\}/);
});

test("window-level resets stay below component rules", () => {
  // A specific `button { color: inherit; font: inherit }` reset once overrode primary-button text and the type scale.
  assert.match(css, /^:where\(\.mod-manager-content button\) \{/m);
  assert.doesNotMatch(css, /^\.mod-manager-content (?:button|input|select|textarea)\s*[,{]/m);
});

test("type scale stays on the shared steps", () => {
  const sizes = new Set([...css.matchAll(/font-size: ([^;]+);/g)].map((match) => match[1]));
  assert.deepEqual([...sizes].sort(), ["11px", "12px", "13px", "16px"]);
});

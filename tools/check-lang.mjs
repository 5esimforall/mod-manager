import {readFileSync} from "node:fs";

const root = new URL("../", import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const app = readFileSync(new URL("module/scripts/app.mjs", root), "utf8")
  + readFileSync(new URL("module/scripts/main.mjs", root), "utf8");
const en = read("module/lang/en.json");
const cn = read("module/lang/cn.json");

const keys = new Set();
for (const match of app.matchAll(/\b(?:l|t|plural)\("([A-Za-z0-9_.]+)"/g)) keys.add(match[1]);
for (const match of app.matchAll(/plural\([^,]+,\s*"([A-Za-z0-9_.]+)",\s*"([A-Za-z0-9_.]+)"/g)) {
  keys.add(match[1]);
  keys.add(match[2]);
}
for (const key of [
  "Filter.All", "Filter.Active", "Filter.Inactive", "Filter.Pinned", "Filter.Issues", "Filter.Pending"
]) keys.add(key);

const missing = {
  en: [...keys].filter(key => !(`MODMANAGER.${key}` in en)),
  cn: [...keys].filter(key => !(`MODMANAGER.${key}` in cn))
};
const mismatched = {
  enOnly: Object.keys(en).filter(key => !(key in cn)),
  cnOnly: Object.keys(cn).filter(key => !(key in en))
};
let failed = false;
for (const [lang, list] of Object.entries(missing)) {
  if (list.length) {
    failed = true;
    console.error(`Missing ${lang} keys: ${list.join(", ")}`);
  }
}
for (const [kind, list] of Object.entries(mismatched)) {
  if (list.length) {
    failed = true;
    console.error(`${kind} keys: ${list.join(", ")}`);
  }
}
if (failed) process.exitCode = 1;
else console.log(`Localization OK: ${keys.size} used keys, ${Object.keys(en).length} en / ${Object.keys(cn).length} cn entries`);

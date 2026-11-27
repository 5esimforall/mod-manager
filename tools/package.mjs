import {cp, mkdir, mkdtemp, readFile, rm} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";
import {join} from "node:path";

const source = new URL("../module/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("module.json", source), "utf8"));
const destination = new URL(`../dist/mod-manager-v${manifest.version}.zip`, import.meta.url);
await mkdir(new URL("../dist/", import.meta.url), {recursive: true});

// Stage only the distributable module. Tests, tools and node_modules never
// enter the archive. Foundry expects a top-level directory named after the id.
const staging = await mkdtemp(join(tmpdir(), "mod-manager-package-"));
try {
  await cp(source, join(staging, manifest.id), {recursive: true});
  const archive = join(staging, "release.zip");
  execFileSync("zip", ["-qr", archive, manifest.id, "-x", "*/.DS_Store"], {cwd: staging});
  await cp(archive, destination);
} finally {
  await rm(staging, {recursive: true, force: true});
}
console.log(fileURLToPath(destination));

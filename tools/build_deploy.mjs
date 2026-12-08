// Build the deployable scanner (v16+): esbuild-transform scanner/index.ts and scanner/logic.ts (whitespace-minified ESM, types stripped)
// into deploy/<ver>/index.js and logic.js. The edge function itself is a 2-file stub (index.ts imports ./pg.ts, then the pinned
// raw.githubusercontent.com URL of deploy/<ver>/index.js at a commit SHA), so a deploy no longer means retyping ~120K characters.
// postgres is imported in the local stub (pg.ts) and handed over on globalThis, because the remote module can't rely on npm: specifiers.
// Usage: node tools/build_deploy.mjs v16 [--direct]   (esbuild from /tmp/esb/node_modules, /opt/npm-tools/node_modules or a local install)
// --direct (Dec 8): also writes deploy/<ver>/direct/index.ts and logic.ts, the plain whitespace-minified build with the npm:postgres
// import and ./logic.ts import intact, for a direct 2-file deploy_edge_function when a run can't push to GitHub (scheduled runs get 403).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let esbuild;
for (const p of ["/tmp/esb/node_modules/esbuild", "/opt/npm-tools/node_modules/esbuild", "esbuild"]) { try { esbuild = require(p); break; } catch (_) { /* next */ } }
if (!esbuild) throw new Error("esbuild not found");
const ver = process.argv[2];
if (!/^v\d+(\.\d+)?$/.test(ver || "")) throw new Error("usage: node tools/build_deploy.mjs v16");
const out = `deploy/${ver}`;
mkdirSync(out, { recursive: true });
const tf = (src) => esbuild.transformSync(src, { loader: "ts", minifyWhitespace: true, format: "esm", lineLimit: 900 }).code;
let idx = tf(readFileSync("scanner/index.ts", "utf8"));
const pg = 'import postgres from"npm:postgres@3.4.4";';
if (!idx.includes(pg)) throw new Error("postgres import not found");
idx = idx.replace(pg, "const postgres=globalThis.__ledgerPostgres;if(typeof postgres!==\"function\")throw new Error(\"ledger stub: postgres missing (index.ts must import ./pg.ts first)\");");
if (!idx.includes('from"./logic.ts"')) throw new Error("logic import not found");
idx = idx.replace('from"./logic.ts"', 'from"./logic.js"');
const logic = tf(readFileSync("scanner/logic.ts", "utf8"));
if (/^import /m.test(logic)) throw new Error("logic.ts must stay import-free");
writeFileSync(`${out}/index.js`, idx);
writeFileSync(`${out}/logic.js`, logic);
if (process.argv.includes("--direct")) {
  mkdirSync(`${out}/direct`, { recursive: true });
  writeFileSync(`${out}/direct/index.ts`, tf(readFileSync("scanner/index.ts", "utf8")));
  writeFileSync(`${out}/direct/logic.ts`, logic);
}
console.log(JSON.stringify({ out, index: idx.length, logic: logic.length, direct: process.argv.includes("--direct") }));

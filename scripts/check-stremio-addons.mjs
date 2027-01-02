// Stremio add-on list helpers check (no test runner needed). Usage: npm run check:stremio-addons
import { moveAddon, replaceAddonUrl } from "../src/lib/stremioAddons.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}
function addon(name, url, enabled = true) {
  return { id: name, name, manifest_url: url, enabled };
}

const a = addon("A", "https://a.test/manifest.json");
const b = addon("B", "https://b.test/manifest.json");
const c = addon("C", "https://c.test/manifest.json", false);

eq(moveAddon([a, b, c], 0, 1).map((x) => x.name), ["B", "A", "C"], "move down");
eq(moveAddon([a, b, c], 2, -1).map((x) => x.name), ["A", "C", "B"], "move up");
eq(moveAddon([a, b, c], 0, -1).map((x) => x.name), ["A", "B", "C"], "move up at top is no-op");
eq(moveAddon([a, b, c], 2, 1).map((x) => x.name), ["A", "B", "C"], "move down at bottom is no-op");
eq(moveAddon([a, b, c], 5, 1).map((x) => x.name), ["A", "B", "C"], "invalid index is no-op");
eq(moveAddon([a, b, c], 1, 0).map((x) => x.name), ["A", "B", "C"], "zero delta is no-op");

const dirty = addon("A2", "https://a.test/manifest.json", true);
const replaced = replaceAddonUrl([a, b, c], a.manifest_url, dirty);
eq(replaced.ok, true, "replace succeeds");
eq(replaced.ok && replaced.list.map((x) => x.name), ["A2", "B", "C"], "replace keeps position");
eq(replaced.ok && replaced.list[0].enabled, true, "replace keeps enabled");

const disabledEdit = replaceAddonUrl([a, b, c], c.manifest_url, addon("C2", "https://c2.test/manifest.json", true));
eq(disabledEdit.ok && disabledEdit.list[2].enabled, false, "replace keeps disabled flag");
eq(disabledEdit.ok && disabledEdit.list[2].name, "C2", "replace updates name");

const dup = replaceAddonUrl([a, b, c], a.manifest_url, addon("B2", b.manifest_url, true));
eq(dup.ok, false, "duplicate URL rejected");
eq(dup.ok === false && dup.error.length > 0, true, "duplicate error message");

const missing = replaceAddonUrl([a, b], "https://nope.test/manifest.json", a);
eq(missing.ok, false, "missing add-on rejected");

console.log(`stremio add-ons: ${passed} checks passed`);

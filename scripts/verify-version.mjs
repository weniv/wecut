// A tag must describe the package that is actually being built.
import fs from "node:fs";
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(fs.readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const tag = process.env.RELEASE_TAG || "";
if (lock.version !== pkg.version || lock.packages?.[""]?.version !== pkg.version) throw new Error("package.json and package-lock.json versions differ");
if (tag && tag !== `v${pkg.version}`) throw new Error(`Release tag ${tag} does not match v${pkg.version}`);
console.log(`Release version verified: ${pkg.version}`);

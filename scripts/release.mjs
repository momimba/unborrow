// Run from the checkout. No network, environment or private state is read.
// SHA-1 is used only to compare Vercel CLI's upload identifiers. The release
// fingerprints use SHA-256 over sorted [path, mode, size, SHA-256] rows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { pack } from "../app/proofs/on-ice/pack.ts";
import { summaryZip } from "./on-ice/pack.mjs";

const { values } = parseArgs({ options: {
  "dry-run": { type: "string" }, stage: { type: "string" }, files: { type: "boolean" },
} });
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const hash = (data, algorithm = "sha256") => createHash(algorithm).update(data).digest("hex");
const tree = [...new Set(git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
  .split("\0").filter(p => p && existsSync(p)))].sort();
assert.equal(realpathSync(git("rev-parse", "--show-toplevel").trim()), process.cwd());
const onIceZip = "public/on-ice-summary-v1.zip";
const pitchDeck = "public/pitch-deck.pdf";
const approved = [
  onIceZip,
  pitchDeck,
  "public/settlement-6524849.json",
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "tsconfig.json",
  "vercel.json",
  "public/brands/blend-black.png",
  "public/brands/blend-white.png",
  "public/brands/stellar-black.png",
  "public/brands/stellar-white.png",
  "public/brands/usdc.png",
  "public/brands/xlm.png",
  "public/varial-mark.svg",
  "public/third-party-notices.txt",
  "fonts/Overused-Grotesk-main/OverusedGrotesk-Light.woff2",
  "fonts/Overused-Grotesk-main/OverusedGrotesk-Regular.woff2",
  "fonts/Overused-Grotesk-main/OverusedGrotesk-Medium.woff2",
  "fonts/LTSuperiorMono/LTSuperiorMono-Regular.woff2",
];
const archive = readFileSync("records/archives.sha256", "utf8").trimEnd().split("\n").map(row => {
  const match = /^([a-f0-9]{64})  (evidence\/on-ice-rehearsal\.json|records\/(?:receipts\/[a-z0-9-]+|sandbox\/tight|guard-checks|on-ice-status)\.json)$/.exec(row);
  assert(match, "Unknown archive entry");
  assert.equal(hash(readFileSync(match[2])), match[1], match[2]);
  return match[2];
});
assert.equal(new Set(archive).size, 22);
const build = [...approved, ...archive, ...tree.filter(p =>
  /^(app\/.+\.(tsx?|css)|app\/icon\.svg|lib\/.+\.ts)$/.test(p))].sort();
assert.equal(build.length, new Set(build).size);
const rows = new Map(tree.map(p => {
  assert(p === ".env.example" || !/(^|\/)(?:\.env[^/]*|\.local|\.vercel|secrets|auth\.json)(?:\/|$)|\.(?:key|pem|p12|pfx|sqlite3?|db)(?:-.*)?$/i.test(p),
    "Private path in source manifest");
  assert(lstatSync(p).isFile() && realpathSync(p) === resolve(p), "Unexpected link or file type");
  const mode = lstatSync(p).mode & 0o111 ? 0o100755 : 0o100644;
  const bytes = readFileSync(p);
  if (p === ".env.example") {
    const example = bytes.toString("utf8").trimEnd().split(/\r?\n/).sort().join("\n");
    const allowed = ["EXIT_TESTNET_SUBMISSION=disabled", "SANDBOX_GLOBAL_DAILY_LIMIT=0",
      "SANDBOX_POOL_AFTER=0", "SANDBOX_WARM_DAILY_LIMIT=0"].join("\n");
    assert(example === allowed, "Only disabled local settings belong in the public example");
  }
  return [p, [p, mode, bytes.length, hash(bytes)]];
}));
assert.equal(rows.get(pitchDeck)?.[3], rows.get("docs/pitch-deck.pdf")?.[3],
  "The public pitch deck must match docs/pitch-deck.pdf");
assert.equal(rows.get("public/settlement-6524849.json")?.[3],
  "32dcdbff60485391897c262f91a8952ebd015747c3579426135c812acece0d2a", "Unexpected 30 December evidence");
// Next serves even Git-ignored files under public. Allow only the regenerated summary ZIP.
assert.equal("public/" + pack.filename, onIceZip);
assert.deepEqual(readdirSync("public", { recursive: true }).filter(p => /[.]zip$/i.test(p)), [pack.filename]);
assert.deepEqual(tree.filter(path => /[.]zip$/i.test(path)), [onIceZip]);
assert.deepEqual(rows.get(onIceZip), [onIceZip, 0o100644, pack.bytes, pack.sha256]);
assert.equal(hash(summaryZip()), pack.sha256, "Rebuild the public summary from the reviewed inputs");
for (const path of build) {
  assert(rows.has(path), "Missing or ignored input " + path);
  assert(!/(^|\/)\.|[\r\n]|(^|\/)secrets\//.test(path), "Unsafe input path");
  assert(!/\bS[A-Z2-7]{55}\b|vercel_blob_rw_[A-Za-z0-9]{8}|-----BEGIN [^\n]*PRIVATE KEY|\b(?:SANDBOX_POOL_KEY|SANDBOX_WARM_SECRET|EXIT_REQUEST_KEY|BLOB_READ_WRITE_TOKEN|VERCEL_OIDC_TOKEN)["']?\s*[:=]\s*["']?[\w.-]{20}|"(?:borrowerKey|dealerKeys|tokenHash|sessionToken|reservationToken|ownerHash|challengeHash)"\s*:\s*(?:"|\[)/.test(
    readFileSync(path, "latin1")), "Sensitive pattern in " + path);
}

if (values["dry-run"]) {
  const dry = JSON.parse(readFileSync(values["dry-run"], "utf8"));
  assert.equal(dry.framework?.slug, "nextjs");
  assert.equal(dry.fileCount, build.length);
  assert.deepEqual(dry.files.map(f => f.path).sort(), build);
  for (const { path, size, mode, sha } of dry.files) {
    const row = rows.get(path);
    assert.equal(mode, row[1], path);
    assert.equal(size, row[2], path);
    assert.equal(sha, hash(readFileSync(path), "sha1"), path);
  }
}
if (values.stage) {
  const destination = resolve(values.stage);
  assert(![destination, realpathSync(dirname(destination))].some(p =>
    p === process.cwd() || p.startsWith(process.cwd() + sep)), "Use a fresh directory outside the checkout");
  mkdirSync(destination, { mode: 0o700 });
  for (const p of [...build, ".vercelignore"]) {
    const out = join(destination, p);
    mkdirSync(dirname(out), { recursive: true });
    const data = readFileSync(p);
    assert.equal(hash(data), rows.get(p)[3], "Source changed during staging");
    writeFileSync(out, data, { flag: "wx" });
    chmodSync(out, rows.get(p)[1] & 0o777);
  }
}
const summary = paths => {
  const files = paths.map(p => rows.get(p));
  return {
    count: files.length, bytes: files.reduce((total, f) => total + f[2], 0),
    sha256: hash(JSON.stringify(files) + "\n"), files: values.files ? files : undefined,
  };
};
console.log(JSON.stringify({
  head: git("rev-parse", "HEAD").trim(), dirty: !!git("status", "--porcelain").trim(),
  source: summary(tree),
  tree: summary(tree), buildInputs: summary(build), checkedDryRun: !!values["dry-run"],
}, null, 2));

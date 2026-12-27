// Downloads the static Windows FFmpeg build used for subtitle sync, thumbnails,
// and HLS-to-MP4 remuxing, and places ffmpeg.exe where Tauri expects the sidecar:
//   src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe
//
// Usage: npm run player:fetch-ffmpeg [-- --force]
// The archive is cached in the OS temp directory. The binary is not committed to git.

import { spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FFMPEG = {
  asset: "ffmpeg-master-latest-win64-gpl.zip",
  url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
};

const force = process.argv.includes("--force");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binDir = join(repoRoot, "src-tauri", "binaries");
const dest = join(binDir, "ffmpeg-x86_64-pc-windows-msvc.exe");
const cacheDir = join(tmpdir(), "watchflow-ffmpeg");
const archivePath = join(cacheDir, FFMPEG.asset);
const extractDir = join(cacheDir, "extract");

function fail(message) {
  console.error(`fetch-ffmpeg: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} exited ${result.status}: ${(result.stderr || result.stdout || "").trim()}`);
  return result;
}

function findFileRecursive(dir, targetName) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, targetName);
      if (found) return found;
    } else if (entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

async function download(url, target) {
  console.log(`fetch-ffmpeg: downloading ${FFMPEG.asset} ...`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) fail(`download failed (${response.status}) for ${url}`);
  const temp = `${target}.part`;
  const file = createWriteStream(temp);
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!file.write(Buffer.from(value))) {
        await new Promise((ok) => file.once("drain", ok));
      }
    }
  } finally {
    await new Promise((ok) => file.end(ok));
  }
  renameSync(temp, target);
}

async function main() {
  if (process.platform !== "win32") {
    fail("the bundled ffmpeg sidecar is currently Windows-only");
  }
  if (existsSync(dest) && !force) {
    console.log(`fetch-ffmpeg: already present at ${dest} (use --force to re-download)`);
    return;
  }

  mkdirSync(cacheDir, { recursive: true });
  if (!existsSync(archivePath) || force) {
    await download(FFMPEG.url, archivePath);
  }

  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  // Windows' built-in bsdtar can read .zip and .7z; extract only bin/ffmpeg.exe.
  run("tar.exe", ["-xf", archivePath, "-C", extractDir, "*/bin/ffmpeg.exe"]);
  const extracted = findFileRecursive(extractDir, "ffmpeg.exe");
  if (!extracted || !existsSync(extracted)) fail("ffmpeg.exe missing from archive");

  mkdirSync(binDir, { recursive: true });
  const staging = `${dest}.part`;
  writeFileSync(staging, readFileSync(extracted));
  if (statSync(staging).size !== statSync(extracted).size) fail("copied ffmpeg.exe size mismatch");
  renameSync(staging, dest);

  const version = run(dest, ["-version"]).stdout.split(/\r?\n/)[0];
  console.log(`fetch-ffmpeg: installed ${dest}`);
  console.log(`fetch-ffmpeg: ${version}`);
}

main().catch((error) => fail(error?.stack || String(error)));

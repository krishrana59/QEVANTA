import { copyFile, readdir } from "node:fs/promises";
import path from "node:path";

// Next's Windows exporter can leave RSC segment separators as directories.
// The client router requests the same segment path as a dot-separated filename.
async function normalizeSegments(directory, segmentRoot) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "_next") continue;
      const root = segmentRoot ?? (entry.name.startsWith("__next.") ? directory : undefined);
      await normalizeSegments(file, root);
    } else if (segmentRoot && entry.name.endsWith(".txt")) {
      const filename = path.relative(segmentRoot, file).split(path.sep).join(".");
      await copyFile(file, path.join(segmentRoot, filename));
    }
  }
}

if (process.platform === "win32") await normalizeSegments(path.resolve("out"));


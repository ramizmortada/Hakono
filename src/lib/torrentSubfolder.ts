export function sanitizeSubfolderName(name: string): string {
  return name.replace(/[<>:"/\\|?*]+/g, "").trim();
}

export function hasTopLevelFolder(paths: string[]): boolean {
  if (paths.length === 0) return false;
  let root: string | null = null;
  for (const p of paths) {
    const parts = p.split(/[\\/]/).filter(Boolean);
    if (parts.length < 2) return false;
    if (root === null) {
      root = parts[0].toLowerCase();
    } else if (parts[0].toLowerCase() !== root) {
      return false;
    }
  }
  return root !== null;
}

export function endsWithSubfolder(savePath: string, subfolder: string): boolean {
  const trimmed = savePath.trim().replace(/[\\/]+$/, "");
  if (!trimmed || !subfolder) return false;
  const parts = trimmed.split(/[\\/]/);
  return (parts[parts.length - 1] ?? "").toLowerCase() === subfolder.toLowerCase();
}

export function appendSubfolder(savePath: string, subfolder: string): string {
  const trimmed = savePath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return subfolder;
  const sep = trimmed.includes("\\") ? "\\" : "/";
  return `${trimmed}${sep}${subfolder}`;
}

export function stripSubfolder(savePath: string, subfolder: string): string {
  const trimmed = savePath.trim().replace(/[\\/]+$/, "");
  if (!endsWithSubfolder(trimmed, subfolder)) return savePath;
  const sep = trimmed.includes("\\") ? "\\" : "/";
  const parts = trimmed.split(/[\\/]/);
  parts.pop();
  return parts.join(sep);
}

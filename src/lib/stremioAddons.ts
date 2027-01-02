import type { StremioAddonConfig } from "@/types";

/** Moves an add-on by `delta` positions (-1 up, +1 down). Out-of-range moves are no-ops. */
export function moveAddon(
  addons: readonly StremioAddonConfig[],
  index: number,
  delta: number,
): StremioAddonConfig[] {
  const target = index + delta;
  if (index < 0 || index >= addons.length || target < 0 || target >= addons.length) {
    return [...addons];
  }
  const next = [...addons];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}

export type ReplaceAddonResult =
  | { ok: true; list: StremioAddonConfig[] }
  | { ok: false; error: string };

/**
 * Replaces the add-on at `oldUrl` with a freshly validated config, keeping the
 * original array position and `enabled` flag. Rejects URLs that collide with
 * another add-on.
 */
export function replaceAddonUrl(
  addons: readonly StremioAddonConfig[],
  oldUrl: string,
  next: StremioAddonConfig,
): ReplaceAddonResult {
  const index = addons.findIndex((a) => a.manifest_url === oldUrl);
  if (index < 0) {
    return { ok: false, error: "Add-on no longer exists" };
  }
  if (addons.some((a, i) => i !== index && a.manifest_url === next.manifest_url)) {
    return { ok: false, error: "That add-on URL is already in the list" };
  }
  const list = [...addons];
  list[index] = { ...next, enabled: addons[index].enabled };
  return { ok: true, list };
}

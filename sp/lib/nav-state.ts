import type { AppMode } from "./app-mode";

export interface NavMatchOptions {
  matchPrefix?: boolean;
}

/**
 * Normalize a route path for navigation matching:
 * - strips query strings (`?...`) and hash fragments (`#...`)
 * - ensures a leading slash
 * - collapses duplicate slashes
 * - strips trailing slashes while preserving `"/"`
 */
export function normalizeNavPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const queryIdx = trimmed.indexOf("?");
  const withoutQuery = queryIdx >= 0 ? trimmed.slice(0, queryIdx) : trimmed;
  const hashIdx = withoutQuery.indexOf("#");
  const withoutHash = hashIdx >= 0 ? withoutQuery.slice(0, hashIdx) : withoutQuery;

  if (withoutHash === "" || withoutHash === "/") {
    return "/";
  }

  const withLeading = withoutHash.startsWith("/") ? withoutHash : `/${withoutHash}`;
  const collapsed = withLeading.replace(/\/{2,}/g, "/");
  const withoutTrailing = collapsed.replace(/\/+$/, "");

  return withoutTrailing === "" ? "/" : withoutTrailing;
}

/**
 * Determine whether `targetPath` matches `currentPath`.
 * Exact matching is used by default; when `matchPrefix` is true, non-root
 * targets also match nested sub-routes on a `/` segment boundary.
 */
export function isNavPathActive(
  currentPath: string,
  targetPath: string,
  options?: NavMatchOptions,
): boolean {
  const current = normalizeNavPath(currentPath);
  const target = normalizeNavPath(targetPath);

  if (current === target) {
    return true;
  }

  if (options && options.matchPrefix && target !== "/") {
    return current.startsWith(`${target}/`);
  }

  return false;
}

/**
 * Determine whether a primary/mobile shell navigation link is active for the
 * given route and application mode (`platform` vs `congregation`).
 *
 * - In `platform` mode, `/workspace` prefix-matches all `/workspace/*` routes.
 * - In `congregation` mode, every link uses exact-path matching so `Workspace`,
 *   `Schedule`, and `Devices` are highlighted independently.
 */
export function isShellNavItemActive(
  currentPath: string,
  targetPath: string,
  mode: AppMode,
): boolean {
  const normalizedTarget = normalizeNavPath(targetPath);
  const matchPrefix = mode === "platform" && normalizedTarget === "/workspace";
  return isNavPathActive(currentPath, normalizedTarget, { matchPrefix });
}

export function ariaCurrentPage(active: boolean): "page" | undefined {
  return active ? "page" : undefined;
}

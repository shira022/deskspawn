/** Normalize retired browser-demo URLs to the static site root. */
export function legacyRedirect(pathname: string, search: string): string | null {
  if (pathname === "/app" || pathname.startsWith("/app/")) return "/";

  const params = new URLSearchParams(search);
  if (params.get("page") === "app") return "/";

  return null;
}

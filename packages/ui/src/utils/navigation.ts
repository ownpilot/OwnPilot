/** Match a page and its descendants without matching similarly named pages. */
export function isNavigationActive(pathname: string, target: string): boolean {
  return pathname === target || (target !== '/' && pathname.startsWith(`${target}/`));
}

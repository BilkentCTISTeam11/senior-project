import type { RouteObject } from 'react-router';

/**
 * A flat, readable outline of a route tree (tests only): one line per route, indented by depth, with its path (or
 * `(index)` / `(layout)`) and its `handle` when it has one. Order is kept, so two trees with the same outline match the
 * same URLs in the same way.
 */
export function routeOutline(routes: readonly RouteObject[], depth = 0): string[] {
  return routes.flatMap((route) => {
    const label = route.index ? '(index)' : (route.path ?? '(layout)');
    const handle = route.handle === undefined ? '' : ` ${JSON.stringify(route.handle)}`;
    const line = `${'  '.repeat(depth)}${label}${handle}`;
    return [line, ...routeOutline(route.children ?? [], depth + 1)];
  });
}

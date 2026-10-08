/** System links cannot supply privileged panel entry/query parameters. Internal router.push is unaffected. */
export function redirectPanelSystemPath(path: string): string {
  const relative = path.split(/[?#]/)[0]!.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  // keyif://vendor-panel, universal links, Expo dev-client /--/ links, and relative system paths.
  const match = /(?:^|\/)(vendor-panel|admin-panel)(?=[/?#]|$)/.exec(relative);
  if (!match) return path;
  const role = match[1] === 'vendor-panel' ? 'vendor' : 'admin';
  return `/${role}-panel?path=%2F${role}`;
}

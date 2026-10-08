import { redirectPanelSystemPath } from '../panel/externalLinks';

export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  return redirectPanelSystemPath(path);
}

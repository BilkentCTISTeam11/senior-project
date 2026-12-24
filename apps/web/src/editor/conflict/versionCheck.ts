/**
 * GENEL-15: lets a panel that was refused with VERSION_CONFLICT (an AI request, a door product) ask the open editor to look at the
 * current version: the editor then loads it or shows the conflict notice. False when no editor listens.
 */
let listener: (() => void) | null = null;

export function listenVersionCheck(check: () => void): () => void {
  listener = check;
  return () => {
    if (listener === check) listener = null;
  };
}

export function checkDesignVersion(): boolean {
  listener?.();
  return listener !== null;
}

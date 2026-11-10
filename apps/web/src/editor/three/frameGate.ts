export type Frameloop = 'always' | 'demand' | 'never';

export interface FrameGateIo {
  getLoop(): Frameloop;
  setLoop(loop: Frameloop): void;
  /** Ask for a frame after the loop is restored. */
  resume(): void;
}

export interface FrameGate {
  /** Pauses the render loop until `task` settles (or `forceMs` passes); overlapping pauses count, the loop saved at the FIRST one is restored at the last. */
  pause(task: Promise<unknown>): void;
  /** The viewport is gone: nothing is touched any more. */
  dispose(): void;
  /** Undoes `dispose`: React StrictMode (and Offscreen) runs effect cleanups and then the effects again on the same instance. */
  revive(): void;
  readonly pending: number;
}

/**
 * CV2-20 20b review M1: the render loop is paused while `compileAsync` builds the programs of newly mounted cookie maps. Two warm-ups can
 * overlap (the number of maps changes twice), a promise can hang, and the viewport can unmount in between, so the loop must never be left
 * at 'never': a counter, the loop saved at the first pause (never the 'never' a second pause would read), a forced resume after `forceMs`,
 * and no calls after `dispose`.
 */
export function createFrameGate(io: FrameGateIo, forceMs = 5000): FrameGate {
  let pending = 0;
  let saved: Frameloop | null = null;
  let disposed = false;
  return {
    pause(task) {
      if (disposed) return;
      if (pending === 0) saved = io.getLoop();
      pending += 1;
      io.setLoop('never');
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (disposed) return;
        pending -= 1;
        if (pending === 0) {
          io.setLoop(saved ?? 'always');
          saved = null;
          io.resume();
        }
      };
      const timer = setTimeout(finish, forceMs);
      task.then(finish, finish);
    },
    dispose() {
      disposed = true;
    },
    revive() {
      disposed = false;
    },
    get pending() {
      return pending;
    },
  };
}

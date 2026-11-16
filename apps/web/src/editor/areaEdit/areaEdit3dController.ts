import { Raycaster, Vector3, type Camera } from 'three';
import type { Vec2 } from '@keyif/scene-schema';
import { useAreaEdit } from '../areaEdit.store';
import { trackPointer } from '../three/handleDrag';
import { isMultiTouchGesture, onSecondFinger } from '../three/touchGesture';
import { isTooFlat, metresPerPxAt, pointerOnPlane } from './areaEdit3d';
import type { HandleDragSession, HandleSource, SourceHandle } from './handleSource';

/** A press this short (screen px) that never moves is a tap: nothing is edited and nothing is committed. */
const TAP_PX = 5;

/** The part of a R3F pointer event the controller reads (kept narrow so tests need no R3F). */
export interface PressEvent {
  pointerId: number;
  button: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  target: Element | null;
  stopPropagation: () => void;
}

export interface GestureDeps {
  source: HandleSource;
  camera: () => Camera;
  rect: () => { left: number; top: number; width: number; height: number };
  raycaster?: Raycaster;
  frame?: (cb: () => void) => number;
  unframe?: (id: number) => void;
  /** The orbit controls: a press turns them off AT ONCE (R3F's stopPropagation does not stop the native pointerdown they listen to). */
  controls?: () => { enabled: boolean } | null | undefined;
}

interface Run {
  pointerId: number;
  session: HandleDragSession;
  target: Element | null;
  start: { x: number; y: number };
  last: { x: number; y: number };
  moved: boolean;
  raf: number | null;
  queued: boolean;
  detach: () => void;
}

const defaultFrame = (cb: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), 0));
const defaultUnframe = (id: number) => {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
};

/**
 * LV-8b step 4 (spec §1.1, §3): the pointer model of the 3D handles, free of React and R3F.
 *
 *  - A press on a handle's disc starts a drag through the `HandleSource`; a press anywhere else never reaches here, so the
 *    orbit controls keep it. The orbit is disabled by CameraRig's own condition while `areaEdit.store.gesture` is set, i.e. only
 *    while a handle gesture is active.
 *  - The pointer is tracked at the WINDOW level (`trackPointer`, like the height handle): a DOM element appearing under the finger
 *    mid-press cannot steal the drag. Moves are coalesced to one per animation frame; each one maps the pointer ray onto the
 *    zone's horizontal plane and asks the source for the lightweight preview. Nothing is extruded or validated per move.
 *  - Release commits once (`source` runs the 8a validators once and one history entry); a second finger, Esc, a lost pointer
 *    or a gesture cancelled in the store (CameraRig hand-over) revert with no history entry.
 *  - A camera flatter than 75 deg from vertical refuses the press (the handle plane is ill-conditioned there): the press is NOT
 *    consumed, so it orbits as usual.
 */
export class HandleGestures {
  private run: Run | null = null;
  private readonly raycaster: Raycaster;
  private readonly offs: (() => void)[] = [];
  private readonly scratch = new Vector3();

  constructor(private readonly deps: GestureDeps) {
    this.raycaster = deps.raycaster ?? new Raycaster();
  }

  /**
   * Arms the window listeners (second finger, Esc, blur) and the store subscription. Called from an effect, never from a
   * constructor or `useMemo`: StrictMode double-invokes those and would leak or lose listeners. Idempotent; `dispose` then
   * `start` re-arms.
   */
  start(): void {
    if (this.offs.length > 0) return;
    // A second finger cancels (also reachable through the store: CameraRig's hand-over cancels the store gesture).
    this.offs.push(onSecondFinger(() => this.cancel()));
    this.offs.push(
      useAreaEdit.subscribe((s) => {
        if (this.run && s.gesture?.key !== this.run.session.key) this.teardown();
      }),
    );
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.run) this.cancel();
    };
    const blur = () => this.cancel();
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', blur);
    this.offs.push(() => {
      window.removeEventListener('keydown', esc);
      window.removeEventListener('blur', blur);
    });
  }

  get active(): boolean {
    return this.run !== null;
  }

  /** A press on handle `h`. Returns whether the gesture started (and the event was consumed). */
  press(h: SourceHandle, e: PressEvent): boolean {
    if (e.button !== 0 || this.run) return false;
    // A second finger never starts a drag (it belongs to the pinch), even when it lands on another handle.
    if (e.pointerType === 'touch' && isMultiTouchGesture()) return false;
    if (isTooFlat(this.deps.camera())) return false;
    const session = this.deps.source.begin(h);
    if (!session) return false;
    e.stopPropagation();
    try {
      e.target?.setPointerCapture?.(e.pointerId);
    } catch {
      /* a synthetic pointer cannot be captured: the window-level tracker still follows it */
    }
    const run: Run = {
      pointerId: e.pointerId,
      session,
      target: e.target,
      start: { x: e.clientX, y: e.clientY },
      last: { x: e.clientX, y: e.clientY },
      moved: false,
      raf: null,
      queued: false,
      detach: () => undefined,
    };
    this.run = run;
    // The orbit must not see this press: turn the controls off now, before any React commit (CameraRig's prop keeps it off after).
    const controls = this.deps.controls?.();
    if (controls) controls.enabled = false;
    run.detach = trackPointer(e.pointerId, {
      onMove: (ev) => this.move(run, ev),
      onEnd: (ev) => this.end(run, ev),
    });
    return true;
  }

  /** Back to where the gesture began: no history entry, no notice. */
  cancel(): void {
    const run = this.run;
    if (!run) return;
    this.teardown();
    run.session.cancel();
  }

  dispose(): void {
    this.cancel();
    for (const off of this.offs.splice(0)) off();
  }

  private options(run: Run, p: Vec2) {
    const s = useAreaEdit.getState();
    const world = this.scratch.set(p[0], run.session.elevation, p[1]);
    return { snap: s.snapOn, metresPerPx: metresPerPxAt(this.deps.camera(), world, this.deps.rect().height) };
  }

  private plane(run: Run, x: number, y: number): Vec2 | null {
    return pointerOnPlane(this.raycaster, this.deps.camera(), this.deps.rect(), x, y, run.session.elevation);
  }

  private move(run: Run, ev: PointerEvent): void {
    if (this.run !== run) return;
    run.last = { x: ev.clientX, y: ev.clientY };
    if (!run.moved && Math.hypot(ev.clientX - run.start.x, ev.clientY - run.start.y) > TAP_PX) run.moved = true;
    if (run.moved && !run.queued) {
      run.queued = true;
      run.raf = (this.deps.frame ?? defaultFrame)(() => {
        run.raf = null;
        run.queued = false;
        if (this.run !== run) return;
        const p = this.plane(run, run.last.x, run.last.y);
        if (p) run.session.move(p, this.options(run, p));
      });
    }
  }

  private end(run: Run, ev: PointerEvent): void {
    if (this.run !== run) return;
    this.teardown();
    // pointercancel (the system took the touch) and a tap are not commits.
    if (ev.type === 'pointercancel' || !run.moved) {
      run.session.cancel();
      return;
    }
    const p = this.plane(run, ev.clientX, ev.clientY);
    if (!p) {
      run.session.cancel();
      return;
    }
    run.session.release(p, this.options(run, p));
  }

  /** Stops following the pointer (listeners, capture, a queued frame); the session is finished by the caller. */
  private teardown(): void {
    const run = this.run;
    if (!run) return;
    this.run = null;
    run.detach();
    if (run.raf !== null) (this.deps.unframe ?? defaultUnframe)(run.raf);
    try {
      run.target?.releasePointerCapture?.(run.pointerId);
    } catch {
      /* already released */
    }
  }
}

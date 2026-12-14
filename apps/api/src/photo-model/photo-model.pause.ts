import { Injectable } from '@nestjs/common';

/**
 * In-memory pauses of this process, as the judge keeps its own (spec D1): set by the runner, read by the runner, the start
 * route, the round routes and (review of part 9, minor 11) the photo-set seam. Provided once, by `PhotoModelModule`.
 */
@Injectable()
export class PhotoModelPause {
  private claims = 0;
  private starts = 0;
  private detailedStarts = 0;
  /** No claim before this time (epoch ms): a configuration fault of the provider. */
  get claimsPausedUntil(): number { return this.claims; }
  /** No new run or round before this time (epoch ms): Blender is unavailable, or a configuration fault. */
  get startsPausedUntil(): number { return this.starts; }
  pauseStarts(ms: number): void { this.starts = Math.max(this.starts, Date.now() + ms); }
  /**
   * OC-17 (spec §4, §5.7): no new DETAILED run or round before this time (epoch ms): the sculpt sandbox is unavailable
   * (a worker's `SCULPT_UNAVAILABLE`). FAST starts are not paused by it; a pause of all starts pauses DETAILED too.
   */
  get detailedStartsPausedUntil(): number { return Math.max(this.detailedStarts, this.starts); }
  pauseDetailedStarts(ms: number): void { this.detailedStarts = Math.max(this.detailedStarts, Date.now() + ms); }
  pauseClaims(ms: number): void {
    this.claims = Math.max(this.claims, Date.now() + ms);
    this.pauseStarts(ms);
  }
}

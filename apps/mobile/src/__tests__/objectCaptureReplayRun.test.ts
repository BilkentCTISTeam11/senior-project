/**
 * OC-12 §23 replay gate: runs the replay of a real capture (read by path, never committed) through jest, which loads the phone's
 * TS the way the app does. Skipped unless both paths are set:
 *   OC12_REPLAY_CAPTURE=<capture folder> OC12_REPLAY_DIAGNOSTICS=<diagnostics jsonl> [OC12_REPLAY_TAG=<name>] \
 *     npx jest objectCaptureReplayRun
 * Writes only under <repo>/oc12-experiments-out/replay/<capture id>/ (git-ignored). No network, no paid call.
 */
import { main } from '../../scripts/replay-capture';

const capture = process.env.OC12_REPLAY_CAPTURE;
const diagnostics = process.env.OC12_REPLAY_DIAGNOSTICS;
const tag = process.env.OC12_REPLAY_TAG;

(capture && diagnostics ? it : it.skip)('replays a real capture by path (OC12_REPLAY_CAPTURE, OC12_REPLAY_DIAGNOSTICS)', async () => {
  await main(['--capture', capture!, '--diagnostics', diagnostics!, ...(tag ? ['--tag', tag] : [])]);
}, 600_000);

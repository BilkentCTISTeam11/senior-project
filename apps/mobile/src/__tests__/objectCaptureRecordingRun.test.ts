/**
 * OC-12 P2.5: replays one recorder folder (copied off the phone, read by path, never committed) through jest. Skipped unless
 * OC12_REPLAY_RECORDING is set:
 *   OC12_REPLAY_RECORDING=<ProductDepthRecordings/<owner>/<capture id> folder> [OC12_REPLAY_TEMPLATE=<template id>] \
 *     [OC12_REPLAY_OUT=<dir in the checkout>] TMPDIR=$PWD/ios/build-oc12/host-tmp/ \
 *     npx jest objectCaptureRecordingRun --cacheDirectory=ios/build-oc12/host-tmp/jest-cache
 * No network, no paid call; writes only `report.json` under OC12_REPLAY_OUT when it is set.
 */
import { main } from '../../scripts/replay-recording';

const recording = process.env.OC12_REPLAY_RECORDING;
const template = process.env.OC12_REPLAY_TEMPLATE;
const out = process.env.OC12_REPLAY_OUT;

(recording ? it : it.skip)('replays a recording by path (OC12_REPLAY_RECORDING)', async () => {
  await main(['--recording', recording!, ...(template ? ['--template', template] : []), ...(out ? ['--out', out] : [])]);
}, 600_000);

import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';

/**
 * S7-02 (Işık-2): Strict IES LM-63-1995/2002/2019 text validator aligned with three.js 0.186.1 `IESLoader.js`.
 * Prevents corrupt, binary, HTML, truncated, or DoS-sized uploads from reaching client WebGPU bakers.
 */

export const MAX_IES_BYTES = 512 * 1024;
export const MAX_IES_ANGLE_COUNT = 721; // e.g., 0.25° resolution over 180° or 0.5° over 360°
export const MAX_IES_TILT_PAIRS = 180;
export const MAX_IES_SOURCE_URL_LEN = 500;
export const MAX_IES_LICENCE_TERMS_LEN = 1000;

export interface ValidatedIes {
  sha256: string;
  nVertical: number;
  nHorizontal: number;
  lumensPerLamp: number;
}

function fail(reason: string): never {
  throw new BadRequestException({ code: 'IES_INVALID', field: 'file', message: reason });
}

export function validateIesFile(buffer: Buffer | undefined): ValidatedIes {
  if (!buffer || buffer.length === 0) fail('An .ies file is required.');
  if (buffer.length > MAX_IES_BYTES) fail(`IES file exceeds the ${MAX_IES_BYTES} byte limit.`);

  // Reject binary/NUL bytes
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0) fail('IES file must be plain text (binary data rejected).');
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    fail('IES file must be valid UTF-8 text.');
  }

  const lines = text.split(/\r\n|\r|\n/);
  const tiltIndex = lines.findIndex((line) => line.trim().toUpperCase().startsWith('TILT='));
  if (tiltIndex < 0) fail('IES file is missing a TILT= header.');

  const tiltValue = lines[tiltIndex]!.trim().slice('TILT='.length).trim().toUpperCase();
  if (tiltValue !== 'NONE' && tiltValue !== 'INCLUDE') {
    fail('External TILT=<filename> references are not supported; use TILT=NONE or TILT=INCLUDE.');
  }

  // Collect numeric tokens after the TILT= line
  const tokens: number[] = [];
  for (let i = tiltIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[\s,]+/);
    for (const part of parts) {
      if (!part) continue;
      const num = Number(part);
      if (!Number.isFinite(num)) fail(`Invalid numeric token "${part}" in IES photometric data.`);
      tokens.push(num);
    }
  }

  let cursor = 0;
  const take = (label: string): number => {
    if (cursor >= tokens.length) fail(`Unexpected end of IES file while reading ${label}.`);
    return tokens[cursor++]!;
  };

  if (tiltValue === 'INCLUDE') {
    const geom = take('lamp-to-luminaire geometry');
    if (!Number.isInteger(geom) || geom < 1 || geom > 3) {
      fail('Invalid TILT=INCLUDE lamp-to-luminaire geometry.');
    }
    const nPairs = take('TILT angle pair count');
    if (!Number.isInteger(nPairs) || nPairs < 1 || nPairs > MAX_IES_TILT_PAIRS) {
      fail(`TILT=INCLUDE pair count must be an integer between 1 and ${MAX_IES_TILT_PAIRS}.`);
    }
    for (let i = 0; i < nPairs; i++) {
      const a = take('TILT angle');
      if (a < 0 || a > 180) fail('TILT=INCLUDE angle out of [0, 180] range.');
    }
    for (let i = 0; i < nPairs; i++) {
      const m = take('TILT multiplier');
      if (m < 0) fail('TILT=INCLUDE multiplier must be non-negative.');
    }
  }

  // 10-number photometric header (LM-63):
  // nLamps, lumensPerLamp, multiplier, nVertical, nHorizontal, photometricType, unitsType, width, length, height
  const nLamps = take('number of lamps');
  const lumensPerLamp = take('lumens per lamp');
  const multiplier = take('candela multiplier');
  const nVertical = take('vertical angle count');
  const nHorizontal = take('horizontal angle count');
  const photometricType = take('photometric type');
  const unitsType = take('units type');
  take('width');
  take('length');
  take('height');

  // 3 lamp factor numbers (LM-63): ballFactor, blpFactor, inputWatts
  take('ballast factor');
  take('ballast-lamp photometric factor');
  take('input watts');

  if (!Number.isInteger(nLamps) || nLamps < 1) fail('Number of lamps must be a positive integer.');
  if (multiplier <= 0) fail('Candela multiplier must be positive.');
  if (!Number.isInteger(nVertical) || nVertical < 1 || nVertical > MAX_IES_ANGLE_COUNT) {
    fail(`Vertical angle count must be an integer between 1 and ${MAX_IES_ANGLE_COUNT}.`);
  }
  if (!Number.isInteger(nHorizontal) || nHorizontal < 1 || nHorizontal > MAX_IES_ANGLE_COUNT) {
    fail(`Horizontal angle count must be an integer between 1 and ${MAX_IES_ANGLE_COUNT}.`);
  }
  if (!Number.isInteger(photometricType) || photometricType < 1 || photometricType > 3) {
    fail('Photometric type must be 1, 2, or 3.');
  }
  if (!Number.isInteger(unitsType) || (unitsType !== 1 && unitsType !== 2)) {
    fail('Units type must be 1 (feet) or 2 (metres).');
  }

  const needed = nVertical + nHorizontal + nVertical * nHorizontal;
  if (tokens.length - cursor < needed) {
    fail(`IES file is truncated: expected at least ${needed} angle/candela values, got ${tokens.length - cursor}.`);
  }

  for (let i = 0; i < nVertical; i++) {
    const v = take('vertical angle');
    if (v < 0 || v > 180) fail(`Vertical angle ${v} out of [0, 180] range.`);
  }
  for (let i = 0; i < nHorizontal; i++) {
    const h = take('horizontal angle');
    if (h < 0 || h > 360) fail(`Horizontal angle ${h} out of [0, 360] range.`);
  }
  const candelaCount = nVertical * nHorizontal;
  for (let i = 0; i < candelaCount; i++) {
    const cd = take('candela value');
    if (cd < 0) fail('Candela values must be non-negative.');
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return { sha256, nVertical, nHorizontal, lumensPerLamp };
}

export function validateIesMetadata(input: { sourceUrl?: unknown; licenceTerms?: unknown }): {
  sourceUrl: string;
  licenceTerms: string;
} {
  const rawUrl = typeof input.sourceUrl === 'string' ? input.sourceUrl.trim() : '';
  if (!rawUrl || rawUrl.length > MAX_IES_SOURCE_URL_LEN) {
    throw new BadRequestException({
      code: 'IES_METADATA_INVALID',
      field: 'sourceUrl',
      message: `A valid http(s) source URL (1..${MAX_IES_SOURCE_URL_LEN} chars) is required.`,
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestException({
      code: 'IES_METADATA_INVALID',
      field: 'sourceUrl',
      message: 'sourceUrl must be a valid http(s) URL.',
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException({
      code: 'IES_METADATA_INVALID',
      field: 'sourceUrl',
      message: 'sourceUrl must use http:// or https://.',
    });
  }

  const terms = typeof input.licenceTerms === 'string' ? input.licenceTerms.trim() : '';
  if (!terms || terms.length > MAX_IES_LICENCE_TERMS_LEN) {
    throw new BadRequestException({
      code: 'IES_METADATA_INVALID',
      field: 'licenceTerms',
      message: `Manufacturer licence terms (1..${MAX_IES_LICENCE_TERMS_LEN} chars) are required.`,
    });
  }
  return { sourceUrl: parsed.toString(), licenceTerms: terms };
}

export function sanitiseIesFilename(originalname: string | undefined): string {
  const base = (originalname ?? 'profile.ies').split(/[\\/]/).pop() ?? 'profile.ies';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!cleaned) return 'profile.ies';
  return cleaned.toLowerCase().endsWith('.ies') ? cleaned : `${cleaned}.ies`;
}

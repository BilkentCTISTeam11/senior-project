// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { bootstrapEmbed } from './bootstrap';
import { allowedParentOrigin, isEmbedded, parentOriginsFor, resetEmbedForTests, trustedIframeEmbed } from './host';

afterEach(() => {
  delete window.ReactNativeWebView;
  window.history.replaceState(null, '', '/');
  resetEmbedForTests();
  useAuthStore.getState().clear();
});

describe('embed trust boundary', () => {
  it('does not let a top-level query parameter clear the public web session', () => {
    window.history.replaceState(null, '', '/editor/design?host=app-web');
    useAuthStore.getState().setTokens({ accessToken: 'existing-web-token' });
    expect(isEmbedded()).toBe(false);
    bootstrapEmbed();
    expect(useAuthStore.getState().accessToken).toBe('existing-web-token');
  });

  it('requires both a real frame and an allowed parent for the iframe host', () => {
    expect(trustedIframeEmbed('app-web', false, 'http://localhost:8081')).toBe(false);
    expect(trustedIframeEmbed('app-web', true, null)).toBe(false);
    expect(trustedIframeEmbed(null, true, 'http://localhost:8081')).toBe(false);
    expect(trustedIframeEmbed('app-web', true, 'http://localhost:8081')).toBe(true);
    expect(allowedParentOrigin('http://evil.example', 'http://localhost:8081/rooms', ['http://localhost:8081']))
      .toBeNull();
    expect(allowedParentOrigin(undefined, 'http://localhost:8081/rooms', ['http://localhost:8081']))
      .toBe('http://localhost:8081');
  });

  it('keeps development parent origins out of production unless explicitly configured', () => {
    expect(parentOriginsFor(false, 'https://editor.example/editor/1', '')).toEqual([]);
    expect(parentOriginsFor(false, 'https://editor.example/editor/1', 'https://app.example,http://localhost:8081'))
      .toEqual(['https://app.example', 'http://localhost:8081']);
    expect(parentOriginsFor(false, 'https://editor.example/editor/1', 'https://app.example/path,not-a-url'))
      .toEqual([]);
    expect(parentOriginsFor(true, 'http://192.168.1.5:5173/editor/1', ''))
      .toEqual(['http://localhost:8081', 'http://192.168.1.5:8081']);
  });
});

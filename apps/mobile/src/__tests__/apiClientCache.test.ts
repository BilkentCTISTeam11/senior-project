import { fetchWithoutNativeCacheBuster } from '../api/nativeFetch';

it('removes React Native cache-buster query keys while retaining no-store semantics', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
  try {
    await fetchWithoutNativeCacheBuster(new Request('https://example.test/api/v1/products?page=1&_=123'));
    const sent = fetch.mock.calls[0]?.[0] as Request;
    expect(sent.url).toBe('https://example.test/api/v1/products?page=1');
    expect(sent.headers.get('Cache-Control')).toBe('no-store');
  } finally {
    fetch.mockRestore();
  }
});

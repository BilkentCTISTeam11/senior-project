import { fireEvent, render } from '@testing-library/react-native';
import { ApiError, type ThreadDetail } from '@keyif/api-client';
import { DesignSnapshotCard } from '../messaging/DesignSnapshotCard';
import { parseSnapshot, sendDesignInquiries, toggleVendor } from '../messaging/designs';
import { designSummary } from '../messaging/model';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../api/client', () => ({ client: {} }));
beforeEach(async () => { await i18n.changeLanguage('en'); });
it('sends sequentially, reports partial failures and retries only failed vendors', async () => {
  const open = jest.fn().mockResolvedValueOnce({ thread: { id: 'one' } }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ thread: { id: 'two' } });
  const progress = jest.fn();
  const results = await sendDesignInquiries(['a', 'b'], 'Question', 'design', [], open, progress);
  expect(results).toEqual([{ vendorId: 'a', threadId: 'one' }, { vendorId: 'b', failed: true }]);
  expect(progress.mock.calls[0]?.[0]).toEqual([{ vendorId: 'a', threadId: 'one' }]);
  expect(open.mock.calls).toEqual([[{ vendorId: 'a', body: 'Question', designId: 'design' }], [{ vendorId: 'b', body: 'Question', designId: 'design' }]]);
  const retried = await sendDesignInquiries(['a', 'b'], 'Question', 'design', results, open, progress);
  expect(open).toHaveBeenCalledTimes(3);
  expect(retried).toEqual([{ vendorId: 'a', threadId: 'one' }, { vendorId: 'b', threadId: 'two' }]);
});
it('marks a vendor skipped on a mid-loop 409 INQUIRY_DISABLED, never retries it, and continues with the rest (F15)', async () => {
  const refused = new ApiError(409, 'INQUIRY_DISABLED', 'off');
  const open = jest.fn().mockResolvedValueOnce({ thread: { id: 'one' } }).mockRejectedValueOnce(refused).mockResolvedValueOnce({ thread: { id: 'three' } });
  const results = await sendDesignInquiries(['a', 'b', 'c'], 'Question', 'design', [], open, jest.fn());
  expect(results).toEqual([{ vendorId: 'a', threadId: 'one' }, { vendorId: 'b', skipped: true, permanent: true }, { vendorId: 'c', threadId: 'three' }]);
  const again = await sendDesignInquiries(['a', 'b', 'c'], 'Question', 'design', results, open, jest.fn());
  expect(open).toHaveBeenCalledTimes(3);
  expect(again).toEqual(results);
});
it.each(['VENDOR_DISPLAY_ONLY', 'PRODUCT_DISPLAY_ONLY'])('S5: a mid-loop 409 %s is skipped like INQUIRY_DISABLED and never retried', async (code) => {
  const open = jest.fn().mockRejectedValueOnce(new ApiError(409, code, 'display')).mockResolvedValueOnce({ thread: { id: 'two' } });
  const results = await sendDesignInquiries(['abo', 'b'], 'Question', 'design', [], open, jest.fn());
  expect(results).toEqual([{ vendorId: 'abo', skipped: true, permanent: true }, { vendorId: 'b', threadId: 'two' }]);
});
it('waits for each vendor before starting the next', async () => {
  let resolve!: (detail: ThreadDetail) => void;
  const open = jest.fn().mockImplementationOnce(() => new Promise<ThreadDetail>((done) => { resolve = done; })).mockResolvedValue({ thread: { id: 'two' } });
  const sending = sendDesignInquiries(['a', 'b'], 'Question', 'design', [], open, jest.fn());
  expect(open).toHaveBeenCalledTimes(1);
  resolve({ thread: { id: 'one' } } as ThreadDetail);
  await sending;
  expect(open).toHaveBeenCalledTimes(2);
});
it('selects and deselects vendors without duplicates', () => {
  expect(toggleVendor(['a', 'b'], 'a')).toEqual(['b']);
  expect(toggleVendor(['b'], 'a')).toEqual(['b', 'a']);
  expect(toggleVendor(['b', 'a'], 'a')).toEqual(['b']);
});
it('highlights only the recipient store, expands snapshot products and preserves metadata', async () => {
  const summary = { total: 200, currency: 'TRY', roomName: 'Living room', version: 3, capturedAt: '2026-10-01T12:00:00Z', vendors: [
    { vendorId: 'a', companyName: 'Store A', itemCount: 1, subtotal: 100 }, { vendorId: 'b', companyName: 'Store B', itemCount: 1, subtotal: 100 },
  ], lines: [{ productId: 'chair', name: 'Chair', variantName: 'Oak', unitPrice: 100, vendorId: 'a' }] };
  const screen = await render(<DesignSnapshotCard design={{ id: 'd', name: 'Design', summary }} recipientVendorId="a" />);
  expect(screen.getByText('Your store')).toBeTruthy();
  expect(screen.getByRole('header').props.style.fontWeight).toBe('600');
  expect(screen.getByText('₺200 · 2 products')).toBeTruthy();
  expect(screen.queryByText(/Sent to Store/)).toBeNull();
  expect(screen.getByText(/Living room · v3 ·/)).toBeTruthy();
  expect(screen.getByTestId('snapshot-vendor-a').props.style.backgroundColor).not.toBe(screen.getByTestId('snapshot-vendor-b').props.style.backgroundColor);
  expect(screen.queryByText(/Chair · Oak/)).toBeNull();
  await fireEvent.press(screen.getByText('Show products'));
  expect(screen.getByText(/Chair · Oak/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Hide products'));
  expect(screen.queryByText(/Chair · Oak/)).toBeNull();
});

it.each(['', 'try', 'USDD', '$$$', 'US'])('rejects malformed currency %s before price formatting', async (currency) => {
  const summary = { total: 100, currency, vendors: [] };
  expect(parseSnapshot(summary)).toBeNull();
  expect(designSummary(summary)).toBeNull();
  const view = await render(<DesignSnapshotCard design={{ id: 'd', name: 'Bad currency', summary }} />);
  expect(view.getByText('Design summary is unavailable.')).toBeTruthy();
});
it('retains snapshot lines without optional vendor ids', () => {
  const line = { productId: 'chair', name: 'Chair', variantName: null, unitPrice: 100 };
  expect(parseSnapshot({ total: 100, currency: 'TRY', vendors: [], lines: [line] })?.lines).toEqual([line]);
});

it.each([400, 403, 404])('does not retry permanent send errors for HTTP %i', async (status) => {
  const open = jest.fn().mockRejectedValue(new ApiError(status, 'NOT_FOUND', 'Unavailable'));
  const results = await sendDesignInquiries(['a'], 'Question', 'design', [], open, jest.fn());
  expect(results).toEqual([{ vendorId: 'a', failed: true, permanent: true }]);
  await sendDesignInquiries(['a'], 'Question', 'design', results, open, jest.fn());
  expect(open).toHaveBeenCalledTimes(1);
});

it.each([0, 1, 2])('parses the optional otherVendorCount %i', (otherVendorCount) => {
  expect(parseSnapshot({ total: 100, currency: 'TRY', vendors: [], otherVendorCount })?.otherVendorCount).toBe(otherVendorCount);
});
it.each([undefined, null, '2', -1, 1.5, NaN, Infinity])('ignores absent or invalid otherVendorCount %s', (otherVendorCount) => {
  expect(parseSnapshot({ total: 100, currency: 'TRY', vendors: [], otherVendorCount })?.otherVendorCount).toBeUndefined();
});
it.each([
  ['en', 1, '+1 other vendor in this design'],
  ['en', 2, '+2 other vendors in this design'],
  ['tr', 1, 'Bu tasarımda +1 başka satıcı'],
  ['tr', 2, 'Bu tasarımda +2 başka satıcı'],
] as const)('renders the anonymous vendor count in %s for %i', async (language, count, label) => {
  await i18n.changeLanguage(language);
  const screen = await render(<DesignSnapshotCard design={{ id: 'd', name: 'Design', summary: { total: 100, currency: 'TRY', vendors: [], otherVendorCount: count } }} />);
  expect(screen.getByText(label)).toBeTruthy();
});
it.each([undefined, 0])('keeps old or single-vendor snapshot cards unchanged (%s)', async (otherVendorCount) => {
  const screen = await render(<DesignSnapshotCard design={{ id: 'd', name: 'Design', summary: { total: 100, currency: 'TRY', vendors: [], otherVendorCount } }} />);
  expect(screen.queryByText(/other vendors? in this design/)).toBeNull();
});


it('labels the vendor portion on the customer side', async () => {
  const summary = { total: 100, currency: 'TRY', vendors: [{ vendorId: 'a', companyName: 'Store A', itemCount: 1, subtotal: 100 }] };
  const screen = await render(<DesignSnapshotCard design={{ id: 'd', name: 'Bedroom', summary }} />);
  expect(screen.getByText('Design · Bedroom')).toBeTruthy();
  expect(screen.getByText('Sent to Store A')).toBeTruthy();
  expect(screen.getByText('₺100 · 1 product')).toBeTruthy();
});

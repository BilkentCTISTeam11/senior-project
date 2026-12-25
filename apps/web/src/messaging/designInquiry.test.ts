import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { partitionVendors, sendDesignInquiries } from './designInquiry';

const vendor = (vendorId: string, acceptsInquiries?: boolean) => ({
  vendorId,
  companyName: `Vendor ${vendorId}`,
  acceptsInquiries,
});
const disabled = () =>
  new ApiError({ statusCode: 409, code: 'INQUIRY_DISABLED', message: 'This vendor is not taking inquiries.' });

describe('design inquiry vendors (CV2-05g F15)', () => {
  it('skips vendors with inquiries off up front and treats a missing flag as accepting', () => {
    const { sendable, skipped } = partitionVendors([vendor('a', true), vendor('b', false), vendor('c')]);
    expect(sendable.map((v) => v.vendorId)).toEqual(['a', 'c']);
    expect(skipped.map((v) => v.vendorId)).toEqual(['b']);
  });

  it('opens a thread per vendor in order', async () => {
    const open = vi.fn(async (v: { vendorId: string }) => ({ thread: { id: `t-${v.vendorId}` } }));
    const result = await sendDesignInquiries([vendor('a'), vendor('b')], open);
    expect(result).toEqual({ threadIds: ['t-a', 't-b'], sent: [vendor('a'), vendor('b')], skipped: [], notFound: [], failed: [] });
  });

  it('marks a vendor skipped on a mid-loop 409 INQUIRY_DISABLED and continues with the rest', async () => {
    const open = vi.fn(async (v: { vendorId: string }) => {
      if (v.vendorId === 'b') throw disabled();
      return { thread: { id: `t-${v.vendorId}` } };
    });
    const result = await sendDesignInquiries([vendor('a'), vendor('b'), vendor('c')], open);
    expect(open).toHaveBeenCalledTimes(3);
    expect(result.threadIds).toEqual(['t-a', 't-c']);
    expect(result.skipped.map((v) => v.vendorId)).toEqual(['b']);
  });

  it('returns no thread when every vendor refuses', async () => {
    const all = await sendDesignInquiries([vendor('a'), vendor('b')], async () => {
      throw disabled();
    });
    expect(all.threadIds).toEqual([]);
    expect(all.skipped).toHaveLength(2);
    expect(all.failed).toEqual([]);
  });

  it('GENEL-24: any other error still stops the loop, and says which vendors have the message and which do not', async () => {
    const boom = new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' });
    const open = vi
      .fn()
      .mockResolvedValueOnce({ thread: { id: 't-a' } })
      .mockRejectedValueOnce(boom);
    const result = await sendDesignInquiries([vendor('a'), vendor('b'), vendor('c')], open);
    expect(open).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      threadIds: ['t-a'],
      sent: [vendor('a')],
      skipped: [],
      notFound: [],
      failed: [vendor('b'), vendor('c')],
      error: boom,
    });
  });

  it('GENEL-24: a vendor that is gone (closed or suspended, 404) does not stop the loop and is reported apart', async () => {
    const open = vi.fn(async (v: { vendorId: string }) => {
      if (v.vendorId === 'a') throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'Vendor not found.' });
      return { thread: { id: `t-${v.vendorId}` } };
    });
    const result = await sendDesignInquiries([vendor('a'), vendor('b')], open);
    expect(result.threadIds).toEqual(['t-b']);
    expect(result.skipped).toEqual([]);
    expect(result.notFound).toEqual([vendor('a')]);
  });

  it.each(['VENDOR_DISPLAY_ONLY', 'PRODUCT_DISPLAY_ONLY'])('S5: a mid-loop 409 %s skips that vendor like INQUIRY_DISABLED', async (code) => {
    const open = vi.fn(async (v: { vendorId: string }) => {
      if (v.vendorId === 'abo')
        throw new ApiError({ statusCode: 409, code, message: 'Display only.' });
      return { thread: { id: `t-${v.vendorId}` } };
    });
    const result = await sendDesignInquiries([vendor('abo'), vendor('b')], open);
    expect(result.threadIds).toEqual(['t-b']);
    expect(result.skipped.map((v) => v.vendorId)).toEqual(['abo']);
  });
});

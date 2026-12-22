import { expect, it, vi } from 'vitest';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { ensureBucket, prepareProxyImportBucket } from './ensure-bucket';
it('allows only public asset prefixes, including proxies', async () => {
  const send = vi.fn().mockResolvedValue({});
  await ensureBucket({ send } as unknown as S3Client, 'test');
  const command = send.mock.calls[1]![0] as PutBucketPolicyCommand;
  expect(command).toBeInstanceOf(PutBucketPolicyCommand);
  expect(JSON.parse(command.input.Policy!).Statement[0].Resource).toEqual([
    'arn:aws:s3:::test/products/*',
    'arn:aws:s3:::test/proxy-meshes/*',
    'arn:aws:s3:::test/light-profiles/*',
    'arn:aws:s3:::test/bakes/*',
    'arn:aws:s3:::test/gen/*',
    'arn:aws:s3:::test/presentations/*',
  ]);
});
it('import uses HeadBucket only in production, even with --ensure-bucket, and in dev by default', async () => {
  for (const options of [{ production: true }, { production: true, ensureBucket: true }, {}]) {
    const send = vi.fn().mockResolvedValue({});
    await prepareProxyImportBucket({ send } as unknown as S3Client, 'test', options);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBeInstanceOf(HeadBucketCommand);
    const missing = vi.fn().mockRejectedValue({ name: 'NoSuchBucket' });
    await expect(
      prepareProxyImportBucket({ send: missing } as unknown as S3Client, 'test', options),
    ).rejects.toThrow('provision it first');
    expect(missing).toHaveBeenCalledTimes(1);
  }
});
it('import changes dev bucket policy only with --ensure-bucket', async () => {
  const send = vi.fn().mockRejectedValueOnce({ name: 'NoSuchBucket' }).mockResolvedValue({});
  await prepareProxyImportBucket({ send } as unknown as S3Client, 'test', { ensureBucket: true });
  expect(send.mock.calls.map(([command]) => command.constructor)).toEqual([
    HeadBucketCommand,
    CreateBucketCommand,
    PutBucketPolicyCommand,
  ]);
});
it('creates only a missing bucket; refuses other head errors', async () => {
  const send = vi.fn().mockRejectedValueOnce({ name: 'NoSuchBucket' }).mockResolvedValue({});
  await ensureBucket({ send } as unknown as S3Client, 'test');
  expect(send.mock.calls[1]![0]).toBeInstanceOf(CreateBucketCommand);
  const denied = vi.fn().mockRejectedValue(new Error('denied'));
  await expect(ensureBucket({ send: denied } as unknown as S3Client, 'test')).rejects.toThrow(
    'denied',
  );
  expect(denied).toHaveBeenCalledTimes(1);
});

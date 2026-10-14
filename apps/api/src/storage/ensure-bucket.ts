import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  type S3Client,
} from '@aws-sdk/client-s3';

/** Public asset namespaces only; private account documents remain private. */
export async function ensureBucket(client: Pick<S3Client, 'send'>, bucket: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    const missing = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (
      missing.$metadata?.httpStatusCode !== 404 &&
      !['NotFound', 'NoSuchBucket'].includes(missing.name ?? '')
    )
      throw error;
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
  await client.send(
    new PutBucketPolicyCommand({
      Bucket: bucket,
      Policy: JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Sid: 'SeedAssetsPublicRead',
            Effect: 'Allow',
            Principal: '*',
            Action: ['s3:GetObject'],
            Resource: [
              `arn:aws:s3:::${bucket}/products/*`,
              `arn:aws:s3:::${bucket}/proxy-meshes/*`,
            ],
          },
        ],
      }),
    }),
  );
}

/** R2 and existing production policies are owner-managed. Only an explicit dev flag may mutate them. */
export async function prepareProxyImportBucket(
  client: Pick<S3Client, 'send'>,
  bucket: string,
  options: { production?: boolean; ensureBucket?: boolean },
): Promise<void> {
  if (!options.production && options.ensureBucket) return ensureBucket(client, bucket);
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    throw new Error(
      `Bucket "${bucket}" is missing or inaccessible; provision it first (dev may use --ensure-bucket).`,
      { cause: error },
    );
  }
}

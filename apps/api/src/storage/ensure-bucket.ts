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
  // R2 has no bucket policies; public reads come from the bucket's custom domain instead
  // (docs/ops/deploy-ai-server.md).
  try {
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
                `arn:aws:s3:::${bucket}/light-profiles/*`,
                `arn:aws:s3:::${bucket}/bakes/*`,
                // M9-1c trial: generated captured-object models under unguessable gen/<room>/<uuid>.glb keys.
                `arn:aws:s3:::${bucket}/gen/*`,
                // PRO-V1-5: client presentation renders and plan sheets under unguessable presentations/<tag>/<tag>/<uuid>/ keys.
                `arn:aws:s3:::${bucket}/presentations/*`,
              ],
            },
          ],
        }),
      }),
    );
  } catch (error) {
    const unsupported = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (unsupported.$metadata?.httpStatusCode !== 501 && unsupported.name !== 'NotImplemented')
      throw error;
    console.log(
      `storage: bucket policies unsupported, ${bucket} must be made public by the provider`,
    );
  }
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

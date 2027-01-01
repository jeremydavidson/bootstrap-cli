/**
 * Default AWS region for new SES, S3, and infrastructure configuration.
 */
export const DEFAULT_AWS_REGION = "us-west-2"

/**
 * AWS region required by CloudFront-scoped control plane APIs.
 */
export const AWS_US_EAST_1 = "us-east-1"

/**
 * Default Turso primary location on AWS.
 */
export const DEFAULT_TURSO_AWS_LOCATION = "aws-us-west-2"

/**
 * AWS services whose APIs must be called in us-east-1.
 */
export const US_EAST_1_REQUIRED_SERVICES = [
  "acm-cloudfront",
  "cloudfront",
  "cloudfront-functions",
  "lambda-edge",
  "waf-cloudfront",
] as const

/**
 * One AWS service that cannot use the default regional endpoint.
 */
export type UsEast1RequiredService = (typeof US_EAST_1_REQUIRED_SERVICES)[number]

/**
 * Returns the region that must be used for a CloudFront-scoped AWS service.
 *
 * @param _service - Service that requires the us-east-1 control plane.
 * @returns Always `us-east-1`.
 */
export function awsRegionForGlobalEdge(_service: UsEast1RequiredService): typeof AWS_US_EAST_1 {
  return AWS_US_EAST_1
}

/**
 * True when S3 CreateBucket must omit LocationConstraint.
 *
 * @param region - Bucket region.
 * @returns Whether the region is the legacy us-east-1 default.
 */
export function s3OmitsLocationConstraint(region: string): boolean {
  return region === AWS_US_EAST_1
}

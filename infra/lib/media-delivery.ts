import { Duration } from "aws-cdk-lib";
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  KeyGroup,
  OriginRequestPolicy,
  PriceClass,
  PublicKey,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy
} from "aws-cdk-lib/aws-cloudfront";
import {
  FunctionUrlOrigin,
  S3BucketOrigin
} from "aws-cdk-lib/aws-cloudfront-origins";
import { ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { FunctionUrlAuthType } from "aws-cdk-lib/aws-lambda";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

interface MediaDeliveryProps {
  mediaBucket: IBucket;
  manifest: NodejsFunction;
  encodedKey: string;
}

export function createMediaDelivery(
  scope: Construct,
  { mediaBucket, manifest, encodedKey }: MediaDeliveryProps
) {
  const mediaPublicKey = new PublicKey(scope, "MediaPublicKey", { encodedKey });
  const mediaKeyGroup = new KeyGroup(scope, "MediaKeyGroup", {
    items: [mediaPublicKey]
  });
  const mediaCachePolicy = new CachePolicy(scope, "MediaCachePolicy", {
    // CloudFront verifies the signature on every request, including cache hits.
    defaultTtl: Duration.hours(1),
    maxTtl: Duration.days(1),
    minTtl: Duration.seconds(0)
  });

  manifest.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
  mediaBucket.grantRead(manifest, "posts/processed/*.m3u8");
  const manifestUrl = manifest.addFunctionUrl({
    authType: FunctionUrlAuthType.AWS_IAM
  });
  const signedBehavior = {
    allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
    responseHeadersPolicy: ResponseHeadersPolicy.CORS_ALLOW_ALL_ORIGINS_WITH_PREFLIGHT,
    trustedKeyGroups: [mediaKeyGroup],
    viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS
  };
  const mediaDistribution = new Distribution(scope, "MediaDistribution", {
    defaultBehavior: {
      ...signedBehavior,
      cachePolicy: mediaCachePolicy,
      origin: S3BucketOrigin.withOriginAccessControl(mediaBucket)
    },
    // Standard access logs include query strings with playback credentials.
    enableLogging: false,
    priceClass: PriceClass.PRICE_CLASS_100
  });
  const mediaBaseUrl = `https://${mediaDistribution.distributionDomainName}`;
  mediaDistribution.addBehavior(
    "posts/processed/*.m3u8",
    FunctionUrlOrigin.withOriginAccessControl(manifestUrl),
    {
      ...signedBehavior,
      cachePolicy: CachePolicy.CACHING_DISABLED,
      originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER
    }
  );
  manifest.addPermission("AllowMediaDistributionFunctionUrlInvoke", {
    action: "lambda:InvokeFunction",
    invokedViaFunctionUrl: true,
    principal: new ServicePrincipal("cloudfront.amazonaws.com"),
    sourceArn: mediaDistribution.distributionArn
  });

  return { mediaBaseUrl, mediaKeyPairId: mediaPublicKey.publicKeyId };
}

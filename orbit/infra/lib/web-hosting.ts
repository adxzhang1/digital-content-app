import { fileURLToPath } from "node:url";
import { CfnOutput, Duration, RemovalPolicy } from "aws-cdk-lib";
import {
  CachePolicy,
  Distribution,
  Function as EdgeFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy
} from "aws-cdk-lib/aws-cloudfront";
import { S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import { BlockPublicAccess, Bucket } from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

export function createWebHosting(scope: Construct) {
  const bucket = new Bucket(scope, "WebBucket", {
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    enforceSSL: true,
    removalPolicy: RemovalPolicy.RETAIN
  });
  const router = new EdgeFunction(scope, "WebRouter", {
    runtime: FunctionRuntime.JS_2_0,
    code: FunctionCode.fromFile({
      filePath: fileURLToPath(new URL("./web-router.js", import.meta.url))
    })
  });
  const headers = new ResponseHeadersPolicy(scope, "WebHeaders", {
    securityHeadersBehavior: {
      contentTypeOptions: { override: true },
      strictTransportSecurity: {
        accessControlMaxAge: Duration.days(365),
        override: true
      },
      frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
      referrerPolicy: {
        referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
        override: true
      },
      // Next's static export embeds bootstrap scripts and style elements.
      contentSecurityPolicy: {
        contentSecurityPolicy: [
          "default-src 'self'",
          "base-uri 'none'",
          "object-src 'none'",
          "frame-ancestors 'none'",
          "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.google.com https://www.gstatic.com",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "font-src 'self' data:",
          "connect-src 'self' blob: https:",
          "frame-src https://*.firebaseapp.com https://www.google.com",
          "media-src 'self' blob: https:",
          "worker-src 'self' blob:"
        ].join("; "),
        override: true
      }
    }
  });
  const origin = S3BucketOrigin.withOriginAccessControl(bucket);
  const common = {
    origin,
    compress: true,
    viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    responseHeadersPolicy: headers,
    cachePolicy: CachePolicy.CACHING_OPTIMIZED
  };
  const distribution = new Distribution(scope, "WebDistribution", {
    defaultBehavior: {
      ...common,
      functionAssociations: [
        { eventType: FunctionEventType.VIEWER_REQUEST, function: router }
      ]
    },
    // Hashed assets need neither dynamic path handling nor its per-request cost.
    additionalBehaviors: { "_next/static/*": common },
    errorResponses: [403, 404].map(httpStatus => ({
      httpStatus,
      responseHttpStatus: 404,
      responsePagePath: "/404.html",
      ttl: Duration.seconds(5)
    })),
    httpVersion: HttpVersion.HTTP2_AND_3,
    priceClass: PriceClass.PRICE_CLASS_100
  });

  const webUrl = `https://${distribution.distributionDomainName}`;
  new CfnOutput(scope, "WebUrl", { value: webUrl });
  new CfnOutput(scope, "WebBucketName", { value: bucket.bucketName });
  new CfnOutput(scope, "WebDistributionId", { value: distribution.distributionId });
  return webUrl;
}

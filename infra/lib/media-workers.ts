import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { Rule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
import {
  PolicyStatement,
  Role,
  ServicePrincipal
} from "aws-cdk-lib/aws-iam";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import { Queue, QueueEncryption, RedrivePermission } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";

interface MediaWorkers {
  production: boolean;
  mediaBucket: IBucket;
  processPost: NodejsFunction;
  processPicture: NodejsFunction;
  completeVideo: NodejsFunction;
}

export function bindMediaWorkers(
  scope: Construct,
  { production, mediaBucket, processPost, processPicture, completeVideo }: MediaWorkers
) {
  const mediaConvertRole = new Role(scope, "MediaConvertRole", {
    assumedBy: new ServicePrincipal("mediaconvert.amazonaws.com")
  });
  mediaBucket.grantRead(mediaConvertRole, "posts/input-v2/*");
  mediaBucket.grantPut(mediaConvertRole, "posts/processed/*");

  processPost.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
  processPost.addEnvironment("MEDIACONVERT_ROLE_ARN", mediaConvertRole.roleArn);
  mediaBucket.grantRead(processPost, "posts/original*/*");
  mediaBucket.grantReadWrite(processPost, "posts/input-v2/*");
  mediaBucket.grantPut(processPost, "posts/processed/*");
  processPost.addToRolePolicy(new PolicyStatement({
    actions: ["s3:DeleteObject"],
    resources: [mediaBucket.arnForObjects("posts/processed/images-v2/*")]
  }));
  processPost.addToRolePolicy(new PolicyStatement({
    actions: ["mediaconvert:CreateJob", "mediaconvert:Probe"],
    resources: ["*"]
  }));
  processPost.addToRolePolicy(new PolicyStatement({
    actions: ["iam:PassRole"],
    resources: [mediaConvertRole.roleArn],
    conditions: { StringEquals: { "iam:PassedToService": "mediaconvert.amazonaws.com" } }
  }));

  processPicture.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
  mediaBucket.grantReadWrite(processPicture, "profiles/*");

  completeVideo.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
  mediaBucket.grantRead(completeVideo, "posts/processed/*/thumbnail.0000000.jpg");
  mediaBucket.grantPut(completeVideo, "posts/processed/*-preview.webp");
  // EventBridge delivery and Lambda execution fail independently. Keep
  // both records for manual reconciliation, never in a transcode queue.
  const completionFailures = new Queue(scope, "VideoCompletionDLQ", {
    encryption: QueueEncryption.SQS_MANAGED,
    enforceSSL: true,
    retentionPeriod: Duration.days(14),
    removalPolicy: RemovalPolicy.RETAIN,
    redriveAllowPolicy: { redrivePermission: RedrivePermission.DENY_ALL }
  });
  completeVideo.configureAsyncInvoke({
    retryAttempts: 2,
    onFailure: {
      bind(_scope, fn) {
        // Lambda already has the destination ARN and needs only SendMessage.
        completionFailures.grant(fn, "sqs:SendMessage");
        return { destination: completionFailures.queueArn };
      }
    }
  });
  new Rule(scope, "MediaConvertPostVideoCompletionRule", {
    eventPattern: {
      source: ["aws.mediaconvert"],
      detailType: ["MediaConvert Job State Change"],
      detail: {
        status: ["COMPLETE", "ERROR", "CANCELED"],
        userMetadata: {
          postId: [{ exists: true }],
          // Jobs submitted before the dev upgrade had no bucket identifier.
          bucket: production ? [mediaBucket.bucketName] : [mediaBucket.bucketName, { exists: false }]
        }
      }
    },
    targets: [new LambdaFunction(completeVideo, { deadLetterQueue: completionFailures })]
  });
}

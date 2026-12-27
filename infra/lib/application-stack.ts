import path from "node:path";
import { fileURLToPath } from "node:url";
import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import {
  CfnStage,
  CorsHttpMethod,
  HttpApi,
  HttpMethod
} from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import {
  HttpLambdaAuthorizer,
  HttpLambdaResponseType
} from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import {
  AttributeType,
  BillingMode,
  ProjectionType,
  Table
} from "aws-cdk-lib/aws-dynamodb";
import { Rule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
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
import { FunctionUrlAuthType, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import {
  PolicyStatement,
  Role,
  ServicePrincipal
} from "aws-cdk-lib/aws-iam";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import {
  Bucket,
  BlockPublicAccess,
  HttpMethods,
  ObjectOwnership
} from "aws-cdk-lib/aws-s3";
import { StringParameter } from "aws-cdk-lib/aws-ssm";
import { Queue, QueueEncryption, RedrivePermission } from "aws-cdk-lib/aws-sqs";
import { createMediaLayer } from "./media-layer.js";
import { bindModerationAccess } from "./moderation-access.js";
import { createWebHosting } from "./web-hosting.js";

const handlers = fileURLToPath(new URL("../../packages/backend/src/handlers/", import.meta.url));

export interface ApplicationStackProps extends cdk.StackProps {
  stage: "dev" | "prod";
  stripeMode?: "test" | "live";
  videoUploadsPerDay: number;
  imageUploadMiBPerDay: number;
}

const read = ["dynamodb:BatchGetItem", "dynamodb:GetItem", "dynamodb:Query"];
const write = ["dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"];
const tableActions = {
  get: ["dynamodb:GetItem"],
  check: ["dynamodb:ConditionCheckItem"],
  checkAndGet: ["dynamodb:ConditionCheckItem", "dynamodb:GetItem"],
  getAndUpdate: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
  getPutUpdate: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
  read,
  write,
  readWrite: [...read, ...write],
  put: ["dynamodb:PutItem"],
  update: ["dynamodb:UpdateItem"],
  batchGet: ["dynamodb:BatchGetItem"]
};

type TableAccess = keyof typeof tableActions;

interface HandlerOptions {
  users?: TableAccess;
  profiles?: TableAccess;
  posts?: TableAccess;
  subscriptions?: TableAccess;
  signMedia?: boolean;
  stripeConfig?: boolean;
  mediaWorker?: boolean;
}

export class ApplicationStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);

    const production = props.stage === "prod";
    const webUrl = createWebHosting(this);
    const origins = production ? [webUrl] : ["*"];
    const parameterPrefix = `/digital-content/${props.stage}`;
    const secureParameter = (id: string, name: string) =>
      StringParameter.fromSecureStringParameterAttributes(this, id, {
        parameterName: `${parameterPrefix}/${name}`
      });

    const firebaseServiceAccount = secureParameter(
      "FirebaseServiceAccountParameter", "firebase-service-account"
    );
    const mediaSigningPublicKey = StringParameter.fromStringParameterName(
      this, "MediaSigningPublicKeyParameter", `${parameterPrefix}/media-signing-public-key`
    );
    const mediaSigningPrivateKey = secureParameter(
      "MediaSigningPrivateKeyParameter", "media-signing-private-key"
    );
    const stripeConfig = props.stripeMode
      ? secureParameter("StripeConfigParameter", "stripe-config")
      : undefined;

    const key = (name: string) => ({ name, type: AttributeType.STRING });
    const table = (id: string, timeToLiveAttribute?: string) => new Table(this, id, {
      partitionKey: key("PK"),
      sortKey: key("SK"),
      billingMode: BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: production,
      pointInTimeRecoverySpecification: production
        ? { pointInTimeRecoveryEnabled: true }
        : undefined,
      timeToLiveAttribute
    });
    const posts = table("PostsTable", "expiresAt");
    posts.addGlobalSecondaryIndex({
      indexName: "GSI1",
      partitionKey: key("GSI1PK"),
      sortKey: key("GSI1SK"),
      projectionType: ProjectionType.ALL
    });
    posts.addGlobalSecondaryIndex({
      indexName: "GSI2",
      partitionKey: key("GSI2PK"),
      sortKey: key("GSI2SK"),
      projectionType: ProjectionType.KEYS_ONLY
    });
    const tables = {
      posts,
      users: table("UsersTable"),
      profiles: table("ProfilesTable", "uploadExpiresAt"),
      subscriptions: table("SubscriptionsTable")
    };

    // A private request must never be reachable by post or profile handlers.
    // Only open requests have index keys, and message bodies stay off the index.
    const support = table("SupportTable", "expiresAt");
    support.addGlobalSecondaryIndex({
      indexName: "OpenRequests",
      partitionKey: key("queue"),
      sortKey: key("position"),
      projectionType: ProjectionType.KEYS_ONLY
    });

    const mediaBucket = new Bucket(this, "MediaBucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      cors: [{
        allowedMethods: [HttpMethods.POST],
        allowedOrigins: origins,
        allowedHeaders: ["*"],
        maxAge: 600
      }],
      // The new prefixes contain temporary inputs only. Existing customer
      // originals and processed media are outside the expiration rules.
      lifecycleRules: ["posts/original-v2/", "posts/input-v2/", "profiles/original-v2/"].map(prefix => ({
        prefix,
        expiration: cdk.Duration.days(30)
      })),
      removalPolicy: production ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: !production
    });
    if (!production) {
      // Preserve the legacy dev custom resource as well as the bucket.
      // Removing that resource during an update could trigger a purge.
      // The L2 auto-delete construct requires DESTROY at validation. Set the
      // retention policies on the generated CloudFormation resources directly.
      const bucket = mediaBucket.node.defaultChild as cdk.CfnResource;
      bucket.addOverride("DeletionPolicy", "Retain");
      bucket.addOverride("UpdateReplacePolicy", "Retain");
      const cleanup = mediaBucket.node.findChild("AutoDeleteObjectsCustomResource");
      (cleanup.node.defaultChild as cdk.CfnResource).applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    }

    // Keep the existing private bucket and its cleanup resource in place.
    // Previously delivered media logs age out under the seven-day rule.
    new Bucket(this, "CloudFrontLogsBucket", {
      autoDeleteObjects: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      lifecycleRules: [{ expiration: cdk.Duration.days(7) }],
      objectOwnership: ObjectOwnership.OBJECT_WRITER,
      removalPolicy: cdk.RemovalPolicy.DESTROY
    });
    const mediaLayer = createMediaLayer(this);

    // Keep environment bindings and their permissions together. Preserve the
    // original logical IDs so existing stacks update the same functions.
    const handler = (name: string, file: string, options: HandlerOptions = {}) => {
      const worker = options.mediaWorker;
      const fn = new NodejsFunction(this, `${name}Handler`, {
        runtime: Runtime.NODEJS_22_X,
        entry: path.join(handlers, `${file}.ts`),
        handler: "handler",
        logGroup: new LogGroup(this, `${name}Logs`, {
          retention: RetentionDays.TWO_WEEKS,
          removalPolicy: cdk.RemovalPolicy.DESTROY
        }),
        timeout: cdk.Duration.seconds(worker ? 300 : options.stripeConfig ? 20 : 10),
        memorySize: worker ? 1024 : 256,
        layers: worker ? [mediaLayer] : [],
        bundling: {
          // The runtime SDK can lag MediaConvert Probe and signing helpers.
          bundleAwsSDK: true,
          externalModules: worker ? ["sharp"] : [],
          minify: true
        }
      });

      for (const tableName of Object.keys(tables) as (keyof typeof tables)[]) {
        const access = options[tableName];
        if (!access) continue;
        const table = tables[tableName];
        fn.addEnvironment(`${tableName.toUpperCase()}_TABLE_NAME`, table.tableName);
        // DynamoDB transactions authorize the actions on each item.
        table.grant(fn, ...tableActions[access]);
      }
      if (options.signMedia) {
        fn.addEnvironment("MEDIA_BASE_URL", mediaBaseUrl);
        fn.addEnvironment("MEDIA_SIGNING_KEY_PAIR_ID", mediaPublicKey.publicKeyId);
        fn.addEnvironment("MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME", mediaSigningPrivateKey.parameterName);
        mediaSigningPrivateKey.grantRead(fn);
      }
      if (options.subscriptions && props.stripeMode) {
        fn.addEnvironment("STRIPE_MODE", props.stripeMode);
      }
      if (options.stripeConfig && stripeConfig) {
        fn.addEnvironment("STRIPE_CONFIG_PARAMETER_NAME", stripeConfig.parameterName);
        stripeConfig.grantRead(fn);
      }
      return fn;
    };

    const mediaPublicKey = new PublicKey(this, "MediaPublicKey", {
      encodedKey: mediaSigningPublicKey.stringValue
    });
    const mediaKeyGroup = new KeyGroup(this, "MediaKeyGroup", {
      items: [mediaPublicKey]
    });
    const mediaCachePolicy = new CachePolicy(this, "MediaCachePolicy", {
      // CloudFront verifies the signature on every request, including cache hits.
      defaultTtl: cdk.Duration.hours(1),
      maxTtl: cdk.Duration.days(1),
      minTtl: cdk.Duration.seconds(0)
    });
    const manifest = handler("GetSignedHlsManifest", "get-signed-hls-manifest");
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
    const mediaDistribution = new Distribution(this, "MediaDistribution", {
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

    const mediaConvertRole = new Role(this, "MediaConvertRole", {
      assumedBy: new ServicePrincipal("mediaconvert.amazonaws.com")
    });
    mediaBucket.grantRead(mediaConvertRole, "posts/input-v2/*");
    mediaBucket.grantPut(mediaConvertRole, "posts/processed/*");

    const processPost = handler("ProcessPostMedia", "process-post-media", {
      posts: "readWrite", profiles: "checkAndGet", mediaWorker: true
    });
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

    const processPicture = handler("ProcessProfilePicture", "process-profile-picture", {
      profiles: "readWrite", mediaWorker: true
    });
    processPicture.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    mediaBucket.grantReadWrite(processPicture, "profiles/*");

    const completeVideo = handler("CompletePostVideoProcessing", "complete-post-video-processing", {
      posts: "getAndUpdate", profiles: "check", mediaWorker: true
    });
    completeVideo.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    mediaBucket.grantRead(completeVideo, "posts/processed/*/thumbnail.0000000.jpg");
    mediaBucket.grantPut(completeVideo, "posts/processed/*-preview.webp");
    // EventBridge delivery and Lambda execution fail independently. Keep
    // both records for manual reconciliation, never in a transcode queue.
    const completionFailures = new Queue(this, "VideoCompletionDLQ", {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: cdk.Duration.days(14),
      removalPolicy: cdk.RemovalPolicy.RETAIN,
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
    new Rule(this, "MediaConvertPostVideoCompletionRule", {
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

    const connectQueue = (
      id: string, variable: string, producer: NodejsFunction, consumer: NodejsFunction
    ) => {
      const queue = new Queue(this, id, {
        visibilityTimeout: cdk.Duration.minutes(30),
        deadLetterQueue: {
          maxReceiveCount: 5,
          queue: new Queue(this, `${id}DLQ`, { retentionPeriod: cdk.Duration.days(14) })
        }
      });
      producer.addEnvironment(variable, queue.queueUrl);
      // Workers must understand staged media tickets before an upgraded
      // producer can deliver the first one during a rolling deployment.
      producer.node.addDependency(consumer);
      queue.grantSendMessages(producer);
      consumer.addEventSource(new SqsEventSource(queue, {
        batchSize: 5,
        reportBatchItemFailures: true,
        // Preserve low-traffic polling optimization for the dev queues.
        maxConcurrency: production ? 20 : undefined
      }));
    };

    const api = new HttpApi(this, "HttpApi", {
      corsPreflight: {
        allowHeaders: ["content-type", "authorization"],
        allowMethods: [
          CorsHttpMethod.GET, CorsHttpMethod.POST, CorsHttpMethod.PATCH,
          CorsHttpMethod.PUT, CorsHttpMethod.DELETE, CorsHttpMethod.OPTIONS
        ],
        allowOrigins: origins,
        maxAge: cdk.Duration.minutes(10)
      }
    });
    const authorizer = handler("FirebaseAuthorizer", "firebase-authorizer", { users: "read" });
    authorizer.addEnvironment("FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME", firebaseServiceAccount.parameterName);
    firebaseServiceAccount.grantRead(authorizer);
    const firebase = new HttpLambdaAuthorizer("FirebaseAuthorizer", authorizer, {
      responseTypes: [HttpLambdaResponseType.SIMPLE],
      identitySource: ["$request.header.Authorization"],
      resultsCacheTtl: cdk.Duration.minutes(1)
    });

    const stage = api.defaultStage!.node.defaultChild as CfnStage;
    stage.defaultRouteSettings = {
      throttlingBurstLimit: production ? 1_000 : 80,
      throttlingRateLimit: production ? 500 : 40
    };
    const writeLimit = {
      ThrottlingBurstLimit: production ? 50 : 5,
      ThrottlingRateLimit: production ? 20 : 2
    };
    const routeLimits = {
      "POST /me/support": writeLimit,
      "GET /moderation/reports": writeLimit,
      "POST /moderation/review": writeLimit,
      "GET /moderation/decisions": writeLimit,
      "POST /moderation/decisions": writeLimit,
      "POST /posts/upload": writeLimit,
      "POST /me/profile-picture": writeLimit,
      "POST /billing/connect": writeLimit,
      "POST /billing/checkout": writeLimit,
      "POST /billing/portal": writeLimit,
      "GET /creators/search": {
        ThrottlingBurstLimit: production ? 200 : 20,
        ThrottlingRateLimit: production ? 100 : 10
      }
    };
    stage.routeSettings = routeLimits;

    const { GET, POST, PATCH, PUT, DELETE } = HttpMethod;
    const routes = (
      name: string,
      file: string,
      options: HandlerOptions,
      endpoints: { path: string; methods: HttpMethod[]; public?: boolean }[]
    ) => {
      const fn = handler(name, file, options);
      const integration = new HttpLambdaIntegration(`${name}Integration`, fn);
      for (const endpoint of endpoints) {
        const created = api.addRoutes({
          path: endpoint.path,
          methods: endpoint.methods,
          integration,
          authorizer: endpoint.public ? undefined : firebase
        });
        // API Gateway validates that route-specific throttle targets exist.
        if (endpoint.methods.some(method => Object.hasOwn(routeLimits, `${method} ${endpoint.path}`))) {
          stage.node.addDependency(...created);
        }
      }
      return fn;
    };

    routes("Health", "health", {}, [
      { methods: [GET], path: "/health", public: true }
    ]);
    routes("CompleteOnboarding", "complete-onboarding", {
      users: "put", profiles: "put"
    }, [{ methods: [POST], path: "/me/onboarding" }]);
    routes("GetCurrentUser", "get-current-user", { profiles: "read" }, [
      { methods: [GET], path: "/me" }
    ]);
    const supportApi = routes("Support", "support", {}, [
      { methods: [GET, POST], path: "/me/support" },
      { methods: [DELETE], path: "/me/support/{category}" }
    ]);
    supportApi.addEnvironment("SUPPORT_TABLE_NAME", support.tableName);
    supportApi.addToRolePolicy(new PolicyStatement({
      resources: [support.tableArn],
      actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query"],
      conditions: {
        "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["USER#*"] },
        Null: { "dynamodb:LeadingKeys": "false" }
      }
    }));
    const moderation = routes("Moderation", "moderation", { signMedia: true }, [
      { methods: [GET], path: "/moderation/reports" },
      { methods: [POST], path: "/moderation/review" },
      { methods: [GET, POST], path: "/moderation/decisions" }
    ]);
    bindModerationAccess(moderation, tables);
    routes("UpdateCurrentProfile", "update-current-profile", {
      profiles: "update", signMedia: true
    }, [{ methods: [PATCH], path: "/me/profile" }]);

    const pictureUpload = routes("CreateProfilePictureUpload", "create-profile-picture-upload", {
      profiles: "put", posts: "update"
    }, [{ methods: [POST], path: "/me/profile-picture" }]);
    pictureUpload.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    tables.profiles.grant(pictureUpload, "dynamodb:ConditionCheckItem");
    mediaBucket.grantPut(pictureUpload, "profiles/original-v2/*");
    const completePicture = routes("CompleteProfilePictureUpload", "complete-profile-picture-upload", {
      profiles: "getAndUpdate"
    }, [{ methods: [POST], path: "/me/profile-picture/complete" }]);
    connectQueue("ProfilePictureProcessingQueue", "PROFILE_PICTURE_PROCESSING_QUEUE_URL", completePicture, processPicture);
    routes("GetProfilePictureStatus", "get-profile-picture-status", { profiles: "read" }, [
      { methods: [GET], path: "/me/profile-picture/{imageId}" }
    ]);

    const postUpload = routes("CreatePostUpload", "create-post-upload", { profiles: "check", posts: "write" }, [
      { methods: [POST], path: "/posts/upload" }
    ]);
    postUpload.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    postUpload.addEnvironment("VIDEO_UPLOADS_PER_DAY", String(props.videoUploadsPerDay));
    for (const fn of [postUpload, pictureUpload]) {
      fn.addEnvironment("IMAGE_UPLOAD_MIB_PER_DAY", String(props.imageUploadMiBPerDay));
    }
    mediaBucket.grantPut(postUpload, "posts/original-v2/*");
    const finalizePost = routes("FinalizePost", "finalize-post", {
      profiles: "get", posts: "update", subscriptions: "read", signMedia: true
    }, [{ methods: [POST], path: "/posts" }]);
    connectQueue("PostProcessingQueue", "POST_PROCESSING_QUEUE_URL", finalizePost, processPost);
    routes("GetPostStatus", "get-post-status", { posts: "read" }, [
      { methods: [GET], path: "/posts/{postId}" }
    ]);

    const profilePosts = "/profiles/{username}/posts";
    const postDetail = `${profilePosts}/{postId}`;
    const readFeed = {
      profiles: "read", posts: "read", subscriptions: "read", signMedia: true
    } as const;
    routes("GetProfile", "get-profile", {
      profiles: "read", posts: "read", signMedia: true
    }, [{ methods: [GET], path: "/profiles/{username}", public: true }]);
    routes("SearchCreators", "search-creators", { profiles: "read", signMedia: true }, [
      { methods: [GET], path: "/creators/search", public: true }
    ]);
    routes("GetInsights", "get-insights", { posts: "read", profiles: "get", signMedia: true }, [
      { methods: [GET], path: "/me/insights" }
    ]);
    routes("GetProfilePosts", "get-profile-posts", readFeed, [
      { methods: [GET], path: profilePosts },
      { methods: [GET], path: `/public${profilePosts}`, public: true }
    ]);
    routes("GetPostDetail", "get-post-detail", readFeed, [
      { methods: [GET], path: postDetail },
      { methods: [GET], path: `/public${postDetail}`, public: true }
    ]);
    const feed = routes("GetFeed", "get-feed", readFeed, [
      { methods: [GET], path: "/discover", public: true },
      { methods: [GET], path: "/feed" }
    ]);
    const orbits = routes("Orbits", "orbits", { profiles: "batchGet", signMedia: true }, [
      { methods: [GET], path: "/me/orbits" },
      { methods: [PUT, DELETE], path: "/me/orbits/{orbitId}" }
    ]);
    // Orbits share UsersTable with private Firebase identity records. Neither
    // the editor nor the public discovery Lambda needs access to those records.
    for (const fn of [feed, orbits]) {
      fn.addEnvironment("USERS_TABLE_NAME", tables.users.tableName);
      fn.addToRolePolicy(new PolicyStatement({
        actions: fn === feed
          ? ["dynamodb:GetItem"]
          : ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:DeleteItem"],
        resources: [tables.users.tableArn],
        conditions: {
          "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["ORBITS#*"] },
          Null: { "dynamodb:LeadingKeys": "false" }
        }
      }));
    }
    routes("UpdatePost", "update-post", { profiles: "read", posts: "update" }, [
      { methods: [PATCH], path: postDetail }
    ]);
    const deletePost = routes("DeletePost", "delete-post", {
      profiles: "checkAndGet", posts: "getPutUpdate"
    }, [{ methods: [DELETE], path: postDetail }]);
    deletePost.addEnvironment("MEDIA_BUCKET_NAME", mediaBucket.bucketName);
    deletePost.addToRolePolicy(new PolicyStatement({
      actions: ["s3:ListBucket"], resources: [mediaBucket.bucketArn],
      conditions: { StringLike: { "s3:prefix": "posts/processed/*/hls/*" } }
    }));
    deletePost.addToRolePolicy(new PolicyStatement({
      actions: ["s3:DeleteObject"], resources: [mediaBucket.arnForObjects("posts/*")]
    }));
    const like = routes("LikePost", "like-post", {
      profiles: "read", posts: "readWrite", subscriptions: "read"
    }, [{ methods: [POST, DELETE], path: `${postDetail}/like` }]);
    tables.profiles.grant(like, "dynamodb:ConditionCheckItem");

    const social = routes("Social", "social", { ...readFeed, posts: "readWrite" }, [
      { methods: [GET], path: "/me/saved" },
      { methods: [GET, PUT, DELETE], path: "/posts/{postId}/saved" },
      { methods: [POST], path: "/posts/{postId}/reports" },
      { methods: [GET, POST], path: "/posts/{postId}/comments" },
      { methods: [POST], path: "/posts/{postId}/comments/{commentId}/reports" },
      { methods: [DELETE], path: "/posts/{postId}/comments/{commentId}" }
    ]);
    social.addToRolePolicy(new PolicyStatement({
      actions: ["dynamodb:ConditionCheckItem"],
      resources: [tables.posts.tableArn, tables.profiles.tableArn]
    }));
    const activity = routes("Activity", "activity", { ...readFeed, posts: "readWrite" }, [
      { methods: [GET], path: "/me/activity" },
      { methods: [PUT], path: "/me/activity/read" }
    ]);
    activity.addToRolePolicy(new PolicyStatement({
      actions: ["dynamodb:ConditionCheckItem"], resources: [tables.posts.tableArn]
    }));

    const subscription = "/subscriptions/profile/{profileId}";
    routes("GetProfileSubscription", "get-profile-subscription", {
      profiles: "read", subscriptions: "read"
    }, [{ methods: [GET], path: subscription }]);
    const follow = routes("UpdateProfileSubscription", "update-profile-subscription", {
      profiles: "read", subscriptions: "readWrite", posts: "write"
    }, [{ methods: [PUT, DELETE], path: subscription }]);
    tables.profiles.grant(follow, "dynamodb:ConditionCheckItem");
    routes("GetSubscriptions", "get-subscriptions", {
      profiles: "read", subscriptions: "read", signMedia: true
    }, [{ methods: [GET], path: "/me/subscriptions" }]);

    routes("Billing", "billing", {
      profiles: "read", subscriptions: "readWrite", stripeConfig: true
    }, [
      { methods: [GET], path: "/me/memberships" },
      { methods: [GET], path: "/billing/creators/{profileId}" },
      { methods: [POST], path: "/billing/checkout" },
      { methods: [POST], path: "/billing/portal" },
      { methods: [POST], path: "/billing/connect" }
    ]);
    routes("StripeWebhook", "stripe-webhook", {
      subscriptions: "readWrite", stripeConfig: true
    }, [{ methods: [POST], path: "/billing/webhook", public: true }]);

    new cdk.CfnOutput(this, "ApiUrl", { value: api.apiEndpoint });
    new cdk.CfnOutput(this, "MediaUrl", { value: mediaBaseUrl });
  }
}

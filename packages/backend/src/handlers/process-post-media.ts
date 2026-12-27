import { randomUUID } from "node:crypto";
import type { SQSEvent } from "aws-lambda";
import { CopyObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import {
  AudioCodec,
  AudioDefaultSelection,
  ContainerType,
  CreateJobCommand,
  H264CodecProfile,
  H264FramerateControl,
  H264GopSizeUnits,
  H264QualityTuningLevel,
  H264RateControlMode,
  HlsAudioTrackType,
  InputRotate,
  InputTimecodeSource,
  OutputGroupType,
  ProbeCommand,
  TrackType,
  TimecodeSource,
  VideoCodec,
  type Output
} from "@aws-sdk/client-mediaconvert";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { processingMedia } from "../lib/media-handoff.js";
import { imageBatch } from "../lib/image-batch.js";
import { imageInput } from "../lib/image-input.js";
import { processMediaBatch, shouldRetry } from "../lib/media-batch.js";
import { publishPost, transitionPost } from "../lib/publish-post.js";
import { getProfileById } from "../lib/profiles.js";
import { maxImageBytes, maxVideoSeconds } from "../lib/upload-quota.js";
import { renderPreviewImage } from "../lib/preview-image.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { mediaConvertClient } from "../lib/mediaconvert.js";
import { s3Client } from "../lib/s3.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const postsTableName = requireEnv("POSTS_TABLE_NAME");
const mediaConvertRoleArn = requireEnv("MEDIACONVERT_ROLE_ARN");
const hlsAudioGroupId = "audio";

type ImagePostMedia = {
  mediaId: string;
  position: number;
  type: "IMAGE";
  originalKey: string;
};

type VideoPostMedia = {
  mediaId: string;
  position: number;
  type: "VIDEO";
  originalKey: string;
};

type PostMedia = ImagePostMedia | VideoPostMedia;

const getS3Url = (key: string) => `s3://${mediaBucketName}/${key}`;

const inspectVideo = async (inputKey: string) => {
  const result = await mediaConvertClient.send(
    new ProbeCommand({
      InputFiles: [
        {
          FileUrl: getS3Url(inputKey)
        }
      ]
    })
  );
  const container = result.ProbeResults?.[0]?.Container;
  const tracks = container?.Tracks ?? [];
  const video = tracks.find(track => track.TrackType === TrackType.video);
  const duration = container?.Duration ?? video?.Duration;
  if (!duration || duration < 0 || duration > maxVideoSeconds ||
      tracks.some(track => (track.Duration ?? 0) > maxVideoSeconds)) {
    throw new Error("Video duration is unavailable or exceeds the three minute limit.");
  }
  const properties = video?.VideoProperties;
  if (!properties?.Width || !properties.Height || properties.Width * properties.Height > 9_000_000) {
    throw new Error("Could not determine video dimensions or video exceeds 4K.");
  }
  const angle = properties.Rotation ?? properties.CodecMetadata?.Rotation ?? 0;
  const portraitRotation = Math.abs(angle) % 180 === 90;
  return {
    width: portraitRotation ? properties.Height : properties.Width,
    height: portraitRotation ? properties.Width : properties.Height,
    withAudio: tracks.some(track => track.TrackType === TrackType.audio)
  };
};

const getScaledDimensions = ({
  sourceHeight,
  sourceWidth,
  targetLongEdge
}: {
  sourceHeight: number;
  sourceWidth: number;
  targetLongEdge: number;
}) => {
  const sourceLongEdge = Math.max(sourceWidth, sourceHeight);
  const scale = Math.min(1, targetLongEdge / sourceLongEdge);
  const width = Math.max(2, Math.floor((sourceWidth * scale) / 2) * 2);
  const height = Math.max(2, Math.floor((sourceHeight * scale) / 2) * 2);
  const size =
    sourceWidth >= sourceHeight ? { Width: width } : { Height: height };

  return {
    size
  };
};

const createVideoOutput = ({
  bitrate,
  size,
  nameModifier,
  withAudio
}: {
  withAudio: boolean;
  bitrate: number;
  size: {
    Height?: number;
    Width?: number;
  };
  nameModifier: string;
}): Output => ({
  NameModifier: nameModifier,
  ContainerSettings: {
    Container: ContainerType.M3U8
  },
  VideoDescription: {
    ...size,
    CodecSettings: {
      Codec: VideoCodec.H_264,
      H264Settings: {
        CodecProfile: H264CodecProfile.HIGH,
        FramerateControl: H264FramerateControl.SPECIFIED,
        FramerateNumerator: 30,
        FramerateDenominator: 1,
        GopClosedCadence: 1,
        GopSize: 2,
        GopSizeUnits: H264GopSizeUnits.SECONDS,
        MaxBitrate: bitrate,
        QualityTuningLevel: H264QualityTuningLevel.SINGLE_PASS_HQ,
        QvbrSettings: {
          QvbrQualityLevel: 8
        },
        RateControlMode: H264RateControlMode.QVBR
      }
    }
  },
  OutputSettings: {
    HlsSettings: withAudio ? { AudioRenditionSets: hlsAudioGroupId } : {}
  }
});

const createAudioOutput = (): Output => ({
  NameModifier: "-audio",
  ContainerSettings: {
    Container: ContainerType.M3U8
  },
  AudioDescriptions: [
    {
      AudioSourceName: "Audio Selector 1",
      CodecSettings: {
        Codec: AudioCodec.AAC,
        AacSettings: {
          Bitrate: 128_000,
          CodingMode: "CODING_MODE_2_0",
          SampleRate: 48_000
        }
      }
    }
  ],
  OutputSettings: {
    HlsSettings: {
      AudioGroupId: hlsAudioGroupId,
      AudioTrackType: HlsAudioTrackType.ALTERNATE_AUDIO_AUTO_SELECT_DEFAULT
    }
  }
});

const createThumbnailOutput = (size: { Width?: number; Height?: number }): Output => ({
  ContainerSettings: {
    Container: ContainerType.RAW
  },
  VideoDescription: {
    ...size,
    CodecSettings: {
      Codec: VideoCodec.FRAME_CAPTURE,
      FrameCaptureSettings: {
        FramerateDenominator: 1,
        FramerateNumerator: 1,
        MaxCaptures: 1,
        Quality: 85
      }
    }
  },
  Extension: "jpg"
});

async function submitVideoJob(
  post: Record<string, unknown>,
  item: VideoPostMedia
) {
  const postId = String(post.postId);
  const profileId = String(post.profileId);
  // S3 POST grants can be reused until expiry. Probe and transcode exactly
  // the same snapshot in a prefix the uploader cannot overwrite.
  const dispatchId = randomUUID();
  const inputKey = `posts/input-v2/${profileId}/${postId}/${dispatchId}.${item.originalKey.split(".").at(-1)}`;
  await s3Client.send(new CopyObjectCommand({
    Bucket: mediaBucketName,
    Key: inputKey,
    CopySource: `${mediaBucketName}/${item.originalKey.split("/").map(encodeURIComponent).join("/")}`
  }));
  const sourceDimensions = await inspectVideo(inputKey);
  const { withAudio } = sourceDimensions;
  const rendition720 = getScaledDimensions({
    sourceHeight: sourceDimensions.height,
    sourceWidth: sourceDimensions.width,
    targetLongEdge: 720
  });
  const rendition480 = getScaledDimensions({
    sourceHeight: sourceDimensions.height,
    sourceWidth: sourceDimensions.width,
    targetLongEdge: 480
  });
  const outputPrefix = `posts/processed/${profileId}/${postId}/${item.position}-${item.mediaId}`;
  const hlsBaseKey = `${outputPrefix}/hls`;
  const hlsPlaylistKey = `${hlsBaseKey}/master.m3u8`;
  const thumbnailBaseKey = `${outputPrefix}/thumbnail`;
  const updatedMedia = [
    {
      ...item,
      inputKey,
      width: sourceDimensions.width,
      height: sourceDimensions.height,
      hlsPrefix: hlsBaseKey,
      playlistKey: hlsPlaylistKey,
      renditions: {
        "720": rendition720.size,
        "480": rendition480.size
      },
      thumbnailKey: `${thumbnailBaseKey}.0000000.jpg`
    }
  ];
  const claimed = await transitionPost(postsTableName, post, {
    UpdateExpression:
      "SET #media = :media, dispatchId = :dispatch, updatedAt = :updatedAt, " +
      "version = if_not_exists(version, :zero) + :one",
    claimVideo: true,
    ExpressionAttributeNames: { "#media": "media" },
    ExpressionAttributeValues: {
      ":media": updatedMedia, ":dispatch": dispatchId,
      ":updatedAt": new Date().toISOString(), ":zero": 0, ":one": 1
    }
  });
  if (!claimed) return;

  const job = await mediaConvertClient.send(
    new CreateJobCommand({
      ClientRequestToken: postId,
      Role: mediaConvertRoleArn,
      UserMetadata: { postId, dispatchId, bucket: mediaBucketName },
      Settings: {
        TimecodeConfig: {
          Source: TimecodeSource.ZEROBASED
        },
        Inputs: [
          {
            AudioSelectors: withAudio ? {
              "Audio Selector 1": {
                DefaultSelection: AudioDefaultSelection.DEFAULT
              }
            } : undefined,
            VideoSelector: { Rotate: InputRotate.AUTO },
            FileInput: getS3Url(inputKey),
            TimecodeSource: InputTimecodeSource.ZEROBASED
          }
        ],
        OutputGroups: [
          {
            Name: "Post video HLS",
            OutputGroupSettings: {
              Type: OutputGroupType.HLS_GROUP_SETTINGS,
              HlsGroupSettings: {
                Destination: getS3Url(`${hlsBaseKey}/master`),
                MinSegmentLength: 0,
                SegmentLength: 2
              }
            },
            Outputs: [
              createVideoOutput({
                ...rendition720,
                withAudio,
                bitrate: 2_000_000,
                nameModifier: "-720"
              }),
              createVideoOutput({
                ...rendition480,
                withAudio,
                bitrate: 1_200_000,
                nameModifier: "-480"
              }),
              ...(withAudio ? [createAudioOutput()] : [])
            ]
          },
          {
            Name: "Post video thumbnail",
            OutputGroupSettings: {
              Type: OutputGroupType.FILE_GROUP_SETTINGS,
              FileGroupSettings: {
                Destination: getS3Url(thumbnailBaseKey)
              }
            },
            Outputs: [createThumbnailOutput(rendition720.size)]
          }
        ]
      }
    })
  );

  if (!job.Job?.Id) throw new Error("MediaConvert did not return a job ID.");
  // EventBridge can complete the matching dispatch even if the optional job
  // ID write fails. Never submit a second paid job to repair this metadata.
  try {
    await documentClient.send(new UpdateCommand({
      TableName: postsTableName,
      Key: { PK: `POST#${postId}`, SK: "METADATA" },
      UpdateExpression: "SET mediaConvertJobId = :jobId",
      ConditionExpression: "dispatchId = :dispatch",
      ExpressionAttributeValues: { ":jobId": job.Job.Id, ":dispatch": dispatchId }
    }));
  } catch {
    console.warn("Unable to record MediaConvert job ID", { postId, jobId: job.Job.Id });
  }
}

async function processImages(
  post: Record<string, unknown>,
  media: ImagePostMedia[]
) {
  const processedMedia = [];
  const batch = imageBatch(`posts/processed/images-v2/${post.profileId}/${post.postId}`);
  for (const item of media) {
    const original = await s3Client.send(new GetObjectCommand({
      Bucket: mediaBucketName,
      Key: item.originalKey
    }));
    if (!original.Body || (original.ContentLength ?? 0) > maxImageBytes) {
      throw new Error("Invalid image size.");
    }

    const { source } = await imageInput(await original.Body.transformToByteArray());
    const processed = await source
      .rotate()
      .resize({ width: 1080, height: 1920, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    const processedKey = batch.add(`${item.position}.jpg`, processed.data, "image/jpeg");
    let previewImage;
    if (item.position === 0) {
      const { data, info } = await renderPreviewImage(processed.data);
      previewImage = {
        key: batch.add("0-preview.webp", data, "image/webp"),
        width: info.width,
        height: info.height
      };
    }

    processedMedia.push({
      ...item,
      processedKey,
      previewImage,
      width: processed.info.width,
      height: processed.info.height
    });
  }
  await batch.save(mediaBucketName);
  if (!await publishPost(postsTableName, post, processedMedia)) {
    await batch.discardUnpublished(mediaBucketName);
  }
}

async function processPost(postId: string, attempt: number, ticket?: string) {
  const post = await processingMedia(postsTableName, { postId }, ticket);

  if (!post || post.postId !== postId || post.status !== "PROCESSING" || post.mediaConvertJobId) {
    return;
  }

  let unavailable = false;
  try {
    if (post.dispatchId) {
      // The prior invocation could have timed out after claiming dispatch.
      // EventBridge normally finishes this job independently. Avoid billing
      // twice on redelivery and fail a stale claim if there is no completion.
      if (Date.now() - Date.parse(post.updatedAt) < 25 * 60_000) return;
      throw new Error("No confirmation from the video processor.");
    }
    const profile = await getProfileById(requireEnv("PROFILES_TABLE_NAME"), post.profileId);
    if (!profile || (post.userId !== undefined && post.userId !== profile.userId)) {
      unavailable = true;
      throw new Error("Creator unavailable.");
    }
    const media = (post.media as PostMedia[]).sort(
      (left, right) => left.position - right.position
    );

    if (media.length === 1 && media[0]?.type === "VIDEO") {
      await submitVideoJob(post, media[0]);
      return;
    }

    const images = media.filter((item) => item.type === "IMAGE");
    if (!images.length || images.length !== media.length) throw new Error("Invalid post media.");
    await processImages(post, images);
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === "ConditionalCheckFailedException"
    ) {
      return;
    }

    if (shouldRetry(error, attempt)) throw error;
    try {
      await documentClient.send(
        new UpdateCommand({
          TableName: postsTableName,
          Key: {
            PK: `POST#${postId}`,
            SK: "METADATA"
          },
          UpdateExpression:
            "SET #status = :failed, failedAt = :updatedAt, failureReason = :failureReason, updatedAt = :updatedAt, version = if_not_exists(version, :zero) + :one",
          ConditionExpression: "#status = :processing AND profileId = :owner" +
            (unavailable ? " AND attribute_not_exists(dispatchId)" : ""),
          ExpressionAttributeNames: {
            "#status": "status"
          },
          ExpressionAttributeValues: {
            ":processing": "PROCESSING",
            ":owner": post.profileId,
            ":failed": "FAILED",
            ":failureReason":
              error instanceof Error ? error.message : "Media processing failed.",
            ":updatedAt": new Date().toISOString(),
            ":zero": 0,
            ":one": 1
          }
        })
      );
    } catch (updateError) {
      if (
        updateError instanceof Error &&
        updateError.name === "ConditionalCheckFailedException"
      ) {
        return;
      }

      throw updateError;
    }

    if (!unavailable) throw error;
  }
}

export async function handler(event: SQSEvent) {
  return processMediaBatch(event, async (body, attempt) => {
    const { postId, queueTicket } = JSON.parse(body) as { postId: string; queueTicket?: string };
    await processPost(postId, attempt, queueTicket);
  });
}

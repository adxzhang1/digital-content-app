import { MediaConvertClient, ProbeCommand, type JobSettings, type Output } from "@aws-sdk/client-mediaconvert";
import { maxVideoSeconds } from "@digital-content/core/media";

export const mediaConvertClient = new MediaConvertClient({});

const audioSelector = "Audio Selector 1";
const audioGroup = "audio";

async function inspectVideo(file: string) {
  const result = await mediaConvertClient.send(new ProbeCommand({ InputFiles: [{ FileUrl: file }] }));
  const container = result.ProbeResults?.[0]?.Container;
  const tracks = container?.Tracks ?? [];
  const video = tracks.find(track => track.TrackType === "video");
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
  const swapAxes = Math.abs(angle) % 180 === 90;
  return {
    width: swapAxes ? properties.Height : properties.Width,
    height: swapAxes ? properties.Width : properties.Height,
    withAudio: tracks.some(track => track.TrackType === "audio")
  };
}

// Specify just the even long edge so MediaConvert preserves the aspect ratio.
function renditionSize(width: number, height: number, target: number) {
  const source = Math.max(width, height);
  const scale = Math.min(1, target / source);
  const edge = Math.max(2, Math.floor(source * scale / 2) * 2);
  return width >= height ? { Width: edge } : { Height: edge };
}

function audioOutput(): Output {
  return {
    NameModifier: "-audio",
    ContainerSettings: { Container: "M3U8" },
    AudioDescriptions: [{
      AudioSourceName: audioSelector,
      CodecSettings: {
        Codec: "AAC",
        AacSettings: { Bitrate: 128_000, CodingMode: "CODING_MODE_2_0", SampleRate: 48_000 }
      }
    }],
    OutputSettings: {
      HlsSettings: { AudioGroupId: audioGroup, AudioTrackType: "ALTERNATE_AUDIO_AUTO_SELECT_DEFAULT" }
    }
  };
}

// The probe and eventual job must read the same sealed input. Return the
// playback metadata alongside the settings so the worker can claim it first.
export async function prepareVideoJob(bucket: string, inputKey: string, outputPrefix: string) {
  const input = `s3://${bucket}/${inputKey}`;
  const { width, height, withAudio } = await inspectVideo(input);
  const hlsPrefix = outputPrefix + "/hls";
  const thumbnail = outputPrefix + "/thumbnail";
  const renditions = {
    "720": renditionSize(width, height, 720),
    "480": renditionSize(width, height, 480)
  };

  function videoOutput(name: keyof typeof renditions, bitrate: number): Output {
    return {
      NameModifier: "-" + name,
      ContainerSettings: { Container: "M3U8" },
      VideoDescription: {
        ...renditions[name],
        CodecSettings: {
          Codec: "H_264",
          H264Settings: {
            CodecProfile: "HIGH",
            FramerateControl: "SPECIFIED",
            FramerateNumerator: 30,
            FramerateDenominator: 1,
            GopClosedCadence: 1,
            GopSize: 2,
            GopSizeUnits: "SECONDS",
            MaxBitrate: bitrate,
            QualityTuningLevel: "SINGLE_PASS_HQ",
            QvbrSettings: { QvbrQualityLevel: 8 },
            RateControlMode: "QVBR"
          }
        }
      },
      OutputSettings: { HlsSettings: withAudio ? { AudioRenditionSets: audioGroup } : {} }
    };
  }

  const settings: JobSettings = {
    TimecodeConfig: { Source: "ZEROBASED" },
    Inputs: [{
      AudioSelectors: withAudio ? { [audioSelector]: { DefaultSelection: "DEFAULT" } } : undefined,
      VideoSelector: { Rotate: "AUTO" },
      FileInput: input,
      TimecodeSource: "ZEROBASED"
    }],
    OutputGroups: [{
      Name: "Post video HLS",
      OutputGroupSettings: {
        Type: "HLS_GROUP_SETTINGS",
        HlsGroupSettings: {
          Destination: `s3://${bucket}/${hlsPrefix}/master`,
          MinSegmentLength: 0,
          SegmentLength: 2
        }
      },
      Outputs: [
        videoOutput("720", 2_000_000),
        videoOutput("480", 1_200_000),
        ...(withAudio ? [audioOutput()] : [])
      ]
    }, {
      Name: "Post video thumbnail",
      OutputGroupSettings: {
        Type: "FILE_GROUP_SETTINGS",
        FileGroupSettings: { Destination: `s3://${bucket}/${thumbnail}` }
      },
      Outputs: [{
        ContainerSettings: { Container: "RAW" },
        VideoDescription: {
          ...renditions["720"],
          CodecSettings: {
            Codec: "FRAME_CAPTURE",
            FrameCaptureSettings: { FramerateDenominator: 1, FramerateNumerator: 1, MaxCaptures: 1, Quality: 85 }
          }
        },
        Extension: "jpg"
      }]
    }]
  };
  return {
    settings,
    media: {
      inputKey, width, height, hlsPrefix, renditions,
      playlistKey: hlsPrefix + "/master.m3u8",
      thumbnailKey: thumbnail + ".0000000.jpg"
    }
  };
}

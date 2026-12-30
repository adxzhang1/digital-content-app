import { visibilityOf } from "./post-visibility.js";
import { publicPreviewOf } from "./public-preview.js";
import { membershipPlan } from "./entitlements.js";
import {
  getSignedHlsManifestUrl,
  getSignedProcessedMediaUrl,
  type MediaSigningConfig
} from "./media-signer.js";

type RawPost = Record<string, unknown>;

type RawMedia = Record<string, unknown>;

const toRenditionResponse = (rendition: unknown) => {
  if (!rendition || typeof rendition !== "object") {
    return undefined;
  }

  const item = rendition as Record<string, unknown>;
  const width = Number(item.Width ?? item.width ?? 0);
  const height = Number(item.Height ?? item.height ?? 0);
  const response = {
    ...(width > 0 ? { width } : {}),
    ...(height > 0 ? { height } : {})
  };

  return Object.keys(response).length > 0 ? response : undefined;
};

const toRenditionsResponse = (renditions: unknown) => {
  if (!renditions || typeof renditions !== "object") {
    return undefined;
  }

  const response = Object.fromEntries(
    Object.entries(renditions as Record<string, unknown>)
      .map(([name, rendition]) => [name, toRenditionResponse(rendition)])
      .filter((entry): entry is [string, { width?: number; height?: number }] =>
        Boolean(entry[1])
      )
  );

  return Object.keys(response).length > 0 ? response : undefined;
};

const toMediaResponse = async (
  media: unknown,
  signingConfig: MediaSigningConfig
) => {
  if (!Array.isArray(media)) {
    return [];
  }

  return Promise.all(
    (media as RawMedia[]).map(async (item) => {
      const processedKey =
        typeof item.processedKey === "string" ? item.processedKey : item.thumbnailKey;
      const hlsUrl = item.playlistKey
        ? await getSignedHlsManifestUrl(signingConfig, item.playlistKey, item.hlsPrefix)
        : undefined;
      const renditions = hlsUrl ? toRenditionsResponse(item.renditions) : undefined;
      const mediaUrl = await getSignedProcessedMediaUrl(signingConfig, processedKey);

      return {
        mediaId: String(item.mediaId),
        position: Number(item.position ?? 0),
        type: String(item.type ?? "IMAGE"),
        url: mediaUrl,
        sources: hlsUrl
          ? { hls: { url: hlsUrl, ...(renditions ? { renditions } : {}) } }
          : undefined,
        width: Number(item.width ?? 0),
        height: Number(item.height ?? 0)
      };
    })
  );
};

export const toPostResponse = async (
  post: RawPost,
  signingConfig: MediaSigningConfig
) => ({
  postId: String(post.postId),
  profileId: String(post.profileId),
  caption: String(post.caption ?? ""),
  publicPreview: publicPreviewOf(post),
  membershipPlan: membershipPlan(post.visibility),
  locked: false,
  visibility: visibilityOf(post),
  commentCount: Number(post.commentCount ?? 0),
  status: String(post.status ?? "READY"),
  media: await toMediaResponse(post.media, signingConfig),
  mediaCount: Array.isArray(post.media) ? post.media.length : 0,
  createdAt: String(post.createdAt),
  updatedAt: String(post.updatedAt ?? post.createdAt),
  likeCount: Number(post.likeCount ?? 0)
});

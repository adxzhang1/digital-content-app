import type { Profile, ProfilePostDetail } from "@/features/profile/profile-data";

export type Creator = Omit<Profile, "counts" | "userId" | "bio"> & {
  userId?: string;
  bio?: string;
  topic?: string;
};
export type FeedPost = ProfilePostDetail & {
  profile: Creator;
  saved?: boolean;
  location?: string;
  clip?: string;
};

const artists = [
  ["Mia Reyes", "miareyes", "Photography", "Los Angeles, CA", "Still chasing the last few minutes of daylight.", "The camera that comes everywhere with me."],
  ["Miles West", "mileswest", "Music", "Berlin, Germany", "That moment just before the lights come on.", "Back to vinyl for the closing set."],
  ["Sofia Rossi", "sofiarossi", "Travel", "Positano, Italy", "I think I could stay here a little longer.", "Slow mornings on the Amalfi Coast."],
  ["Ren Aoki", "renaoki", "Style", "Tokyo, Japan", "The city gets louder when it rains.", "A midnight drive through Minato."],
  ["Luca Hill", "lucahill", "Outdoors", "Dolomites, Italy", "A 4 am alarm and a lake all to myself.", "Staying up to watch the sky turn."],
  ["Nia James", "niajames", "Art", "Brooklyn, NY", "A bigger canvas calls for a bigger brush.", "Up close with the first layer."],
  ["Kai Ellis", "kaiellis", "Outdoors", "North Shore, Oʻahu", "One more wave before the sun goes down.", "First ones in the water, last ones out."],
];

export function editorialUrl(id: number) {
  return `/editorial/${String(id).padStart(2, "0")}.webp`;
}

// Starter galleries are separate from real accounts. No fictitious counters,
// endorsements or subscriptions are created in the application's database.
export const collections: Creator[] = artists.map(([displayName, username, topic], index) => ({
  profileId: "orbit-" + username,
  userId: "orbit-" + username,
  username, displayName, topic,
  bio: "Orbit Originals · " + topic,
  image: { imageId: username, url: `/editorial/avatar-${index + 1}.webp`, width: 172, height: 172 },
}));

function photo(id: number): FeedPost {
  const index = id < 10 ? id - 1 : id - 10;
  const profile = collections[index];
  const postId = "orbit-" + id;
  const media = (id === 1 ? [1, 8, 9] : [id]).map((item, position) => ({
    mediaId: `orbit-photo-${item}`, type: "IMAGE", position, url: editorialUrl(item),
    width: item === 1 ? 935 : item < 8 ? 412 : 333,
    height: item === 1 ? 1666 : item < 8 ? 621 : 504,
  }));
  return {
    postId, profile, profileId: profile.profileId,
    caption: artists[index][id < 10 ? 4 : 5], location: artists[index][3],
    media, mediaCount: media.length, visibility: "PUBLIC", status: "READY",
    likeCount: 0, liked: false, createdAt: "",
  };
}

const motion: FeedPost = {
  postId: "orbit-motion",
  profileId: collections[5].profileId,
  profile: collections[5],
  caption: "Filament · A study of light and motion in a seven-second loop.",
  location: "Brooklyn, NY",
  clip: "/editorial/motion.mp4",
  media: [{ mediaId: "filament", type: "VIDEO", position: 0, url: "/editorial/motion.webp", width: 720, height: 1280 }],
  mediaCount: 1, visibility: "PUBLIC", status: "READY", likeCount: 0, liked: false, createdAt: "",
};

export const originals = [photo(1), motion, ...[2, 5, 3, 4, 6, 7, 10, 12, 15, 11, 13, 14, 16].map(photo)];

export const creatorUrl = (creator: Creator) =>
  creator.profileId.startsWith("orbit-")
    ? "/explore/?creator=" + encodeURIComponent(creator.username)
    : "/profiles/" + encodeURIComponent(creator.username) + "/";

export function uniqueCreators(profiles: Creator[]) {
  return [...new Map(profiles.map(item => [item.profileId, item])).values()];
}

// Visual subjects from the bundled galleries. Mia’s opening set also has
// the palm-lined street and the vintage car in its second and third frames.
const subjects = new Map([
  ["orbit-1", "LA sunset skyline golden hour palm trees red jacket portrait vintage car"],
  ["orbit-2", "DJ headphones club concert crowd lasers neon lights"],
  ["orbit-3", "pool terrace lemons umbrella sea Amalfi Coast"],
  ["orbit-4", "rain neon city street portrait leather jacket umbrellas night"],
  ["orbit-5", "mountains lake reflection sunrise hiking trail"],
  ["orbit-6", "artist painting studio mural ladder orange blue"],
  ["orbit-7", "sunset surfer surfing wave ocean barrel Hawaii"],
  ["orbit-10", "LA film camera vintage car red leather palm trees"],
  ["orbit-11", "DJ turntable vinyl record club music"],
  ["orbit-12", "lemons flowers boats sea hillside village Positano"],
  ["orbit-13", "sports car neon street night rain Tokyo Tower"],
  ["orbit-14", "camping tent mountains stars night sky Milky Way"],
  ["orbit-15", "abstract painting brush strokes texture blue orange"],
  ["orbit-16", "sunset beach palm trees surfers surfboards ocean Hawaii"],
  ["orbit-motion", "video abstract purple pink light animation"],
]);

function searchable(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036fʻʼ‘’']/g, "");
}

export function matches(post: FeedPost, search: string) {
  const { username, displayName, topic } = post.profile;
  const identity = searchable([username, displayName, topic].join(" "));
  const fields = [post.publicPreview];
  if (!post.locked) fields.push(post.location, post.caption, subjects.get(post.postId));
  const text = searchable(fields.join(" "));
  const query = searchable(search.trim().replace(/^@/, ""));
  // Keep short creator prefixes useful without matching “LA” in “last”.
  return query.split(/\s+/).every(term => identity.includes(term) ||
    (term.length <= 2 ? text.split(/[^\p{L}\p{N}]+/u).includes(term) : text.includes(term)));
}

// Anchor a gallery to a page boundary. When another page arrives, the first
// occurrence keeps its position and the most recent result supplies its data.
export function orderedFeed(posts: FeedPost[], extras: FeedPost[], firstId?: string | null, galleryStart = posts.length) {
  const byId = new Map<string, FeedPost>();
  for (const post of posts.slice(0, galleryStart)) byId.set(post.postId, post);
  for (const post of extras) if (!byId.has(post.postId)) byId.set(post.postId, post);
  for (const post of posts.slice(galleryStart)) byId.set(post.postId, post);
  const pinned = firstId && byId.get(firstId);
  if (pinned) byId.delete(pinned.postId);
  return pinned ? [pinned, ...byId.values()] : [...byId.values()];
}

# Discovery and follows

| Route | Viewer | Selection |
| --- | --- | --- |
| `GET /discover` | Anonymous | Recently published posts and locked cards |
| `GET /feed` | Onboarded | Same order, with access, hearts and saves checked for the viewer |
| `GET /feed?following=true` | Onboarded | Recent posts from followed creators |
| `GET /feed?orbitId=1` | Onboarded | Recent posts from the creators in the viewer’s first Orbit |
| `GET /me/subscriptions` | Onboarded | Up to 60 creators the viewer follows |
| `GET /creators/search?q=ari` | Anonymous | Creators whose handles start with `ari` |

The four feed options accept `limit` from 1 through 12 and default to 8.
They return `{ posts, nextCursor?, followingPage? }`. Each post includes a creator `profile`
without aggregate counts, `visibility`, `locked`, `liked`, `saved`, and
`commentCount`. Locked cards have empty captions and media. The subscriptions
list returns `{ profiles, nextCursor? }`. Pass a returned cursor unchanged
as the URL-encoded `cursor` with the same feed options to request the next page.
A stale index entry or a group with no eligible posts can produce an empty
page. Continue until there are no remaining positions.

## Following pagination

The server reads up to 12 currently followed creators per request in profile
key order. It merges their GSI1 timelines newest first. The browser takes
one page per group in turn. With up to 12 follows this gives a single
chronological timeline. Larger lists trade global recency for bounded reads
and broader coverage. A prolific account can still dominate its group's turn.

Only Following adds `followingPage: { nextGroup?, moreHere? }`. Use these
two optional cursors together for rotation.

1. Request `nextGroup` first when present. Save any `moreHere` for later.
2. When there is no new group, request the oldest unused `moreHere` from
   previously received pages. Keep appending new continuations in order.
3. Ignore previously requested positions, including on empty pages. Stop
   when neither option remains. The web client derives the queue from the
   viewer's current query cache. An empty timeline requires a manual request
   to advance, so it cannot start an unbounded series of automatic reads.

Each cursor fits the 512-character limit and describes one position. The API
keeps no per-session state. A continuation rechecks the viewer's current
follows and stops at the original group's upper profile key. If a new follow
displaces a creator, the split range resumes below the same post boundary.
Refresh to see newly published posts or additions above a position already
passed. Concurrent changes to follows and index updates are not a snapshot.

Clients that only use `nextCursor` retain the original sequential order,
finishing one group's archive before moving to the next. Use one strategy
for a whole session. Spotlight and Orbits always use `nextCursor`.

## Private Orbits

Use `GET /me/orbits` for the authenticated viewer’s shelf and the current public details of its creators. The Users table stores one item per occupied slot with `PK = ORBITS#<viewer user ID>` and `SK = ORBIT#<slot>`. Slots 1 through 8 enforce the account limit without a count query. The shelf lookup reads at most eight records plus a batch of up to 64 distinct creator profiles.

Create a collection with `PUT /me/orbits/{slot}`, a trimmed title of 1–36 characters, a theme (`ember`, `lunar`, `ocean` or `citrus`) and `profileIds` containing one to eight distinct creator IDs. Leave out `revision` when creating. Include the last returned revision on edits, and use `DELETE /me/orbits/{slot}?revision=…` to remove it. A conditional write prevents losing another device’s changes. On HTTP 409, reload the shelf and review the current version before retrying.

`orbitId` and `following=true` are mutually exclusive. The authenticated feed reads the requested slot consistently and merges at most eight GSI1 creator timelines. The browser renders bundled Originals separately. An unavailable slot returns no posts. An Orbit never grants access. Locked results omit captions and media just as in the global feed.

## Creator directory

Search by lowercase handle prefix without the leading `@`. The query `q`
accepts 2–32 letters, digits or hyphens, starting with a letter or digit.
`limit` defaults to 12 and supports 1 through 12. Results are in handle order.
Send the returned `nextCursor` as `cursor` with the same prefix. A short or
empty page can still have a cursor when an old pointer is filtered out.
Each result contains `profileId`, `username`, `displayName`, `bio` and an
optional signed avatar under `image`.

Account setup puts one small pointer in the same DynamoDB transaction as
the username reservation and profile. In ProfilesTable the partition key
is `SEARCH#<first two characters>` and the sort key is `USERNAME#<handle>`.
The only other attribute is `profileId`. Search uses a single key query
of up to 13 pointers. A complete handle on the first page also triggers a
direct username lookup so exact results include older accounts before
directory indexing. A strongly consistent batch checks at most 24 alias
and profile keys. Stale or mismatched entries are skipped before signing
avatars. A profile edit requires no additional directory writes.

### Optional indexing of older accounts

The deployment never migrates older accounts automatically. To add specific
existing handles to prefix results, select the intended AWS credentials and
set `AWS_REGION` and `PROFILES_TABLE_NAME` to the target stack's values.
Supply 1–50 explicit lowercase handles. This command reads DynamoDB and
shows the planned changes without writing.

```sh
node --import tsx orbit/packages/backend/scripts/index-creators.ts aria arlo
```

After checking the table, region and handles, insert `--apply` before the
first handle to write missing pointers. The operator needs `BatchGetItem`
for preview, plus `ConditionCheckItem` and `PutItem` for writing. Each insert
checks the current alias and profile in its own transaction. Existing pointers,
including conflicts, are never overwritten. A concurrent change can stop the
command after earlier handles succeeded. Rerun the preview to see what remains.

## DynamoDB queries and bounds

Publication sets sparse `PostsTable` index keys for explicitly selected
`PUBLIC`, `FOLLOWERS` and `MEMBERS` audiences. Older posts without an audience
remain outside discovery. The GSI2 partition is one of `FEED#0` through
`FEED#3`, chosen by a stable hash of the post ID. The sort key is
`POST#<createdAt>#<postId>` like GSI1. Changes to shard count or hash need a
migration. Each request merges four descending, keys-only queries and uses
the last emitted key as an exclusive boundary for all shards. Newer posts
become visible on refresh after index propagation.

Following reads the viewer's `SUBSCRIPTION#` keys consistently, including one
lookahead item. It queries at most 12 GSI1 partitions with `limit + 1` items
each. These queries return only post keys to the handler. GSI1 projects all
attributes in storage, so its read footprint depends on full index item sizes.
Rotation requires no extra queries per page and no writes per follower.

Candidate keys never authorize access. Strongly consistent base-table
batches recheck current publication, creator and viewer permissions before
signing media. Private responses specify `no-store`. Public discovery allows
a 15-second cache. Cursors are positions only. All viewer partitions come
from the gateway authorizer.

Public profile totals count at most 100 recent published posts and read at
most two DynamoDB pages. A `counts.partial` flag marks those numbers as
lower bounds. They are unsuitable for payout calculations.

## Local verification

Run `node --import tsx --test orbit/packages/backend/src/{lib,handlers}/*.test.ts`
from the repository root. Feed tests stub AWS calls and exercise signing with
an ephemeral key. They do not simulate production load.

## Local performance regression check

Run from the repository root after installing dependencies. The script calls
the feed handler in process. Both DynamoDB and Parameter Store clients are
intercepted locally. It needs no credentials, sends no network requests and
does not deploy anything.

```sh
node_modules/.bin/tsc -p orbit/packages/backend/scripts
node --import tsx orbit/packages/backend/scripts/benchmark-discovery.ts
```

An optional final argument sets the measured page count per mode, from 20
through 1,000. The default of 72 traverses the entire synthetic Following
feed once. Longer runs restart that feed after its last cursor.

The fixture represents 100,000 profiles with 12 posts each. It stores
1.2 million ordered ranks across the four discovery shards. It generates
the profile indexes and matching rows on demand. Half of posts are public,
one quarter require following and one quarter require membership. Half
are single images, one quarter are three-image sets and one quarter are
videos with HLS and a poster. The viewer follows 48 creators and holds six
memberships. The simulation reverses each batch of records before returning it.

The script checks every post's expected position, audience, caption, media,
like and bookmark state, and checks signed links and cursor exhaustion. It
fails on unexpected database operations, missing strong batch reads or pages
exceeding the expected query, row, batch and key limits. It uses a temporary
RSA key and the application's real media signing code.

### Reference run

These results came from Node 24.17.0 on macOS arm64, with eight warm-up pages
then 72 measured pages per mode and eight posts per page. Counts are averages
per page. Batch keys include misses.

| Mode | Pages/s | p50 ms | p95 ms | Query calls | Query rows | BatchGet calls | Batch keys | Signed URLs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Public discovery | 122.8 | 8.12 | 8.64 | 4 | 36 | 2 | 16 | 15 |
| Signed-in discovery | 113.8 | 8.33 | 11.69 | 4 | 36 | 3 | 38 | 15.5 |
| Following | 88.2 | 11.28 | 12.12 | 13 | 83.19 | 2.83 | 38 | 21 |

Following makes one follow-list query plus twelve creator queries per page
in this fixture. It also signs more URLs because the viewer has access to
more creators. A 216-page repeat passed the same correctness and read limits.
Use the read limits as regression signals. Local CPU timings vary across runs.

Timings cover a single sequential caller, including the in-memory lookups,
signing and JSON serialization. Pages per second divides measured pages by
summed handler time. Percentiles use nearest rank. Fixture setup, caller-side
validation, cold starts, Lambda CPU limits, network time, authorization,
media transfer, index lag, retries, concurrent viewers and traffic skew
are excluded. The data volume describes synthetic records. Logical reads
cannot establish DynamoDB capacity or cost. For sizing,
measure consumed capacity with representative item sizes and compare endpoint
latency, throttles and concurrent executions in a separately budgeted
staging load test before increasing production traffic.

## Local sessions with uneven publishing

Run the following from the repository root. It exercises the same feed
handler and local SDK doubles, plus the web client's actual cursor selector.

```sh
node --import tsx orbit/packages/backend/scripts/benchmark-discovery-sessions.ts
```

This deterministic stress case has 120,000 synthetic profiles and 1,198,800
posts. One profile in every thousand publishes 7,992 posts, together making
up 80% of posts. Each other profile publishes twice, in reverse profile key
order to expose sorting bias. Twelve older profiles have no posts eligible
for discovery. The mixed case puts a prolific creator and 11 occasional
creators first, with 84 more prolific creators in later groups.

Each row covers one authenticated session through 48 cards, including locked
ones, at the default eight per page. The newest column counts matches with
the 48 most recently published eligible cards across all relevant profiles.
Queries include follow lookups. Index rows count GSI results, including
repeat reads. Keys count strongly consistent batch requests by item, including
misses. The script also prints the number of batch calls and empty pages.

| Session | Order | Pages | Queries | Index rows | Keys | Creators | Newest |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Spotlight | Global | 6 | 24 | 216 | 228 | 48 | 48 |
| 12 prolific | Rotation | 6 | 78 | 648 | 228 | 12 | 48 |
| 96 prolific | Sequential | 6 | 78 | 648 | 228 | 12 | 5 |
| 96 prolific | Rotation | 6 | 78 | 648 | 231 | 48 | 38 |
| Mixed | Sequential | 6 | 78 | 186 | 162 | 1 | 0 |
| Mixed | Rotation | 6 | 78 | 571 | 222 | 41 | 33 |
| 96 occasional | Sequential | 6 | 78 | 96 | 228 | 24 | 0 |
| 96 occasional | Rotation | 6 | 78 | 144 | 228 | 48 | 16 |
| 12 legacy first | Sequential | 9 | 117 | 144 | 300 | 24 | 0 |
| 12 legacy first | Rotation | 7 | 91 | 168 | 252 | 48 | 24 |

The mixed case illustrates why query counts alone can mislead. Rotating
into busier groups tripled index rows for the same 78 calls. Increasing
page size to 12 in the 96-prolific case reduced queries from 78 to 52,
but index rows fell only from 648 to 624 and newest matches fell from
38 to 24. The web app keeps the eight-card default.

The script checks complete traversal of 138 eligible posts from 81 follows
and two edits between requests. Removing the first of 13 follows caused
one skip under sequential paging. Inserting an earlier follow among 12
caused one repeat. Rotation passed both cases without skips or repeats.
Other assertions cover access controls, cursor size, uniqueness, chronological
order per creator, query bounds and creator coverage. This is a test of
logical work in deliberately skewed sessions. It does not measure actual
traffic distributions, hosted throughput, billed units or media delivery.

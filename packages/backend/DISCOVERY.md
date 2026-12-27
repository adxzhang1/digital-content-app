# Discovery and follows

| Route | Viewer | Selection |
| --- | --- | --- |
| `GET /discover` | Anonymous | Recently published posts and locked cards |
| `GET /feed` | Onboarded | Same order, with access, hearts and saves checked for the viewer |
| `GET /feed?following=true` | Onboarded | Recent posts from followed creators |
| `GET /me/subscriptions` | Onboarded | Up to 60 creators the viewer follows |

The three feed options accept `limit` from 1 through 12 and default to 8.
They return `{ posts, nextCursor? }`. Each post includes a creator `profile`
without aggregate counts, `visibility`, `locked`, `liked`, `saved`, and
`commentCount`. Locked cards have empty captions and media. The subscriptions
list returns `{ profiles, nextCursor? }`. Pass a returned `nextCursor` unchanged
as the URL-encoded `cursor` with the same feed options to request the next page.
Only absence of a cursor marks the end. A stale index entry or a group with
no eligible posts can produce an empty page.

## DynamoDB queries and bounds

Publication sets sparse `PostsTable` index keys for explicitly selected
`PUBLIC`, `FOLLOWERS` and `MEMBERS` audiences. Older posts without an audience
remain outside discovery. The GSI2 partition is one of `FEED#0` through
`FEED#3`, chosen by a stable hash of the post ID. The sort key is
`POST#<createdAt>#<postId>` like GSI1. Changes to shard count or hash need a
migration. Each request merges four descending, keys-only queries and uses
the last emitted key as an exclusive boundary for all shards. Newer posts
become visible on refresh after index propagation.

Following reads the viewer's `SUBSCRIPTION#` keys consistently. It queries
GSI1 for up to 12 followed creators per request, in stable profile key order,
and merges their posts newest first. It finishes one group before the next.
Users following more than 12 creators see these groups sequentially. This
bounds reads without copying each post to every follower. For large follow
graphs, benchmark that tradeoff before moving to asynchronous fan-out.

Candidate keys never authorize access. Strongly consistent base-table
batches recheck current publication, creator and viewer permissions before
signing media. Private responses specify `no-store`. Public discovery allows
a 15-second cache. Cursors are positions only. All viewer partitions come
from the gateway authorizer.

Public profile totals count at most 100 recent published posts and read at
most two DynamoDB pages. A `counts.partial` flag marks those numbers as
lower bounds. They are unsuitable for payout calculations.

## Local verification

Run `node --import tsx --test packages/backend/src/{lib,handlers}/*.test.ts`
from the repository root. Feed tests stub AWS calls and exercise signing with
an ephemeral key. They do not simulate production load.

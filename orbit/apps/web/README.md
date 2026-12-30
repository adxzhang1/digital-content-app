# Orbit web app

Run commands from the repository root. See [local setup](../../../README.md#run-locally) for prerequisites. The web app uses the five public variables in [.env.example](.env.example). Next embeds those values when building. Rebuild after switching stages.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Develop with hot reload at localhost port 3000. |
| `npm run build -w web` | Generate the static export at `orbit/apps/web/out`. |
| `npm run start -w web` | Preview the last export on 127.0.0.1 port 3000. Set `PORT` to change the port. |
| `npm run test:web` | Run local unit tests. |
| `npm run test:e2e` | Run installed Chrome against the local dev server on port 3030. |
| `npm run test:export` | Run the same suite against a fresh preview server on port 3031 after building. |

## Routes and data

Spotlight at `/` supports vertical snap scrolling, arrow keys and a numbered contents index. The index lists up to 12 loaded posts per page. Opening a dialog pauses playback, and closing it resumes a clip only if playback was requested. Photo sets scroll horizontally. `/?tab=following` selects followed creators. Press Command+K or Ctrl+K in the feed to search Explore. It combines local matches with paginated handle-prefix queries. Topic filters apply to curated galleries.

Private feeds live at `/orbits/`. Guests can combine Originals on this device. Signing in offers an explicit import that copies a guest selection. Account Orbits live in DynamoDB. The same `/?orbit=1` URL resolves independently for each viewer. Named starter selections like `/?orbit=sunset` use the bundled catalog. The [discovery guide](../../packages/backend/DISCOVERY.md) covers access and conflict handling.

When a photo set has focus, the left and right arrow keys move between photos. Home and End jump to the first and last photos. The current position is announced to screen readers. The Playwright suites check keyboard navigation and run axe-core on ten guest routes and three dialogs at 390×844, 568×320 and 1440×900. These automated checks supplement manual testing with assistive technology.

`/activity/` lists recent follows, likes and comments for the signed-in creator. It reads on demand. The browser does not poll for notifications. `/saved/` shows a private library with list and grid views.

Guests can read common questions at `/help/`. Onboarded accounts can submit private requests and read replies. See the [support guide](../../packages/backend/SUPPORT.md) for retention, manual review and operator access.

CloudFront serves exported profile and post shells for `/profiles/{username}/` and `/profiles/{username}/posts/{postId}/`. The browser resolves the actual URL on hydration. The local preview loads the [same routing function](../../infra/lib/web-router.js). Keep these rewrites in sync with static route generation.

Studio lives at `/me/`. Drafts are scoped to the current creator in IndexedDB. Publishing also saves a recovery copy by default. Creators can disable this in the composer. They survive sign-out on that browser and can be lost if the browser clears storage. Originals use local storage scoped by account or guest. Interactions on real posts go to the API. Memberships and following are at `/me/subscriptions/`.

## Private previews and history

Spotlight remembers the selected post separately for each browser history entry. History holds a random handle. The post ID stays in the session query cache, so signing out or evicting the entry discards the selection. An explicit link can still open a post subject to the current viewer's access.

The API authorizes each media grant. The client uses the earliest signed photo or video deadline to stop displaying protected work while a renewal is pending. It also closes the discussion and removes the private caption. A creator's separate public preview may remain. A missing discussion triggers one check of the post. A single missing reply does not invalidate the entire discussion.

Explore, Contents and Saved each track one deadline for the list. Expiry alone makes no request for those lists. The active viewer handles its own renewal. On a profile grid, visible tiles can renew thumbnails together in batches of up to 24. Opening a saved link checks the post again. Removing an expired bookmark still works.

Use the mocked browser tests to exercise these boundaries without waiting for live links to expire.

```sh
npm run test:e2e -- orbit/e2e/access-cache.spec.ts orbit/e2e/discover-expiry.spec.ts orbit/e2e/comment-access.spec.ts orbit/e2e/profile-grid-expiry.spec.ts orbit/e2e/saved-privacy.spec.ts
```

## Mobile checks

Use an iPhone simulator with Safari and a local build accessible from the simulator. See the [XCUITest guide](../../e2e/ios/README.md) for the automated rotation and app switching checks. The guest links `/?post=orbit-1` and `/?post=orbit-motion` exercise the photo and video viewers without publishing media.

- Swipe horizontally and vertically, rotate in both directions and check that the same post stays visible. Check the top and bottom actions with Safari's toolbars visible.
- Switch through Home and another app, then return to a playing clip. Repeat with a manually paused clip. Verify that reduced motion prevents automatic playback of the sample.
- Try the Explore keyboard and filters, browser history, sign-in return routes and a long caption. Open and dismiss a sheet with the keyboard shown.
- Sign out after following a full-page creator link from a restricted post. Use Safari Back through the profile and original feed. Check that the guest sees only the appropriate public preview and lock. Repeat while staying signed in to check that ordinary Back still preserves position.
- On a test moderation notice, open an appeal, cancel Safari's address bar, then tap **Insert case ID** once. Check that the reference appears once in the draft and stays out of the URL. Discard the draft without sending it.
- With a development account, save a draft, reload, reopen it, change the audience and verify access with a second account. Test real uploads sparingly because processing can incur cloud charges.

Never put Firebase Admin credentials, Stripe keys or CloudFront signing keys into public environment variables. Use [the release procedure](../../infra/README.md) to publish an export.

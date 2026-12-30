# Optional Safari simulator tests

These XCUITests run the web app in Mobile Safari on a Mac with full Xcode 16 or newer and an iOS 18+ simulator runtime. Use a dedicated, already booted iPhone simulator with its default name, English language, portrait lock off, Reduce Motion off and Safari setup complete. Use a signed-out Safari profile. Existing likes and saves on the gallery can stay in place. The tests open tabs, rotate the device, briefly switch to Settings and return to Safari. They leave the device running.

For a full keyboard pass, focus the Safari address field on the test iPhone and check that the letter keys appear. If you see only a toolbar, use **Device → Keyboard → Toggle Software Keyboard** in Device Hub or Simulator. Dismiss the address field before starting. Restore the previous keyboard setting when done.

## Guest flows

Start the [local app](../../../README.md#run-locally) from the repository root with `npm run dev -w web -- --hostname 127.0.0.1 --port 3030`. In another terminal, use the UDID of your test iPhone.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl list devices booted
ORBIT_SIM_UDID='<test iPhone UDID>' ./orbit/e2e/ios/run.sh
```

Set `ORBIT_BASE_URL` to override the default `http://127.0.0.1:3030/` with a trusted Orbit origin. The site can make normal guest reads from its configured API. To run the same guest tests against a fresh temporary export and a loopback API, install repository dependencies and run `ORBIT_SIM_UDID='<test iPhone UDID>' ./orbit/e2e/ios/run.sh --guest-fixture` instead.

The gallery check verifies rotation, the five action targets inside the current card, and the visible creator after switching apps. It checks that the like and save labels agree with their pressed states and remain unchanged throughout. It swipes to the second photo, checks Safari’s accessible photo position across rotation and an app switch, then swipes back to the first photo. It verifies the browser visibility notice and rotates while editing an unsaved guest note to check that the keyboard dismisses and the draft stays visible. The clip check uses Safari accessibility labels to distinguish active playback, intentional pause, and automatic resume in both orientations.

Explore checks that a landscape search field stays visible above the keyboard or dismisses it with guidance if there is too little space. It verifies that returning to portrait restores the original page scale and opens a matching Orbit Original from search.

Only the temporary guest fixture creates a local orbit. It checks that consecutive creator taps keep their positions, the keyboard leaves the search result and Create button usable, and the selection survives clearing search, rotating and switching apps. Back in landscape, the keyboard must be gone and both fields and Create must be reachable. After saving and reopening the orbit, it verifies that the creator removal and close buttons are reachable and that an unchanged lineup cannot submit again.

## Signed-in creator fixture

With the repository dependencies installed, run the following from the repository root. No running web server or cloud credentials are needed.

```sh
ORBIT_SIM_UDID='<test iPhone UDID>' ./orbit/e2e/ios/run.sh --fixture
```

The fixture builds a separate static export in a temporary directory and starts a one-use server on a random loopback port. It ignores `ORBIT_BASE_URL`, uses Firebase's emulator transport with a local stub for sign-in and account lookup, and restricts browser requests to the same origin. The fixture API returns sample creator data and rejects writes.

The Studio test opens the public profile, edits the bio, rotates the phone, verifies that Close is still reachable and discards the edit. Reopening the editor must show the original bio. It then saves and edits a text draft in Safari's local IndexedDB and checks Insights, Activity and Saved. It verifies that a public preview stays above the keyboard and survives an app switch, keyboard dismissal and draft restoration, then disappears when the audience changes to Public. It rotates the phone while editing a draft and a private support reply. Canceling navigation preserves the unsent reply. After sign-out it uses Safari Back to check that the private conversation stays hidden, then checks that the saved post disappears.

The discussion test opens a two-post creator feed from the list layout of Saved, using the same routing function as CloudFront. It checks the comment field and send control against Safari's keyboard toolbar. Rotating, switching apps, reading the full caption and reopening the thread must preserve its text. A swipe to the second post must show an empty composer there. Closing the viewer must restore the Saved list.

The Activity test opens a synthetic hidden-post notice alongside a like. It filters to Notices, opens Case details, follows Appeal decision and checks Safari’s address bar for the exact Help path and appeal category. After cancelling the address bar, the first tap on Insert case ID must insert the reference exactly once as Safari regains focus. The test checks the address again before signing out.

The runner fails if it sees an attempted comment or support submission. These tests do not exercise real account verification, uploads, billing or cloud persistence.

## Moderator fixture

```sh
ORBIT_SIM_UDID='<test iPhone UDID>' ./orbit/e2e/ios/run.sh --moderation
```

This run uses a separate loopback export with one synthetic comment report. Only the local account response for this run includes moderator access. The test opens the queue, reviews the comment, cancels a dismissal and checks access after sign-out. It exercises rotation and app switching in Safari. The local review endpoint accepts inspection requests. Decision submissions are blocked and fail the test. The test never requests a real grant.

## Retry a single case

Append `--case NAME` after the optional fixture flag. The name matches the result bundle without its `.xcresult` extension. Omitting the selector runs the full suite for that mode.

| Mode | Available cases |
| --- | --- |
| Hosted guest | `orbit-1` (gallery), `orbit-motion` (video), `search` (Explore) |
| `--guest-fixture` | `orbit-1`, `orbit-motion`, `search`, `editor` |
| `--fixture` | `creator`, `discussion`, `notices` |
| `--moderation` | `moderation` |

```sh
ORBIT_SIM_UDID='<test iPhone UDID>' ./orbit/e2e/ios/run.sh --case search
ORBIT_SIM_UDID='<test iPhone UDID>' ./orbit/e2e/ios/run.sh --fixture --case discussion
```

If Xcode repeatedly waits about 60 seconds for an animation notification on each tap, keep the original result and stop the stalled run. Check that the dedicated simulator has no unsaved work, then close only Safari there using the app switcher. Retry the affected case in the same mode. For hosted tests, keep the same `ORBIT_BASE_URL`. The runner never restarts the device or quits Safari. Leave simulator data and other devices intact. Review any failed assertions even if a retry passes.

## Evidence

To inspect screenshots, open each `.xcresult` bundle in the temporary directory printed by the script. Xcode may also capture recordings, so keep the results private.

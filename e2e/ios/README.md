# Optional Safari simulator tests

These XCUITests run the web app in Mobile Safari on a Mac with full Xcode 16 or newer and an iOS 18+ simulator runtime. Use a dedicated, already booted iPhone simulator with its default name, English language, portrait lock off, Reduce Motion off and Safari setup complete. Use a fresh signed-out Safari profile. The two tests open tabs, rotate the device, briefly switch to Settings and return to Safari. They leave the device running and make no account, content, payment or Settings changes.

Start the [local app](../../README.md#run-locally) from the repository root with `npm run dev -w web -- --hostname 127.0.0.1 --port 3030`. In another terminal, use the UDID of your test iPhone.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl list devices booted
ORBIT_SIM_UDID='<test iPhone UDID>' ./e2e/ios/run.sh
```

Set `ORBIT_BASE_URL` to override the default `http://127.0.0.1:3030/` with a trusted Orbit origin. Both tests use built-in Orbit Originals. The site can make normal guest reads from its configured API.

The gallery check verifies rotation, the five action targets inside the current card, and the visible creator after switching apps. It also rotates while editing an unsaved private note to check that the keyboard dismisses and the draft stays visible. The clip check uses Safari accessibility labels to distinguish active playback, intentional pause, and automatic resume. To inspect screenshots, open either `.xcresult` bundle in the temporary directory printed by the script. Xcode may also capture recordings, so keep the results private.

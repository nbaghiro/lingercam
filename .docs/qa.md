# Launch QA

The [14 staging tickets](https://linear.app/galleo/project/lingercam-launch-qa-7d0c89b19103/issues) own 125 checks. Keep an issue partly automated while a required observation depends on a device, operator, provider or unresolved decision. A green browser job alone cannot clear a native requirement.

## Test evidence

Use the commands in [the README](../README.md) on the same revision. The browser job runs the exported build separately from the split API and worker suite. Native CI boots a development build on each platform. CI compares the [required journeys](journeys.md) with the cases it actually ran on each platform. The artifact lists each case by primary owner, name, duration, revision and outcome. Missing, unexpected, duplicated, skipped and retried cases fail the job. Debug screenshots, traces and mail can contain temporary credentials. Keep them local. The native build uses development claims and sample camera inputs.

Before release, run `pnpm test:staging` and record the deployment revision, app build, OS, device and test time. It checks the API and dependencies, live review invite, CORS, site and join rewrite. A passing check still needs a disposable round trip through the worker, object store and delivery providers. Use [device testing](device-testing.md) and [deployment](deployment.md). Avoid destructive exercises on shared review accounts.

## Evidence by ticket

Names below refer to Maestro flows under `apps/app/flows`, browser specs in `apps/app` and `apps/site`, and API or core tests beside their implementations. Run the full native suite for a release. The final column lists open checks even if all named tests pass.

| Issue and steps | Repeatable evidence | Remaining acceptance |
| --- | --- | --- |
| [LCM-1](https://linear.app/galleo/issue/LCM-1) 1–12 | `account`, `signin-limits` and `events-offline` cover invalid email, Mailpit codes, stale and consumed codes, resend, naming, offline entry, throttling and session expiry. API accounts, limits and review tests cover expiry, cleanup and fixed codes. | Verify real mail and the signed review login. A restart preserves the rolling review lock. Test the limit on a disposable local identity only. |
| [LCM-2](https://linear.app/galleo/issue/LCM-2) 1–7 | `host`, `events-offline`, `events-large` and `account` cover groups, menus, stale cards, draft return, footer position and large-text navigation. | Inspect maximum text on a narrow phone for title and chip overlap, contrast and status-bar clearance after Android activity recreation. |
| [LCM-3](https://linear.app/galleo/issue/LCM-3) 1–10 | `notify`, `signout-uploads`, `delete-account`, native invite, uploads, site and accounts cover sign-out, identity isolation, account removal, guest revocation, original recovery and object removal. | Validate Settings return with real notification permission. Rehearse support identity verification, export, deletion and retained purchase records with the operator. |
| [LCM-4](https://linear.app/galleo/issue/LCM-4) 1–11 | `host`, `create-cover`, `create-past-end`, `account` and `pricing` cover drafts, editing, publication, picker failure and paid options. Core events tests cover rules and zones. | Compare looks and cover rendering, check a physical picker interruption and the agreed defaults for manually edited occasions (D8). |
| [LCM-5](https://linear.app/galleo/issue/LCM-5) 1–7 | `pricing`, `create-included`, `manage` with a waiting browser guest, guest race, late join, pricing and billing tests cover the tier, add-on, final seat, reentry and upgrade within 15 seconds. | Verify one full-event push on a registered phone and actual sandbox purchases with signed store products. |
| [LCM-8](https://linear.app/galleo/issue/LCM-8) 1–10 | `guest`, `join-edges`, native QR with two guests, guest and home specs cover invite states, codes, name entry, denial, retries and link rewrites. | Time a real scan to capture on installed and uninstalled devices. Check signed links and the return from OS camera settings. |
| [LCM-9](https://linear.app/galleo/issue/LCM-9) 1–10 | `camera` and `guest` exercise the shutter, flash controls, countdown, allowance and thumbnail. | Check lens switching, zoom, live look, flash output, brightness restoration, sound, haptics and five-minute auto-lock on real phones. |
| [LCM-10](https://linear.app/galleo/issue/LCM-10) 1–7 | `uploads`, `uploads-restart`, `signout-uploads`, browser uploads and API shots cover queued originals, repeated acknowledgments, interrupted PUT, restart and download. Server time corrects device skew. A late capture dated before membership beyond the allowed clock tolerance is refused. | Test a locked iPhone over a real network change, low storage and Photos permissions. Check a consented capture for location metadata after the deployed processing path. |
| [LCM-11](https://linear.app/galleo/issue/LCM-11) 1–8 | Guest, home and exported uploads exercise camera use, tab suspension, offline reload, service-worker replacement, wake lock and browser-specific instructions. | Check Safari, Android Chrome and embedded browsers on physical devices. Verify orientation, interruption by another app and actual camera release. |
| [LCM-12](https://linear.app/galleo/issue/LCM-12) 1–9 | `manage`, guest and uploads cover restrictions, edits, host capture, ending an open camera, deletion and the joined guest's copy. On Android, copy invites from two distinct events, paste each into an unsaved title and confirm the original title survives. Events and core tests cover schedule changes. | Resolve D9 and D10 for earlier closing and post-reveal edits. Confirm schedule notifications on devices. |
| [LCM-13](https://linear.app/galleo/issue/LCM-13) 1–10 | `moderation`, `gallery`, gallery reports, access revocation, refused uploads, support and limits tests cover moderation and removal. | Rehearse report handling and suspension recovery with support. Check physical reinstall identity and the iPhone photo menu (F110, D12). |
| [LCM-14](https://linear.app/galleo/issue/LCM-14) 1–7 | `developing`, `people`, guest countdowns and activity tests cover totals, overflow, timing, scheduling and dismissal logic. | Verify spoken grouping and large text on the 1,500-photo event. Observe actual Lock Screen and Dynamic Island transitions, including disabled activities and suspension. |
| [LCM-16](https://linear.app/galleo/issue/LCM-16) 1–8 | `reveal`, reveal and guest specs cover delayed photos, right-away arrivals, API and worker restart across the deadline, one transfer email, and first-view suppression. API tests exercise the ten-minute alert boundary. Core reveal covers DST. | Check real notification entry, Reduce Motion and haptics. Verify late-alert delivery and next-morning scheduling on a signed build. |
| [LCM-17](https://linear.app/galleo/issue/LCM-17) 1–9 | `gallery`, `gallery-error`, `people`, `like-offline` and browser gallery cover paging, return position, keyboard navigation, rollback, removal while viewing, and automatic and explicit image retry. | Check pinch, swipe, haptics, People and save/share affordances on real phones, including the iPhone moderation follow-up. |

Use a fresh signed install and an upgrade retaining a session. With Safari and Chrome as separate guests, create and join, take photos offline, reconnect, edit, moderate, reveal and check visibility. Repeat deletion on a separate disposable event. Record the successful run links and the outstanding observations against the corresponding rows. Keep recap and saving or sharing sign-off with LCM-18 and LCM-19.

## Pull requests in review

These four issues are separate from the 14 in staging. The combined suite requires 234 split browser cases, 32 export cases and 30 journeys on each mobile platform. A green run covers the checks below. Record the remaining observations against a specific build.

| Issue | Repeatable evidence | Remaining acceptance |
| --- | --- | --- |
| [LCM-7](https://linear.app/galleo/issue/LCM-7) | `invite`, `host`, `manage`, the two-guest QR journey, browser links and API previews cover invitations through the join cutoff. | Scan a printed card and a phone screen with another phone. Check print alignment and real message previews on the deployed domain. |
| [LCM-18](https://linear.app/galleo/issue/LCM-18) | `gallery` and `recap` cover playback and Reduce Motion. Browser checks cover delays, failed and hidden photos, renewal, navigation and wake locks. | Check motion, hold gestures and auto-lock on a real phone using a release build. |
| [LCM-19](https://linear.app/galleo/issue/LCM-19) | `photo-access`, `gallery`, browser downloads, share retries, archive contents and native file tests cover single and bulk saves. | Verify real iOS access levels, album contents, large text, Safari Save Image and delivery into another app. |
| [LCM-20](https://linear.app/galleo/issue/LCM-20) | `joined`, guest browser tests and API tests cover grouping, offline storage, removal, transfer, reconnect and archived events. | Confirm a real mailbox transfer between devices, installed-app link routing and retention in mobile Safari. |

## Historical walkthrough

> Historical review. The [app and follow-up captures](https://github.com/nbaghiro/lingercam/tree/4b0f98d/.docs/vision/shots) are preserved with the code they describe. Keep new captures in the ignored scratchpad or a CI artifact.

This list covers a full pass over the iOS app as host and guest, the guest web app and the site.
Each item says what to do and what should happen. Mark anything that doesn't match the design in
`../smallwares/.scratchpad/linger/index.html`, including type sizes, spacing and copy.

## Before you start

- Node 26 is on the path (`nvm use` reads `.nvmrc`); the site won't start on an older Node.
- Docker services are up (`docker compose ps` shows linger-pg, linger-s3 and linger-mail healthy).
- The API runs with `pnpm --filter api dev` (8171), Metro with `pnpm --filter app start` (8173) and
  the site with `pnpm --filter site dev` (8170).
- The seed was run within the last few hours (`pnpm --filter api seed`). MAYA3X stays live for 4
  hours after a seed.
- Mailpit is open at http://localhost:8176 for sign-in codes.
- For a second guest, use the web app at http://localhost:8173 in a private window, or a second
  simulator if one is free.
- On the Android emulator, forward the ports first, so the app reaches the API, Metro, storage,
  the site and Mailpit: `for p in 8170 8171 8173 8174 8176; do adb reverse tcp:$p tcp:$p; done`.
  The first link opened in Chrome shows its welcome screen once; choose "Use without an account".

Useful commands, with `<udid>` the iPhone 17 Pro simulator:

```sh
xcrun simctl openurl <udid> linger://j/MAYA3X   # join as a guest
xcrun simctl openurl <udid> linger://e/EMMADN   # open the revealed wedding
xcrun simctl privacy <udid> reset all app.lingercam   # ask for permissions again
```

## Brand and first launch

- [ ] The home screen icon is the two-circle mark in Paper on Night, and the name under it reads
      "Linger".
- [ ] A cold launch shows the mark centred on Night, then the welcome screen without a white flash.
- [ ] The welcome screen reads "Every guest gets a camera. Everyone gets the night." with "Continue
      with email" as the only sign-in.
- [ ] Titles use Newsreader and controls use Pretendard. Candle (#E9C99A) is the only accent.

## Host on iOS

Sign-in and account

- [ ] "Continue with email": enter an address, a 6-digit code arrives in Mailpit, entering it signs
      you in.
- [ ] A wrong code shows an error; after 5 wrong tries the code stops working.
- [ ] Sign out from Settings, then sign in with email as demo@lingercam.app and the code 000000
      (development only): it's Alex Morgan, and no email arrives in Mailpit.
- [ ] Settings shows "Signed in as demo@lingercam.app", the name, notifications, the support,
      privacy and terms links (they open the site's pages on 8170, not a 404) and the version.
- [ ] With two photos still uploading (stop the API, take two), Sign out warns "2 photos are still
      uploading. Sign out anyway?". On Android, Back closes the question.

Events list

- [ ] "Your events" lists the power host's 17 events as cover cards in six groups, in this order:
      Live now, Coming up, Waiting for the reveal, Drafts, Revealed and Past. Only the live chip
      has the Candle dot.
- [ ] The Tofino draft says "Not live yet. Finish setting it up to get the code." and tapping it
      reopens setup.
- [ ] Pull to refresh works. With the API stopped, a refresh keeps the list and says "Couldn't
      refresh. Showing what was loaded earlier." under the header; a relaunch shows "Your events
      couldn't be loaded." with Try again, which loads the list once the API is back.
- [ ] Long-press a live event: Show code, Share link, Manage and Delete event (on Android in a
      sheet that Back closes). On a revealed event there's no Show code, and Share link says the
      photos are on LingerCam. Long-press the draft: Delete draft, which asks "Delete this draft?".
- [ ] After creating an event and closing the invite, the new event is on screen, above "New event".
- [ ] Discarding a half-made event, even after its name step, leaves the list where it was.
- [ ] At the largest text size, card titles and lines wrap rather than cut off, and the chip sits
      above the title. On a card without a cover, the occasion icon sits above the title too.

Create an event

- [ ] "New event" opens step 1, "What are we capturing?", with the five occasions in duotone icons.
      Wedding fills in Next morning, 24 shots, Mono and Up to 80 guests; Trip fills in When it
      ends, 36 shots, Natural and Free. After a change by hand, another occasion keeps it.
- [ ] Step 2, "What's it called?": the placeholder matches the occasion, a long name wraps, the
      date and end pickers open, an end before the start shows "The end needs to be after the
      start." (Android only: the iOS picker can't go before the start), and a cover photo can be
      chosen, removed and changed.
- [ ] A date more than three days out shows a Time zone row with the phone's zone. Its sheet
      leads with the current zone (ticked), searches every zone ("nuuk" finds Nuuk), and says "No
      time zone matches that. Try the nearest big city." when nothing does.
- [ ] With storage stopped (`docker stop linger-s3`), a new cover shows "The cover couldn't be
      uploaded. Try another photo." above the tile, and the tile goes back to the last cover that
      uploaded. `flows/create-cover.yaml` checks the same with `POST /v1/dev/refuse-covers`. If
      the failure lands after the host has moved on, Start my film goes back to step 2 to show it.
- [ ] Step 3, "How should it work?": each reveal mode updates the note under it, the shots slider
      moves through its stops, and "Only me" shows the host-only note.
- [ ] Step 4, "Pick a look": Natural, Warm '98 and Mono previews differ visibly on the photo.
- [ ] Step 5, "How many guests?": the five tiers with "Popular" on 80, the unlimited add-on, and
      the button reads "Start my film" for free or "Start my film for $X" for a paid tier.
- [ ] Back steps keep what you entered. The progress line advances per step.
- [ ] A paid tier completes through the development claim and the event goes live.
- [ ] The invite card reads "Your film is ready" with a scannable QR code. Scan it with a phone
      camera or the simulator's camera; it should open `localhost:8173/j/<code>`.
- [ ] "Print table cards" opens the print preview with four cards on one page, each with the mark,
      the code and the rules, and a margin around them. `flows/invite.yaml` checks the page count.
      "Share link" opens the share sheet with the join message.
- [ ] "Done" returns to the list with the new event at the top.

Hosting a live event

- [ ] Open MAYA3X from the list: cover, title, stats (Left, To reveal, Revealed), "Open camera",
      "Show code" and the developing tiles. No photo is visible before the reveal.
- [ ] "People ›" opens the people sheet with names and when they joined.
- [ ] The notification prompt appears, and a local reminder is scheduled for the reveal.

## Guest on iOS

- [ ] `linger://j/MAYA3X` opens the join sheet over the blurred cover: "You're invited to shoot
      Maya turns thirty", the rules line and "Open camera".
- [ ] "What should we call you?" accepts a name; the system camera prompt follows, with no
      screen of LingerCam's own before it.
- [ ] Refuse the camera: "LingerCam needs the camera to take photos. Turn it on in Settings." with
      Open Settings (on Android also Try again while the system can still ask). Allowing it in
      Settings and coming back opens the camera.
- [ ] On the simulator the camera says it's using sample photos. Taking a photo flashes, gives a
      haptic, plays LingerCam's soft shutter sound (before iOS 18, the system click instead),
      rolls the counter down by one and shows the last shot thumbnail with the look. With the
      silent switch on (on Android, the ringer off) there is no sound.
- [ ] Flash, 0.5 (where the device has it) and flip respond. The top bar shows the time left.
- [ ] Back from the camera lands on the event, and the new photos count as developing.
- [ ] After the first photo the Live Activity appears on the lock screen: title, "N of M shots
      left", the Candle bar, moments so far and the reveal time. The Dynamic Island shows the
      mark with a ring.
- [ ] Turn off the network (stop the API), take two photos, turn it back on: both upload and the
      event's count goes up.
- [ ] Use every shot on a small allowance: "That's your roll" appears and the shutter stops.
- [ ] An event that ended within the hour (KRK2NT, for about 40 minutes after a seed) lets a new
      device join: "The camera has closed" with Join now. One that ended earlier (JNHSWM) says
      "These photos are for the people who were there" with I joined on another device.
- [ ] A bad code (`linger://j/AAAAAA`) shows "There's no event with that code."
- [ ] Welcome lists the events this device joined under "Events you joined", grouped as the host's
      list is. Delete the app and install it again: they're still there, and each opens as the same
      guest. Turn the network off and open the app again: the list stays.
- [ ] Sign in as a host on that device: the joined events sit under the host's own, in the same
      groups, and an event the host owns isn't listed twice.
- [ ] With nothing joined, swipe up on Welcome: the page stays put, and the photo still reaches the
      top of the screen.

- [ ] On an iPhone, leave the camera after a shot, keep the event open and end it early on
      another device. Check the closed card on the Lock Screen and Dynamic Island. Repeat after
      restarting with a later reveal and verify the time, count and dismissal at the reveal.

## Reveal and gallery

- [ ] `linger://e/EMMADN` on a device that hasn't seen it shows the reveal moment "It's all here."
      once, then "See every moment" opens the gallery.
- [ ] The gallery shows 24 photos, pages smoothly, and pull to refresh works.
- [ ] Tapping a photo opens the viewer with "Photo by ...", the time and the look, and "N of 24".
      Swipe left and right.
- [ ] Like toggles immediately and the count changes. Save asks for photo access (iOS only), then
      says "Saved to Photos". Share opens the share sheet with the photo itself.
- [ ] As a guest, "Report photo" asks to confirm and then thanks you. As the host (demo account),
      the same place shows "Hide photo"; a hidden photo reads "Hidden from guests" and disappears
      for guests.
- [ ] People: tapping a person shows "<name>'s roll"; "Show everyone" goes back.
- [ ] "Watch the recap" plays up to 12 photos, 5 s each, with progress bars; tap right and left to
      move, hold to pause, "Save photo" and "Share" work, close returns to the event.
      Landscape photos pan from edge to edge. With Reduce Motion on, nothing moves or advances by
      itself; `apps/app/flows/recap.yaml` steps through it with the setting managed by the native test runner.
- [ ] "Save all photos" shows "Saving N of 24" and ends with "24 photos saved to Photos", in an
      album named after the event. Refusing photo access on iOS shows "LingerCam needs access to
      Photos to save them." with "Open Settings"; adding only saves the photos without an album.
      Android 13 and later never ask. `flows/photo-access.yaml` checks all three.
- [ ] In Safari on an iPhone, the viewer and the recap show "Save or share" in place of Save and
      Share, and it opens the share sheet with the first tap. "Save all photos" says "Save photos
      one at a time from the viewer."
- [ ] To watch a live reveal: create an at-end event that ends in a few minutes, join and shoot,
      then wait. The moment appears within a few seconds of the reveal, the local notification fires
      and tapping it opens the event. The Live Activity ends.

## Guest web app (http://localhost:8173)

Use Chrome or Safari, ideally at phone width in the device toolbar.

- [ ] `/MAYA3X` redirects to `/j/MAYA3X` and shows the join sheet.
- [ ] Joining asks for a name, then the browser's camera permission. The live preview shows the
      look as a filter. Taking a photo drops the counter and the photo uploads.
- [ ] Without a camera in development, the sample photos are used.
- [ ] `/e/EMMADN` shows the gallery after the reveal moment; the viewer, likes, save (a download)
      and the recap work.
- [ ] Reloading the page keeps you joined (the device id is in browser storage).
- [ ] `/` is the guest home: events this browser joined, grouped by state, "Have a code?" and a link
      to the site.
      Host routes (`/new`, `/settings`) show "Hosting happens in the app" with one button per
      store.
- [ ] The tab shows the Linger favicon and title.
- [ ] No errors in the console, apart from the known expo-notifications warning about push tokens
      on the web.

## Site (http://localhost:8170)

- [ ] The home page matches the scratchpad: hero with three phones, the occasion pills switch
      every phone, the three acts, pricing, the FAQ and the footer.
- [ ] The "Try Linger" QR code scans.
- [ ] Phone rows scroll sideways without clipping the first phone; the page has no horizontal
      scroll at 375 px.
- [ ] `/pricing/` shows the same tiers and add-on as the app's step 5.
- [ ] `/privacy/`, `/terms/`, `/support/` and `/delete-account/` render, start with the draft note
      where they should, and every footer link resolves.
- [ ] The favicon, apple-touch-icon and social image (`/og.png`) are the Linger mark. Paste the
      page into a link preview tool if you want to check the social card.
- [ ] Light reading on a phone: text sizes, line lengths and tap targets are comfortable.

## Account deletion

Do this last, with an email account rather than the demo host.

- [ ] Sign in with a new email, create a free event, take a photo as a guest on it.
- [ ] Settings, "Delete account": the question names "your 1 event and every photo in it" and says
      payments aren't refunded. "Delete everything" returns to the welcome screen.
- [ ] The guest's camera and join sheet, reloaded, say "This event isn't available any more." with
      no shot count or last photo; a browser that never joined gets "There's no event with that
      code".
- [ ] Nothing is left under `events/<id>/` in the bucket once the remove-files job has run.
- [ ] By email: follow `.docs/support.md` for a test account (export, then delete), with the
      emails in Mailpit. The purchase record stays with no account or event. An address that only
      joined as a guest gets its places listed by `support delete`, for `remove-guest`.

## Native pass, 2026-11-02

The polish run's native pass on the iPhone 17 Pro simulator (iOS 26.5), with a dev client
rebuilt from `expo prebuild --clean`. Naib's own API, Metro and site from the main checkout were
still running on 8171, 8173 and 8170, so this pass ran its own API on 8179 and Metro on 8178
(`EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_JOIN_URL` pointed at them) and left those servers alone.

### Running the flows

```sh
xcrun simctl spawn <udid> defaults write app.lingercam EXDevMenuShowFloatingActionButton -bool false
pnpm --filter api seed
cd apps/app/flows && maestro --device <udid> test .
```

`open.yaml` reads `METRO_PORT` (default 8173) and `uploads.js` reads `API_URL` (default
`http://localhost:8171`), so `maestro test -e METRO_PORT=8178 -e API_URL=http://localhost:8179 .`
runs the same flows against other ports. `notify.yaml` clears the app's state, which also clears
the floating button setting, so run the `defaults write` again before taking screenshots.

`signin-limits.yaml` (wrong codes, the lock, the resend countdown and the fourth send refused)
counts against the API's sign-in limits, which are kept in Postgres and survive a restart: call
`POST /v1/dev/limits/reset` (with `DEV_ROUTES=1`) or reseed before running it again within 15
minutes. A simulator that has never opened the app asks "Open in LingerCam?" on
every link; `open.yaml`, `screens/_start.yaml` and `screens/_open.yaml` answer it.

On Android (2026-12-15, emulator `linger_pixel`, Android 16), `signin.yaml`, `signin-limits.yaml`
and `screens/signin.yaml` pass with `adb reverse` for 8171, 8173, 8174 and 8176 and the dev
client opened from `exp+linger://?__expo_url=http%3A%2F%2Flocalhost%3A8173&__expo_disable_fab=1`.
Android reports a title's last two words joined by a no-break space, so the flows match titles
with a dot ("Your.events"). `guest.yaml` and `join-edges.yaml` pass there too (2026-12-19, again
twice each from a fresh seed on 2026-12-21), and `manage.yaml` runs there (2026-12-21, Android 16);
`moderation.yaml`, `gallery.yaml`, `gallery-error.yaml`, `like-offline.yaml` and `people.yaml` pass there twice from a
fresh seed (2026-12-25), and so does `photo-access.yaml` (2026-12-26); Android saves photos without
asking, so `gallery.yaml` checks a refused Photos permission and the album on iOS only. The other
flows still match plain spaces and haven't run there (F35). On Android `manage.yaml`
reads the system's preview of the copied link instead of "Link copied", which is gone before
Maestro looks; that preview needs Android 13 or later. `join-edges.yaml` clears the app's state,
so the camera prompt shows again. To ask again by hand on Android, revoking the camera isn't
enough: also clear its flags and VisionCamera's memory of asking:

```sh
adb shell pm revoke app.lingercam android.permission.CAMERA
adb shell pm clear-permission-flags app.lingercam android.permission.CAMERA user-set user-fixed
adb shell run-as app.lingercam rm -f shared_prefs/visioncamera.permissions.xml
```

`moderation.yaml` and `gallery.yaml` run on both platforms (2026-12-22, iOS 26.5 and Android 16),
each twice in a row from a fresh seed. `moderation.yaml` removes Sofia M. and Hana S. at EMMADN and
hides Marco D. at TRVA7M, so reseed before running it again. On Android, `gallery.yaml` skips the
"Photos access denied" part and the check in the Photos app, which are iOS-only. On iOS, a photo
menu opened right after "Hide photos from <name>" is empty to Maestro until something is tapped
(F110 in `launch-review.md`), so a flow that does that taps the row by position.
`joined.yaml` (2026-12-28) joins two events, reinstalls the app and expects both on Welcome, each
opening as the same guest, then signs in as the host of one and expects only the other as joined.
It passes on both platforms twice in a row from a fresh seed. On iOS it clears the state, which
reinstalls the app and keeps the keychain; on Android the wipe takes what an uninstall does.
In the first launch after a wipe on Android, Maestro takes seconds over every key it types, though
the app itself keeps up, so the flow opens the app again before it signs in.
`linger://dev/guest` lends its places to one device until that device opens `linger://dev/out`, so
sign the guest out on one platform before testing on the other.

Photo access needs care on both. On iOS, adding photos is a permission of its own that Maestro can't
change, so `photo-setting.yaml` sets it in the Settings app; by hand,
`xcrun simctl privacy <udid> reset photos-add app.lingercam` makes the app ask again. Settings lists
"Add Photos Only" only after the app has asked once, so `photo-access.yaml` asks first. On Android 13
and later Maestro's `photos` changes nothing, so `open.yaml` names the `READ_MEDIA_*` permissions.
Run the two devices one after the other: with both busy, Android stops the app before it has started.

The link's `__expo_disable_fab=1` didn't hide the dev client's Tools button there: it sat on top of
Settings, so a tap meant for Settings opened the dev menu. Turn it off (Tools, then the "Tools
button" switch in the menu) before running flows that open Settings, and again after a flow that
clears the app's state (`join-edges.yaml`, `joined.yaml`, `notify.yaml`), which brings it back.

Three things that stopped Android runs on 2026-12-21. A phone plugged in by USB that hadn't
allowed debugging (`adb devices` lists it as "unauthorized") made Maestro say the emulator "is not
connected"; unplug the phone or allow it. Maestro's `setClipboard` doesn't reach the emulator's
clipboard, so to test pasting a link, type it into a text field in the app, select it and Copy,
then long-press the code boxes and Paste. With the Mac's swap nearly full, two emulators running
at once kept restarting their system server, links took seconds to land and Maestro's driver timed
out at startup (F74); run one emulator, and close what you can before trusting a failure there.
RustFS (`linger-s3`) went from 0.4 to 4 GB during one seed and kept it; after a few reseeds Docker's
VM killed it (exit 137, out of memory) and the next seed failed (F58). `docker restart linger-s3`
before a reseed frees the memory and keeps the files.

While Maestro polls the screen, the "Send a new code in 24s" countdown falls behind on both
platforms (about 2.5 times slower); left alone it keeps time. Waits on it allow 40 seconds.

Before `signin-limits.yaml` was added, all six flows passed in one ordered run on the final code:
host, guest, uploads, gallery, notify and manage (6m 45s). `manage.yaml` deletes Game night, so
reseed before running it again.

The offline flow gives its own development client a temporary run ID. Only requests tagged
with that ID lose their connection. The flow restores connectivity on exit and the outage
expires after five minutes even if the flow is interrupted. `HOLD_MS` in `outage.js` makes each
request hang before it drops; `like-offline.yaml` uses it to see a like count change before the
request fails.

`reveal.yaml` (2026-12-23) makes an at-end event that reveals `REVEAL_IN` seconds after it starts
(100 by default), gives it a developed photo each from Ana Lopez and Ben through the
development-only `POST /v1/dev/shots`, and takes the third on the device. With the event screen
open it waits for the moment and fails if it showed more than `WITHIN` seconds (10) after the
reveal, then checks the counts, the personal line, See every moment and that reopening shows the
grid. It passes on iOS 26.5 and Android 16 twice in a row from a fresh seed, in about 160 seconds.

On Android, `uploads.yaml` also turns on airplane mode for about a minute with a photo waiting,
then expects it sent within 15 seconds of the network coming back, before the next retry would
have sent it. It turns airplane mode off first thing when it ends, even after a failure. Leave
the Android camera within about 30 seconds of opening it (F55).

### What the pass fixed

App bugs found on the simulator, each fixed in the file that owns it:

- Discard on a half-made event brought the question straight back. Expo Router 58's
  `usePreventRemove` needs `repeat()` to continue a blocked leave (`create.tsx`).
- A sheet stayed on top when a link or notification opened another screen: the Manage sheet
  covered the next event and its reveal moment. `Sheet` now closes when its screen loses focus;
  the root layout's confirm uses the plain sheet (`ui.tsx`).
- The join sheet's byline read "Alex Morgan invited you"; it now uses the first name, as the spec
  says (`join.tsx`).
- A right-away event that was still shooting told new guests "These photos are for the people who
  were there". While the camera can open, the sheet now invites them to shoot (`join.tsx`).
- The code sheet showed "Have a code?" and its line twice; `CodeEntry` no longer draws its own
  heading (`joined.tsx`).
- The Manage sheet's "Saved" line moved every row when it disappeared, so a tap 2 s after a save
  could land on the wrong row. The line keeps its slot (`manage.tsx`).
- With a long event name the fourth table card spilled onto a second page. Cards have a fixed
  height, the title is smaller for long names, and the page margin is set once in the print call
  (`invite.tsx`).
- The invite card's VoiceOver label read "No download needed.. Code" (`invite.tsx`).
- At the largest text size, stat labels and tiles broke mid-word ("Mom ents", "Devel oping"), the
  camera counter was clipped, the wordmark grew like body text and step 3's options truncated to
  "Right…". Body, small and caption text now stop at 2x, labels inside fixed chrome stop at 1.3x,
  the wordmark keeps its size, and segment labels wrap to two lines (`ui.tsx`, `event.tsx`,
  `shutter.tsx`).
- The sign-in code field was announced as "Check your email"; it is now "Sign-in code"
  (`home.tsx`, `copy.ts`).

Flow fixes: waits on controls that stay on screen instead of titles that scroll away, the dev
menu sheet after a cleared install, the guest flow signs the host out first and now covers a
right-away event, the gallery flow signs in as the host and handles the Photos app's first-run
screen, the uploads flow ends the event right after reopening the camera (the camera now hears
about an end within 60 s) and sends a JSON body on every POST, the notify flow sets the
permission through the system prompt (Maestro's `applesimutils` can't preset notifications on
iOS 26), and the manage flow picks the confirm button beside Cancel.

Maestro's XCTest driver crashed SpringBoard once while reading an alert (16:01), and once
refused to start (`LSApplicationWorkspaceErrorDomain` 115) while Notification Center was open.
Both cleared on a rerun.

### Screenshots

`after-*.png` in `.docs/vision/shots/` at 804 px wide (402 points at 2x), compared with the
scratchpad screens (`design-*.png`) and `product.md`. They match unless a line says otherwise.

| Shot | Compared with | Notes |
| --- | --- | --- |
| `after-welcome`, `after-code-entry`, `after-join-notfound` | product 1.1, 4.1, 4.2 | Joined list on Welcome; unknown code keeps the code |
| `after-home`, `after-card-menu`, `after-home-offline` | product 1.3 | Grouped by state; long-press menu; reload without the API |
| `after-create-*` | setup 1 to 5 | Starts row, "6 left", disabled Continue, slider stops, unlimited note, "Test purchase" |
| `after-invite`, `after-print-preview` | setup 6, product 2.3 | Code under the QR, Copy link; four cards on one page |
| `after-event-host-live`, `after-manage`, `after-event-guest` | shoot 3 | Tiles use hues and first names (G41), not a blurred photo |
| `after-join`, `-before`, `-draft`, `-ended`, `-revealed`, `-rightaway`, `after-join-name` | shoot 1, product 4.2 table | Every state's title, line and button |
| `after-camera`, `-after-shot`, `-last-three`, `-roll-done`, `-closed`, `-offline` | shoot 2 | Nothing above the allowance; last three in Candle |
| `after-live-activity-roll-done`, `after-live-activity-closed` | shoot 4 | "Your roll is done"; "The camera has closed. Photos at 10:00 am." |
| `after-moment` | reveal 2 | |
| `after-gallery-host`, `after-gallery-badges` | reveal 3 | Report and hidden badges on host tiles |
| `after-viewer-portrait`, `-landscape`, `-hidden` | reveal 4 | Whole photo, centred position, "Hidden from guests." |
| `after-recap`, `-slide`, `-end` | reveal 5 | Photographer credit, end card |
| `after-people-host` | reveal 6 | Host first, "8 of 150 guests" |
| `after-settings`, `after-delete-account-confirm` | product 12 | |
| `after-sign-in-code`, `after-sign-in-wrong-code` | product 1.2 | Cooldown, Open Mail, the mismatch line |
| `after-xl-*` | | The largest accessibility text size, after the fixes above |
| `after-safari-camera-blocked` | product 13.2 | See G21 below |

Left as they are, for Naib to decide:

- The Live Activity's reveal line truncates ("Reveals tomorrow at 11:00 am Va…") when the device's
  time zone differs from the event's, because the zone name is added. Fixed 2026-12-23: times no
  longer name a zone (plan, 2026-11-04), and the line wraps under the moments when it doesn't fit
  (`LingerActivity.swift`), checked up to the largest text size.
- Body lines can end on a single word ("…from this camera / only."); the orphan rule (G65)
  covers titles only.
- Right after a host creates an event it sat under "Coming up", above the list's scroll
  position, so it wasn't on screen when the invite closed. Fixed 2026-12-16: the list scrolls a
  new event into view (`home.tsx`), and `host.yaml` checks it.

### Review items checked by hand

- VoiceOver labels, read from the accessibility hierarchy: icon buttons on the event, camera,
  viewer and sheets are named; Flash reports its state as a value; zoom stops are radios with a
  selected state; Like reports selected after a tap; the developing grid is one element ("10
  photos developing"); "Step 3 of 5" on create; "People" without the "›". Spoken announcements
  (shots left after each shot, sign-in errors) can't be read from the hierarchy and were checked
  in the code only.
- The largest text size (accessibility extra extra extra large): checked on Welcome, the events
  list, Settings, create step 3, the invite, the join sheets, the event and the camera.
- Reduce Motion: a screen recording of the Manage sheet with the setting off and on shows a slide
  and an in-place appearance, so the app reads the simulator setting. The other animations named
  in G189 call the same hook (code read).
- Haptics, sounds and timing (G88, G94, G95, G130, G132, G160, G161, G170, G186, G190, G196,
  G198 to G200, G203, G205, G209, G212, G214, G215, G217, G219, G221, G223, G226 to G229, G232,
  G239, G240, G245): not checked one by one in this pass. The code calls the haptics helper from
  create, sign-in, join, the camera, the invite, Manage, the moment, the viewer and the recap, but
  the simulator gives no haptics, so whether each fires at the right moment waits for the device
  pass and a code review against the spec's tables.

### Built, not verified

These need a physical iPhone (the device pass, decision Q16):

- G14, G37, G147, G148: remote push registration, the reveal push with counts, the silent push
  after a reveal change, and a registered device skipping its local reminder.
- G16: the live film look in the native viewfinder. The simulator has no camera, so the sample
  photos stand in and the frame processor never runs.
- G17: universal links from `join.lingercam.app`. The AASA file still has the placeholder team
  id.
- G21: the shutter row above Safari's floating toolbar. Simulator Safari has no camera device
  (`getUserMedia` fails with `OverconstrainedError`, not as not allowed), so a development build
  falls back to the sample photos. Checked that way on 2026-12-20: the join and name sheets and
  the shutter row sit clear of the toolbar. The live preview with the look waits for a phone.
- G55 (the flash firing), G134 (the front screen flash), G135 (pinch zoom and tap to focus).
- G216: the volume-button shutter moved to Later (plan Results, W3).

These wait for the Android pass (decision Q9):

- G191: the app has not run on Android. Its parts written in this run are untested there: the
  upload foreground service (G12), App Links (G17), Android back on create (G68), and
  `ImageCapture.takePhoto()` in Android Chrome (G239). For G239, desktop Chromium with a Pixel
  profile and a fake camera took stills through `takePhoto()` on 2026-12-20; the fake camera has
  no torch, so the flash itself waits for a phone.

## Hand-off, 2026-11-02

### Running the web tests beside other servers

Naib's servers from the main checkout held 8170, 8171 and 8173 for the whole run, so the web tests
ran against this branch on the two spare ports: the API on 8179 and, in turn, the Expo web app or
the site on 8178. The e2e files and `playwright.config.ts` read `E2E_API_URL`, `E2E_APP_URL` and
`E2E_SITE_URL`, with the usual ports as defaults, and the storage CORS rules allow 8178.

```sh
cd apps/api && PORT=8179 API_URL=http://localhost:8179 JOIN_URL=http://localhost:8178 \
  CORS_ORIGINS=http://localhost:8178 node --env-file-if-exists=../../.env src/server.ts
cd apps/app && CI=1 EXPO_PUBLIC_API_URL=http://localhost:8179 \
  EXPO_PUBLIC_JOIN_URL=http://localhost:8178 npx expo start --web --port 8178
E2E_API_URL=http://localhost:8179 E2E_APP_URL=http://localhost:8178 \
  E2E_SITE_URL=http://localhost:8178 npx playwright test apps/app
```

For the four site page tests, serve the site instead (`npx astro dev --port 8178` in `apps/site`)
and set `E2E_SITE_URL=http://127.0.0.1:8178`. Metro started with `CI=1` doesn't reload, so restart
it after changing app code. The API keeps its rate limits in Postgres, so reset them between full
runs with `POST /v1/dev/limits/reset` or a reseed; a restart no longer clears them.

### Screens and states covered by the web tests

All 54 tests pass on this branch, run in groups because only two ports were free. Each new screen
and state from the polish run has a test:

- Guest home on the web root, "Have a code?", the joined list (a deleted event drops out, as does
  one the guest was removed from or moved to another device; an event joined a moment ago is on it;
  it stays with no connection, and comes back with one), and one store button per host route.
- Join sheet: live, loading shape, before the start, draft, full, ended, revealed as a member and
  not a member, unknown code with the code prefilled, a pasted link, offline, a returning guest
  ("Join as Sam", "Not Sam?"), a sheet left open as the clock passes, and the email link that
  moves a guest to another browser.
- Camera: before the start, closing soon, closed while open (End now and the end passing), after
  the reveal, the server's clock against a wrong device clock, offline with and without a cached
  event, flash and zoom, the last shot after reopening, staying awake, a hidden tab, and a deleted
  event.
- Uploads: thirty photos offline across a reload, an immediate retry on reconnecting, a reconnect
  whose first try fails, the waiting count and then "all in" for 3 seconds, a refused photo kept
  until Download, a too-large photo shrunk and sent again, a missing file reported, and a guest
  removed while a photo waits, told on the invite even when the photo can't be read.
- Event screen and reveal: the roll line, the developing grid, "Left" then "Now", the moment with
  the server's three cards and the personal line, late photos slotting in, the seconds countdown,
  and a right-away event's "Live" and closing line.
- Gallery: a roll paged by the server, the viewer's arrow keys, renewed signed URLs, the recap's
  fixed set, end card and share, Save all past a failure, the phone-browser line and the 250-guest
  people list.
- Site and join domain: the copy that ships, Try Linger, privacy and support, the link files,
  the page shell, per-event preview tags, missing pages and a bare code path.

### What the hand-off fixed

- The web camera's first shot as it opened failed with "The photo didn't take". It now waits for
  the first video frame.
- Pasting a different whole code or link over a full code entry didn't join.
- Share and save in the browser failed for a photo already shown, because the browser reused the
  `<img>` copy without CORS headers.

### Maestro at hand-off

The review fixes after the native pass changed app code (refused photos and the Save line,
`useNotificationTaps`, renamed buttons) but no native modules, so the dev client from the native
pass was reused with Metro on 8178 and the API on 8179, after a fresh seed. All six flows passed
in one ordered run (host, guest, uploads, gallery, notify, manage; 6m 34s).

### Built, not verified at hand-off

Beyond the lists in the native pass above:

- Device (Q16): a refused photo saved to Photos straight away when access is granted, and the
  Save line with Open Settings when it isn't; a photo sent while the phone is locked and confirmed
  on the next foreground (G12); the restore email link opened on a second iPhone.
- Android (Q9): nothing new; the list above still holds.

### Android, 2026-12-18

The app now runs on an Android 16 emulator (AVD `linger_pixel`) with `adb reverse` for 8171, 8173
and 8174. A cold start opens the development launcher, so the flows start with `open.yaml`. The
guest limits, full events and Make room steps pass there, and the camera opens and takes photos,
but the emulator's preview stays black (F38). Android gets no push token until the app has FCM
(F49).

## Known gaps

These are expected and don't need a bug report:

- Android uses a plain viewfinder (D11). Photos still get the look. Flip requires a second camera.

- The native camera's live film look is built but has only run on the simulator, which uses
  sample photos.
- Pushes are skipped locally. The API logs "push skipped" with each push's type and text, and for
  a reveal the local notification stands in.
- No App Clip; guests without the app use the browser.
- The development client's gear button can overlap controls at the screen edges; the `defaults
  write` command above hides it.
- The legal pages contain bracketed placeholders for a lawyer.

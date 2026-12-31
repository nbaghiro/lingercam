# Launch review

The final round before testing, verification and App Store submission. It covers how photos are
stored and served, where the backend runs and how it scales, and the correctness gaps in the
product. The findings come from three reviews of the code on 2026-11-04, and the blockers were
checked again against the code before they went in here. Full notes, with file and line
references for every item, are in `.docs/review/` (media.md, backend.md and product.md).

Measurements are from this Mac (an M4 Pro, local Postgres and RustFS). Anything said about
Render or Cloudflare is an estimate until it runs there.

## Status

Last updated 2026-12-31. Stage: 3 of 7, storage, with the deploy setup (stage 4) and the store
preparation (stage 6) alongside. The steps to deploy are in `.docs/deployment.md`.

| Stage | State |
| --- | --- |
| 1. App Store blockers (B1 to B3) | Done 2026-11-04 |
| 2. Reveal correctness (B4 to B7) | Done 2026-11-08 |
| 3. Storage on R2 (B8, B9, F1 to F7) | B8, B9 and F1 through F7 implemented |
| 4. Deploy on Render and Neon (B10, B11, F18 to F21) | In progress: B10, B11, F18, F19 done; F21's sign-in codes done, its purchase records wait on D5 |
| 5. Remaining fixes | In progress. Event screen and Live Activity (F92, F95), reveal (F99) and moderation (F11, F102 to F112) updated 2026-12-25. Device and production checks remain in F42, F93, F100, F101 and F110. Gallery and People checks cover F96 and F97, with F98 left for devices and production. Joined events, recap, saves and invites reviewed in F113 to F127. Reveal reminders, email and push reviewed in F128 to F133. Device checks remain in F49. |
| 6. Device pass, TestFlight, App Store Connect | In progress. S4 done, S7 and S8 drafted. Device gaps are tracked with each flow below (the Live Activity on a phone: F93). |
| 7. Submission, launch and live users | Not started |

Support runbook drafted, with the moderation commands rehearsed locally on 2026-12-22. Operator
rehearsal on Render pending (F42).

## How this document is kept

This is the one list Linger works from until it's in the store with live users. Every item has an
id (B for blockers, F for fixes, D for decisions, S for submission and launch) and a checkbox.

- When an item is done, tick it and add the date and how it was checked, for example
  `[x] 2026-11-05, API test and simulator`. Don't delete items.
- New problems found in testing, review or from live users go in as new items with the next id,
  under the right heading, and the stage table is updated.
- Decisions get their answer written next to them, and a dated line under Results in `plan.md`
  when they change the plan.
- The change log at the end gets one line per update.

## Recommendations

### Photos: Cloudflare R2 behind Cloudflare's cache

Today every gallery request signs two one-hour S3 URLs per photo, and nothing sits in front of the
bucket. On the phone, expo-image caches by photo id, so a fresh signature doesn't download a photo
again. On the web, expo-image ignores that cache key, so each refresh downloads every visible tile
again. The recap never renewed its URLs, so slides that weren't cached failed after an hour (fixed,
F7).

The recommended setup:

- A `linger-media` R2 bucket on a custom domain, `media.lingercam.app`, served through Cloudflare's
  cache. Every object is stored with `Cache-Control: public, max-age=31536000, immutable`, and the
  cache key ignores the query string.
- Access by a timed HMAC token in the URL, checked by a WAF rule before the cache (or by a small
  Worker if the zone's plan lacks that rule). Tokens are cut on hour boundaries with a three-hour
  life, so a photo's URL stays the same within the hour. That fixes the web cache and lets the
  CDN serve the reveal spike.
- Hiding or deleting a photo purges its URLs from the cache. Covers stay outside the token rule,
  because link previews fetch them without a token.
- Uploads go to a separate private `linger-uploads` bucket with a one-day expiry rule, so an
  original can never outlive a failed develop or a deleted event.
- Keys: `e/{eventId}/{shotId}/full.jpg`, `grid.webp` and `thumb.webp`, and `c/{eventId}/{version}.jpg`
  for covers, so a new cover gets a new URL.
- A 1024 px WebP grid image (about 56 KB) for tiles. Today's 512 px tiles are stretched to between
  1.6 and 2 times their size on every 3x iPhone screen. The full photo stays JPEG, because that's
  what Save to Photos keeps.

Developing stays on sharp. Cloudflare Images can't apply the film looks, and would cost far more
than the rest of the setup. R2 has no egress fees, so the cost is storage and operations: about
1.2 GB per 6,000-photo event today, 1.7 GB with the grid image. At 1,000 events a month that's
roughly $18 to $26 of new storage a month plus about $100 of write operations, before archived
events move to Infrequent Access.

### Backend: stay on Render, split into two services

Nothing in the code calls for another host. Cloudflare Workers can't run sharp or pg-boss, and
Fly.io and Railway offer nothing specific here. The change is to stop running everything in one
process.

| Service | Plan | Runs |
| --- | --- | --- |
| `linger-api` (web) | 1 CPU, 2 GB, $25 | HTTP only; sends jobs but runs none |
| `linger-worker` (background) | 1 CPU, 2 GB, $25 | pg-boss workers, the crons, sharp |
| Postgres | 0.5 CPU, 1 GB, 10 GB disk, ~$22 | Moves to 1 CPU, 4 GB ($55) once weekends run 5+ events at once |
| Workspace | Pro, $25 | Autoscaling and 7 days of point-in-time recovery |

That's about $97 a month at launch and $165 to $180 with busy weekends. Migrations move to Render's
pre-deploy step, so they run once per deploy instead of on every instance. The region is Ohio, next
to the Neon database (changed from Oregon on 2026-11-07).

Developing a 2048 px photo takes 160 to 250 ms here, and the film look holds the event loop for 26
to 106 ms of that. On a Render CPU it's likely 0.4 to 0.7 s, so a busy Saturday (20 events, up to
120,000 photos) is 9 to 18 CPU-hours of developing. That's why it belongs on the worker, with its
concurrency tuned there.

### A shared backend

Supabase, Firebase, Convex and Appwrite were weighed against the current API. Each would mean
rewriting about 3,000 lines of tested API and 2,500 lines of tests, none of them runs sharp, so a
Node worker would still be needed, and none of them fixes the gaps below. The recommendation is to
keep the Hono API on Render and use managed pieces around it: R2 for photos, Neon for Postgres
(decided 2026-11-07, replacing Render Postgres; see B10), Sentry for errors, and an email
provider with SPF, DKIM and DMARC set up. Neon Auth isn't needed: sign-in is an emailed code and
guests have no accounts, so it would replace working code without fixing anything.

## Blockers

These stop submission or break a promise the product makes.

- [x] **B1.** **App Review can't sign in as a host.** Sign-in is by emailed code only, and the demo routes
      are off in production. Add a review account set by environment (`REVIEW_EMAIL` with a fixed
      code), seeded with a live event, a revealed event and a draft, and put its code in the review
      notes.
      Done 2026-11-04: `REVIEW_EMAIL` and `REVIEW_CODE` sign in with the fixed code and send no email (startup refuses an email without a six-digit code); `pnpm --filter api review-seed` gives the account a live right-away event RVW4PP, a revealed wedding RVW8TF and a draft. Checked by API tests and a local seed. Setting them on Render is in S2.
- [x] **B2.** **Missing microphone purpose string.** `app.config.ts` turns the microphone permission off, but
      VisionCamera always compiles `requestAccess(for: .audio)`. App Store Connect's binary check can
      reject that. Add an honest `NSMicrophoneUsageDescription` (Linger takes photos only, no sound)
      and never request it.
      Done 2026-11-04: `NSMicrophoneUsageDescription` set in `app.config.ts`, for expo-image-picker as well. Linger never requests the microphone. Checked in the built Info.plist.
- [x] **B3.** **User-generated content rules (guideline 1.2).** Report and hide exist. Missing: a way for the
      host to remove a guest, a way for anyone to hide a person, a terms and privacy line on the join
      sheet, and reports reaching Linger as well as the host, as the terms promise.
      Done 2026-11-04: the host removes a guest (with their photos and likes, and that phone can't rejoin) from the photo menu or by holding their name in People; anyone can hide a person's photos on their phone; the join sheet links the Terms and Privacy Policy; every report emails `MODERATION_EMAIL` (support@galleo.app). Checked by API tests and on the simulator.
- [x] **B4.** **Late reveals are only caught at startup.** `revealOverdue` runs once when the server boots. A
      reveal job that fires early, or is lost, leaves the event developing until the next restart.
      Add a sweep every minute, and an index on `events.state`.
      Done 2026-11-08: the worker runs `revealOverdue` every minute (`reveal-sweep`), and
      `events.state` has an index (migration 0006). API test: an event whose reveal job never ran is
      revealed by the sweep.
- [x] **B5.** **Reveal notifications don't scale and can be lost.** The reveal job sends the push and then
      each email in turn, over SMTP without pooling, one event at a time. With 20 events revealing
      together, the last could wait 20 to 30 minutes. Emails are marked sent before they go out, so a
      crash partway loses the rest. Send through a queue with one job per email, and mark each sent
      after it goes.
      Done 2026-11-08: the reveal sends the push, then queues one `reveal-email` job per guest
      (retried with backoff for about an hour) that marks `emailedAt` only after the send. SMTP
      connections are pooled, and four reveals and four emails run side by side per worker. API
      tests: a failed send stays unmarked and the retry delivers it once.
- [x] **B6.** **A venue's shared Wi-Fi can lock everyone out.** The code-miss limiter is checked on every
      request that carries a code, keyed by IP. Twenty mistyped codes from one venue's Wi-Fi or a
      carrier's network block gallery polling for every guest there for 10 minutes. Check it only
      when the code doesn't exist, and key it more finely.
      Done 2026-11-08: a device already in the event is never checked, so polling carries on. Misses
      count per address and device (20 in 10 minutes), and the address alone only against 300, so
      one phone mistyping on a venue Wi-Fi blocks only that phone. The limit is still checked before
      a lookup reveals whether a code exists, otherwise a 404 or 429 would tell a guesser which
      codes are real. API test: a phone over its limit is refused while a joined guest and a new
      guest on the same address carry on.
- [x] **B7.** **pg-boss has no error listener.** A database blip during its maintenance crashes the process.
      Done 2026-11-04: it happened in testing. The local storage container was killed, a pg-boss poll
      timed out, and the unhandled "error" event stopped the API. `db.ts` now logs pg-boss errors and
      pg-boss retries on its own. Checked by restarting the API and rerunning the Maestro suite.
- [x] **B8.** **Photos of deleted events can stay in storage.** A develop that finishes after a delete writes
      the photo back, and an upload URL stays valid for 15 minutes after its event or account is
      gone. Both leave full JPEGs, with location, that the privacy policy says are deleted. The
      uploads bucket's expiry rule fixes most of it; developing should also check the photo still
      exists before writing.
      Done 2026-11-08: a develop that finds its shot gone after writing removes what it wrote, and
      deleting an event, or a guest with photos still uploading, removes the files again after every
      upload URL has run out (`afterUploadsExpire`). The R2 expiry rule for originals is still worth
      adding as a backstop; originals share their folder with the developed photo, so it needs its
      own prefix first. API test: a photo developed while its event is deleted leaves nothing.
- [x] **B9.** **No production CORS on storage.** Only the local rules exist, so browser uploads and web Save
      and Share would fail on R2.
      Done 2026-11-07: the `lingercam` R2 bucket allows GET, PUT and HEAD from join.lingercam.app
      and lingercam.app (`wrangler r2 bucket cors list lingercam`). Checked from a browser when the
      API is live.
- [x] **B10.** **The database plan.** The current plan has a tenth of a CPU and no point-in-time recovery.
      2026-11-07: decided Neon Launch in AWS us-east-2 (Ohio), with Render in Ohio beside it, 0.5 to 2 CU, scale to zero off, the
      longest restore window. `render.yaml` takes Neon's direct connection string, and the API
      drops Neon's `channel_binding` parameter, which the Postgres client would otherwise send to
      the server and fail on (tested). Ticked when the project exists and production runs on it.
      Done 2026-11-07: production runs on it; `/health/deep` passes from api.lingercam.app.
- [x] **B11.** **No error tracking or alerting.** Add Sentry across the app, the web build and the API, and an
       alert for any event past its reveal time that hasn't revealed.
      Done 2026-11-08: Sentry is wired in and stays off until a DSN is set. The API
      (`monitoring.ts`) sends every error-level log, with the stack where there is one, tagged with
      the Render commit and the role. The app and the guest web app wrap the root layout with
      `@sentry/react-native` when the build has `EXPO_PUBLIC_SENTRY_DSN`; the web bundle was checked
      with a DSN set. The reveal sweep logs an error for any event still unrevealed 10 minutes past
      its reveal time, or that fails to advance, so an alert rule on new errors covers it. Left for
      Naib: create Sentry projects for the API and the app, set `SENTRY_DSN` in the `lingercam-
      backend` group and `EXPO_PUBLIC_SENTRY_DSN` on the join site and in EAS, and add an alert
      rule. For readable native stacks the `@sentry/react-native` plugin still needs adding to
      `app.config.ts`, and the next native build picks the SDK up.
      2026-12-23: a reveal that lands more than 10 minutes late, after the API was down, logs
      "event revealed late" as it reveals, since the sweep's own error only covers events still
      unrevealed when it runs (API test; F99).

## Fix before launch

### Events list (LCM-2)

- [ ] **F33.** Android rebuilds the whole app when the system font size changes, because the
      activity's `configChanges` lacks `fontScale`: the screen state resets and React Navigation
      warns "Looks like you have configured linking in multiple places". Found 2026-12-16 at
      step 7 of the events list QA. Adding `fontScale` takes a config plugin and a check that every
      screen lays out again at the new size, so it waits for a decision.
- [x] **F34.** The events list, checked on the iOS simulator and the Android emulator. Found and
      fixed 2026-12-16: a new event sat above the scroll position when the invite closed; at the
      largest text size titles and lines were cut off and the chip covered the title; the card
      shade was drawn short, leaving lines unshaded; Android's long-press menu was an alert that
      dropped Delete and that Back couldn't close, so it is a sheet there; the draft's menu said
      "Delete event"; the list scrolled under the status bar; and on Android the keyboard covered
      the sign-in sheet, the join sheet and the footer of every screen, so the name step's
      Continue was out of reach. Checked by `host.yaml` and the new `events-offline.yaml` (offline
      refresh line, first-load error and Try again), each passing twice from a fresh seed on both
      platforms, and every QA step by hand on both. The review login was rehearsed locally on the
      iOS simulator; the `pnpm device:prod` phone build with it is still to do by hand.
- [ ] **F35.** Only `host.yaml` and `events-offline.yaml` have run on Android. The other flows
      still match some titles with plain spaces, which Android's no-break space between a title's
      last two words doesn't match (`guest.yaml`'s "What should we call you?" fails there). Found
      2026-12-16. Run each flow on the emulator and match titles with a dot, as `host.yaml` does.
      2026-12-19: `guest.yaml` (dotted titles, and "Flash.*" for Android's "Flash, Auto") and the
      new `join-edges.yaml` pass on the emulator, twice each from a fresh seed. `uploads.yaml` still
      matches "What should we call you?" and "Upload check" with plain spaces (found in the joining
      code review); it and the other flows are still to run. 2026-12-20: `uploads.yaml` and
      `open.yaml` now match titles with a dot, and `uploads.yaml` passes twice in a row from a fresh
      seed on the emulator. 2026-12-22: `guest.yaml` and `join-edges.yaml` pass twice each from a
      fresh seed on the emulator again, `guest.yaml` with its new removal and join-after-link checks
      (F88, F89). `join-edges.yaml` now signs out from the missing page, so its wait for Welcome shows the
      sign-out ran; before, a dropped sign-out link passed that wait and failed later as a false
      offline result.
      2026-12-23: the new `reveal.yaml` starts with `open.yaml`, matches titles with a dot and
      passes twice in a row on both (F99).
      2026-12-25: `gallery.yaml` and the new `gallery-error.yaml`, `like-offline.yaml` and
      `people.yaml` pass twice from a fresh seed on the emulator. Android asks nothing before saving,
      so `gallery.yaml` checks a refused Photos permission on iOS only.
      2026-12-28: the new `joined.yaml` passes twice from a fresh seed on both. `open.yaml` now
      reopens the link when the development launcher shows its server list, which a cold start on
      the emulator can leave it on.
      2026-12-26: `gallery.yaml` (dotted titles) and the new `photo-access.yaml` pass on the
      emulator, twice each from a fresh seed.
- [ ] **F36.** Two faults in the F34 work, found in its code review on 2026-12-17 and fixed the
      same day in `home.tsx`. Setup saves a draft once the name step is done, so discarding an event
      after that made the list jump to the draft on its way out; the list now scrolls only to an
      event that has gone live. At the largest text size, a card without a cover drew its occasion
      icon behind the title; the icon now sits between the chip and the title. `host.yaml` now
      discards after the draft exists and walks all six groups down to Past. It passed on the iOS
      simulator from a fresh seed, with `events-offline.yaml`, and the coverless card was checked
      at the largest size on both platforms. Left: run both flows on the Android emulator, which
      Maestro couldn't reach that day.

### Joining: links, codes, the join sheet and camera access

- [x] **F81.** The join sheet in every state, the name step, the camera permission, Have a code?,
      `/<code>`, `linger://j/<code>` and the missing page, checked on the iOS simulator, the Android
      emulator and in Chromium. Found and fixed 2026-12-19: iOS never showed the camera prompt,
      because the simulator's missing camera counted as permission; on Android a refusal offered
      only Try again, the hardware Back button left the sheet from the name, camera and Find your
      photos steps, the code boxes offered no Paste, and an unsupported frame format showed a red
      box; join sheets and event screens kept polling under the screens stacked on them; signing a
      demo guest out failed with a duplicate key when the device had joined on its own. After a
      refusal the sheet now goes on to the camera by itself once the camera is allowed in Settings.
      Checked by `guest.yaml` and the new `join-edges.yaml` (an unknown `linger://` link, a code
      loaded offline with Try again, the camera refused at the system prompt with Open Settings,
      and Android Back), each passing twice from a fresh seed on both platforms; the browser tests;
      an API test for the sign-out; every QA step by hand on both. The 10-second scan-to-photo
      target and the camera prompt on a real phone are F85. Every step checked again on
      2026-12-22 on both platforms and in the browser, which found F88 and F89.
- [x] **F82.** Four faults in the F81 work, found in its code review on 2026-12-19 and fixed the
      same day: on Android, Try again then Allow could open the camera twice; every camera error,
      not only the format one, switched the preview to YUV and went unreported; Back on the name
      step was caught while the sheet showed a missing or deleted event; and allowing the camera
      later opened the camera of an event that had closed meanwhile. Also signing out a demo guest
      handed a device's own row to the demo seat while another device held it (API test). Checked
      again on both platforms and in the browser.
- [ ] **F83.** A tap on the join sheet just after the app launches can miss: twice in nine tries
      on Open camera in the first run, and on the name step's Back every time after a relaunch,
      because the sheet is still sliding over the first keyboard when Maestro taps. A person sees
      the button move, so this is likely only a test timing issue. Found 2026-12-19 on the iOS
      simulator; check on a phone.
- [ ] **F84.** Development builds log two warnings that hide real ones: Reanimated's "The view has
      some undefined ... LayoutMetrics" when screens stack (the app never calls `measure`; it comes
      from inside Reanimated) and React Native's "Sending `onAnimatedValueUpdate` with no listeners
      registered" (react-native-screens' transition progress). Neither shows in a release build or
      on screen. Found 2026-12-19.
- [ ] **F85.** By hand on phones with signal: scan a code to the first photo in under 10 seconds,
      in the app and in Safari, and see the camera prompt on a real iPhone and Android phone.
- [ ] **F86.** Android: once the camera has been refused, VisionCamera calls it refused for good
      when the system no longer flags it, so a guest who sets the camera to "Ask every time" in
      Settings sees only Open Settings although the app could ask again. Not a dead end. Found
      2026-12-19 on the emulator; an upstream heuristic.
- [ ] **F87.** The Android build asks for more than LingerCam uses. `app.config.ts` lists only the
      camera, but the plugins add `READ_MEDIA_AUDIO`, `READ_MEDIA_VIDEO`, `RECORD_AUDIO`,
      `SYSTEM_ALERT_WINDOW` and `WRITE_SETTINGS` (seen in the local development prebuild's
      manifest; check a release build's). Google Play asks apps to justify photo, video and audio
      access, and the install page lists them. Block the unused ones with
      `android.blockedPermissions`, then check that saving and picking photos still work. The
      manifest also has `READ_MEDIA_IMAGES` and `READ_MEDIA_VISUAL_USER_SELECTED`, which Play's
      photo policy is about: block them too if the system photo picker and saving still work
      without them, or else write Play's photo justification. Found 2026-12-21.
      2026-12-26: saving no longer needs any `READ_MEDIA_*` permission. On Android 16, Save and Save
      all worked with all four denied and asked nothing (F121). Choosing a cover is still to check.
- [x] **F88.** A guest taken off an event lost the app's navigation. The event screen and the
      camera send a guest who isn't joined to the event's sheet, but they did it even while other
      screens sat on top, and a replace swaps the top screen. Coming back to the app reloads every
      open screen, so the next screen the guest opened, and on Android every link (Android counts
      opening a link as coming back), turned into that event's sheet, even "Go to LingerCam" and
      the missing page. Found 2026-12-21 on the Android emulator (leave MAYA3X, reopen it, then
      the `/MAYA3X` and `/no/such` links); fixed the same day in `event.tsx` and `shutter.tsx`,
      which now redirect only while on screen. `guest.yaml` removes its guest from a fresh event
      while the camera sits under the missing page, leaves the app and comes back; it failed on
      both platforms without each half of the fix and passes with it.
- [x] **F89.** Joining from the sheet that an event's link had redirected to sent the guest back
      to the sheet when the event had closed or the join was restored, because the gallery kept
      its "not joined" error after the join. `join.tsx` now forgets the event's gallery when the
      guest joins. Found in the code review on 2026-12-21 and fixed the same day; `guest.yaml`
      opens a closed event's link, joins and expects the event, failing on both platforms without
      the fix.

- [x] **F90.** 2026-12-24, API tests. A demo guest who changed their name could lose their
      photos when switching accounts. The guest place now uses the event's UUID as its stable
      guest ID. The API tests cover a rename, another guest with the same name and both exit orders.
- [x] **F91.** 2026-12-24, Chromium and WebKit. When the host ended an event during name entry
      the join sheet still asked for camera access. Joining now returns the event state from
      the join transaction. A permission return checks the current membership and shooting window.
      Only the focused step can finish navigation. The Android flow denies access at one event,
      opens a second invitation and grants access in Settings. The device checks in F85 still apply.

### Manage: edit, end early and delete

- [x] **F69.** The Manage sheet, checked on the iOS simulator and the Android emulator. Found and
      fixed 2026-12-21: the Ends and "Pick a time" pickers used the phone's clock while the Ends row
      used the event's ("Tonight, 18:12" opened at 02:10), and a saved end kept its old seconds; on
      Android, Ends opened a date-only dialog that came back after every tap, so no time could be
      set; a revealed event hid Name, Ends and Reveal instead of showing why they're locked; the
      sheet cut "Delete event" in half on an iPhone; the last row of every group drew a line along
      the card's edge (Settings too); Android's Back on a sheet page closed the whole sheet; and
      `manage.yaml` failed on Android, where "Link copied" is gone before Maestro looks. Checked by
      `manage.yaml` (now also Back on Android, the locked Ends row after End now and EMMADN's
      locked rows), passing twice from a fresh seed on both platforms, `host.yaml` for setup's
      pickers, and every QA step by hand on both. The host's shot at GAMENT is checked on iOS only,
      as the emulator's camera can't shoot (F38). Code review 2026-12-21: on Android a pick before
      the earliest end was moved to it without a word and saved, so a time after midnight picked on
      today's date closed the camera in five minutes (and revealed an at-end event); iOS's Save kept
      the earliest end from when the page opened. Fixed: `pickOnAndroid` returns the pick as made,
      and Manage checks it against `endLimits` (core) at Save on both platforms, saying "That's too
      soon" or "Move the reveal later first". Core tests; iOS checked again (F72 for Android).
- [x] **F70.** The API moved a live event's end into the past when asked, which closed the camera
      as End now would, though the sheet says the end can't go into the past. Found and done
      2026-12-21: the edit is refused with `already-over`. API test. Its code review found the same
      edit still reopened the camera between the end and the reveal job, because the locks read the
      stored state; they now read the state the event is due to be in. API test.
- [ ] **F71.** On a phone: Manage against production with the `pnpm device:prod` build (move the
      reveal later, Only me, End now with a guest's camera open, delete an event and check its
      link), and the silent push that moves a guest phone's reminder without opening the app when
      the reveal moves or the event is deleted. Pushes don't run locally. Found 2026-12-21.
- [ ] **F72.** After F69's review fix, run `manage.yaml` and the Ends steps on the Android emulator
      again: a pick before the earliest end shows "That's too soon" and saves nothing, and a valid
      pick saves. On 2026-12-21 the emulator couldn't start the app under the machine's load (ANR at
      start, Maestro's driver failing); the fix passed `manage.yaml` and the Ends steps on iOS.

### Invite: QR code, link, table cards and link previews

- [x] **F124.** Done 2026-12-28. The invite card, the invite sheet and the table cards. Found on
      the iOS simulator and the Android emulator: on iOS the logo mark was cut off every printed
      card, because WebKit enlarged the page's text past the card's fixed height; cards printed
      from the invite had the code on a cream box; on Android the cards ran to the paper's edge,
      because `expo-print`'s margins only work on iOS; and at the largest text size with a long
      name the invite sheet ran off the top of the screen, cutting off the code. Fixed: iOS keeps
      the text at its set size, every print uses the white code, Android's margin is in the page,
      the code gives up a little size before anything is cut off, and the sheet scrolls. Code
      review: Android enlarged the printed text with the phone's font size, which would have
      squeezed the code; the print call now sets `textZoom`. Checked by `invite.test.ts`, and on
      iOS and Android by every QA step that runs locally, the largest text size, the new
      `invite.yaml` twice in a row from a fresh seed, `host.yaml` and `manage.yaml`. Some Android
      runs were repeated because the emulator was too slow to load the app (F74).
- [ ] **F125.** On phones and in production: scan the QR on a screen and on a printed card, print on
      a real printer from iOS and Android, share the link into Messages and WhatsApp and check the
      preview, and open a join link from Notes with the app installed (needs S1 on iOS and the Play
      signing fingerprints on Android).
- [x] **F126.** Done 2026-12-28, from a second code review. After the reveal nobody new can join, but
      the list menu, Manage and the camera still offered the code, the list's Share link said to
      join and take photos, and the link preview still said "You're invited to shoot". The code and
      the table cards now go at the reveal, Share says the photos are on LingerCam, and the preview
      does too. Copy link stays in Manage for the guests who joined. Two smaller fixes: a card for
      an event that ends on a later day gives the date, because on the second day "tomorrow" was a
      day late, and the invite's opening line follows the server's clock. Checked by
      `events.test.ts`, `invite.test.ts`, `site.e2e.ts`, `host.yaml` and `manage.yaml`.
- [x] **F127.** 2026-12-28. Invitations close when late joins end, including during a delayed
      reveal. Guests can still share a return link. Right-away events accept new guests until
      shooting ends. The server preview and app use the same rule.

### Before the reveal: event screen, countdown and Live Activity

- [x] **F92.** The event screen before the reveal and the Live Activity, checked on the iOS
      simulator and the Android emulator (the Live Activity on the iOS simulator). Found and fixed
      2026-12-22 and 2026-12-23: the line in place of the camera said "Reveals in 1m" through the
      reveal's last minute while the stat above it counted seconds; times in a 24-hour clock dropped
      the hour's zero ("0:23", "2:00"); the closed Live Activity said "Photos appear at" where the
      product says "Photos at"; the Live Activity cut its reveal line off at larger text sizes, and
      at the largest the card outgrew the Lock Screen's fixed height and lost its title (the line
      now wraps under the moments, and the activity's text stops growing at the largest standard
      size); and the event screen scrolled under the status bar with nothing behind it. Checked by
      the new `developing.yaml` (PRYA5M's 40 tiles and "1,460 more developing", then a live event's
      empty state and its closed one, reached through the screen's poll), passing twice from a fresh
      seed on both platforms, two new browser tests in `guest.e2e.ts` (the line's last minute in
      seconds; a 24-hour reveal time keeps its zero), and every QA step by hand on both. Code review
      2026-12-23: the closed card named only a time when the reveal was on a later day; it now names
      the weekday or date ("The camera has closed. Photos Saturday at 02:30."), checked on the
      simulator for a reveal later the same day, the next day and three days out. The status bar's
      shade now also follows the cover when it changes height. Second code review 2026-12-23: the
      closed card still named only a time for a next-morning reveal less than 12 hours after a late
      end ("Photos at 10:00."); it now compares the two days, checked by running `formatClosed` in
      Node. A camera that closed early or after an edit gave the Live Activity the end and reveal
      from the last shot, so the Lock Screen kept "3 of 5 shots left" until the old end; it now
      takes them from the closing summary, checked by running `activity.ts` against a stand-in
      module. A right-away event with no photos yet said "No photos were taken at this event."
      under the camera button; it now asks for the first photo, checked by a new browser test in
      `guest.e2e.ts`.
- [ ] **F93.** On a physical iPhone, with a development build and then the `pnpm device:prod` build:
      the Live Activity and Dynamic Island through a shooting window (shots left, the Candle bar,
      moments, the reveal line, "Your roll is done", the closed card, gone after the reveal), at the
      default and the largest text size, and in a time zone other than the event's. On the
      simulator, the first change of text size kept the card's old height, clipping it until the
      next update; check whether a phone does the same. Found 2026-12-23.
- [ ] **F94.** An activity whose app isn't opened again after the camera closes stays on the Lock
      Screen, showing the closed card, past the reveal, until iOS takes it away. Without Live
      Activity pushes (plan, 2026-11-01) only the app can end it, and it does on its next launch.
      When the app observes closure it now requests dismissal by the reveal. A server change
      while the app stays suspended still requires an ActivityKit push.
- [x] **F95.** 2026-12-24. The activity could keep its last shot count and original deadline
      after the guest left the camera or restarted the app. The camera and event screen now apply
      fresh summaries. Launch and foreground recovery find existing activities by code. The app
      tests exercise the native calls for early closure, schedule edits, retries, lost access,
      offline fallback and the reveal. Chromium uploads 41 photos and counts 40 developing tiles.
      See F93 for device verification.

### Gallery, viewer, likes and people

- [x] **F96.** 2026-12-25. The gallery after the reveal, checked on the Android emulator and in
      Chromium against the local stack; iOS is F98. Found and fixed, with F24: on Android a level
      pinch turned the page and an upright one could close the photo; most people in a large event
      had no face, because faces came from the photos the grid had loaded (they now come with the
      people list); an Only me guest saw everyone's shot counts and rolls that said no photos were
      taken; a roll, a people list or a next page that failed to load looked empty, and Try again
      reloaded something else; closing a photo far down a long grid sent the grid back to its first
      page; and an invite answered before signing in kept a host out of their own event. Checked by
      `gallery.yaml`, `gallery-error.yaml` and `like-offline.yaml` on Android, twice from a fresh
      seed, new tests in `gallery.e2e.ts`, `gallery.test.ts` and `events.test.ts`, and every QA step
      by hand. The code review found a refresh that left photos past the first page out of date and
      a failed next page that asked again about once a second on Android; both fixed.
- [x] **F97.** In an Only me event the reveal's push and email count everyone's photos ("7 moments
      from 6 people"), but a guest opens the event to their own. `revealedCounts` in `reveal.ts` is
      worked out once per event. Send those guests the line without counts, or their own count.
      2026-12-25. Only me guest pushes and emails omit totals, including addresses added
      after reveal. The host push retains counts, and anonymous summaries omit private totals.
- [ ] **F98.** The gallery on a real phone and in production. Still to do by hand: zoom, swipe and
      the like's haptic on a real phone, and RVW8TF and RVW4PP in production. The simulator part is
      done, 2026-12-25: every QA step by hand on iOS 26.5, and `gallery.yaml`, `gallery-error.yaml`,
      `like-offline.yaml` and the new `people.yaml` twice from a fresh seed on iOS and Android.
      Found and fixed: a link opened while People was open left the list over the next event, or an
      empty sheet that locked the app; an Only me guest was promised everyone's photos before the
      reveal; the line after saving everything ran two sentences together. The code review of F96
      found, all fixed: a photo that arrived late moved the viewer to another photo while Like, Save
      and Remove kept acting on the first; a like or a removal made while the grid was being checked
      was undone on screen; late photos could leave a gap in a long grid; People kept its counts
      from before the reveal; and the line about failed photos moved the grid under someone who had
      scrolled down. Tests in `gallery.test.ts` and `gallery.e2e.ts`; browsers keep the viewer in
      place by themselves, so that fix was checked by hand on both simulators.

### Coming back: joined events, the email link and the archive

- [x] **F113.** 2026-12-28. The joined events on Welcome, the host's home and the web root, a
      reinstall, the email link to another device and an archived event, checked on the iOS 26.5
      simulator, the Android 16 emulator and in Chromium and WebKit against the local stack. Found
      and fixed: the joined events were one flat list, newest join first, with archived ones among
      the live; a host's own event that the phone had also joined was listed twice; the list was
      gone after a launch with no connection; an event just joined could be missing from it for 30
      seconds; "Find your photos" cut off a longer email address; and on Welcome the list ran into
      the sign-in button and scrolled through the clock. The code review found that a host waiting
      on a slow connection didn't see the joined list, and that their own event could show in it
      while their list couldn't load; `GET /v1/joined` now leaves a signed-in host's own events
      out. Checked by the new `joined.yaml`, twice from a fresh seed on both platforms,
      `groups.test.ts`, new tests in `guest.e2e.ts` and `events.test.ts`, and every QA step by hand.
      A second code review the same day found, all fixed: on iOS a swipe on Welcome left a dark bar
      over the top of its photo; signing in dropped the kept list before the new one had loaded, so
      a weak connection lost it; an event stayed listed after the host removed the guest or the
      email link moved them to another device; and a list that couldn't load didn't come back with
      the connection, a pull to refresh or Try again. Tests in `api.test.ts` and `guest.e2e.ts`,
      and `reveal.test.ts` now checks that an address that never joined gets no email. The bar was
      checked by hand on the simulator.
      Confirmed removals and transfers now prune the stored list even if the list endpoint is down.
      A damaged copy is ignored until a fresh list arrives.

- [ ] **F114.** Coming back on a real phone and in production. Still to do by hand: join RVW4PP in
      Safari on an iPhone and in Chrome on a laptop, and see it listed at
      `join.lingercam.app/` in each. After a real event's reveal, move from one to the other with
      the email link. The first part was rehearsed locally with `review-seed` in WebKit and
      Chromium, 2026-12-28. Safari clearing storage after 7 days is F15.
### The recap

- [x] **F115.** The recap taken through QA on 2026-12-25, on the iOS simulator, the Android emulator
      and in Chromium against the local stack. Landscape photos slid off the screen and left black or
      the previous photo under the wrong name; going back drew a photo twice; the photo on its way
      out jumped back before it faded; tapping left went forward in a browser; the recap restarted
      when the photo on screen had been hidden; "Saved to Photos" never showed on iOS, covered the
      buttons on Android, and sometimes stayed invisible there with animations off; and Pause was
      offered with Reduce Motion on, where it did nothing. All fixed, with five new cases in
      `gallery.e2e.ts` and a Maestro flow, `recap.yaml`. The recap's motion on a real phone and
      RVW8TF in production still need a person.
- [x] **F116.** A recap slide whose photo hadn't arrived yet showed the previous photo, or a black
      screen, under the new photographer's name, Save and Share took a photo that wasn't on screen,
      and the slide moved on after 5 seconds whether or not it had loaded. Fixed 2026-12-25: a slide
      starts as its photo's own colours, and its 5 seconds start when the photo arrives or fails.
      Reproduced in Chromium with a held-back photo (`gallery.e2e.ts`), and checked there and on the
      Android emulator with photos arriving 9 seconds late.
- [ ] **F117.** With Android's animations off, anything that fades in with Reanimated's `entering`
      can stay invisible: the fade is cut to a single frame, and Reanimated drops that frame when it
      arrives before the view is mounted. Seen on the toast (1 save in 8 on a busy emulator) and
      fixed there on 2026-12-25 by not fading under Reduce Motion. Also seen on the photo viewer,
      which opened without Back, Save or Share. Entry animations now stay off on the viewer,
      sheets, join, camera and creation screens when Reduce Motion is enabled. Verify on a phone
      with animations disabled.
- [x] **F118.** Three more recap faults, found in review and fixed on 2026-12-25, each with a case in
      `gallery.e2e.ts`. With Reduce Motion on, the title never showed, because Reanimated skips a
      delay there. Nothing kept the screen awake, so a phone set to lock after 30 seconds would lock
      partway through; Expo keeps development builds awake, which hid it. The photo that took over
      from a hidden one started where the hidden one had got to and could leave within a second.
      Staying awake on a real phone in a release build still needs a person.
- [x] **F119.** Six recap faults found in a second review and fixed on 2026-12-28, each with a case
      in `gallery.e2e.ts` that failed first. A photo that failed once stayed a blur after the signal
      came back, and Watch again moved past it while it was still loading; now it's tried again each
      time its slide comes up. The screen could lock while a slide waited for a slow photo. In a
      browser, a wake lock granted after the recap was paused or closed was never let go. The title
      came back over the first slide when another photo had been hidden. After a refresh, or from the
      recap's own link, Close and See every moment went to Home and not to the event. With Reduce
      Motion turned off while the app was open, slides stood still until a restart, because
      Reanimated reads the setting only at launch.
- [x] **F120.** Found 2026-12-28 while reviewing the recap, by reading the code. The camera in a
      browser lets go of its wake lock the way the recap did, so leaving before the browser grants
      it can keep the screen awake (`useStayAwake` in `shutter.tsx`). After a refresh, the photo
      viewer and the camera also close to Home and not to the event, because Home is always beneath
      them and `canGoBack()` is always true. Fixed 2026-12-28 by dismissing to the event and
      sharing a focus-aware wake lock with the recap. Both direct links have browser checks.
### Saving and sharing photos

- [x] **F121.** Saving one photo, Save all, photo access and sharing, checked on the iOS simulator,
      the Android emulator, desktop Chrome and WebKit as an iPhone. Found and fixed 2026-12-26: on
      Android, Save all made no album for a title with punctuation ("Emma & Daniel's Wedding day")
      and asked for music and then photo access it didn't need, where refusing changed nothing; the
      event redrew for every photo saved, which slowed Android about five times; the 2048 px line
      was used up by saving a single photo, so Save all never showed it, and it followed "saved to
      Photos" without a full stop; a share that failed said nothing; browsers said "Saved to Photos"
      for a download and copied an event's link without a word; notes covered Like and Save; a
      shared photo's file had a random name and was never cleared; at the largest text size the
      photos covered "Stop". `photo-access.yaml` checks refused and add-only access on iOS, and
      saving without access on Android; it and `gallery.yaml` pass on both.
      The code review found four more, fixed the same day with tests: "Save or share" in the recap
      worked before its photo had loaded, photos swiped past kept downloading in an iPhone browser, a
      second share on Android wrote over the first one's file, and an emoji in a title could leave an
      Android album with no visible name.
      A second code review on 2026-12-28 found three more, fixed the same day. In an iPhone browser,
      going back to a photo after leaving the next one before it arrived showed "Save or share" as
      ready when it wasn't, and Safari refused the tap; and on a slow connection the recap moved on
      before any photo could be shared, so its only way to save never worked. Both have tests in
      `gallery.e2e.ts`. `gallery.yaml` and `photo-access.yaml` failed on a new simulator, where the
      app hasn't asked to add photos yet and Photos hasn't been opened; both now start from there.
- [ ] **F122.** On a real iPhone: save one photo and all of an event from the app, with access
      allowed, refused and add-only; share a photo to Messages. In Safari on a slow connection, tap
      "Save or share" in the viewer and the recap and choose Save Image. Then in production, RVW8TF
      with the review login and RVW4PP in Safari. Both were rehearsed locally 2026-12-26, on the
      simulator and in WebKit with a stand-in for the share sheet.
- [ ] **F123.** At the largest text size the event's "Revealed" stat is cut to "Reveal…". Found
      2026-12-26 on the iOS simulator. The three values now fit to their columns. Verify at maximum text size on iOS.

### Remaining launch review

Grouped by area. Each one has a failure that a real event can hit.

**Uploads**

- [ ] **F55.** Android: the app crashes 35 to 51 seconds after the camera opens on the emulator
      (SIGSEGV on the UI thread, in the worklets runtime or Hermes). Found 2026-12-20. Taking
      photos without drawing each frame kept it alive for 183 seconds, and drawing the frame
      without Linger's look still crashed, so the fault is in VisionCamera-Skia's preview path,
      not in our shader. Photos already taken are kept and sent when the app opens again. Check
      on an Android phone; if it crashes there, upgrade VisionCamera-Skia or report it upstream.
      2026-12-21. LCM-9 owns the Android preview fix and phone check. Its emulator run
      passed five minutes without Skia.
- [x] **F56.** The app never heard that the connection was back. `_layout.tsx` configured NetInfo
      after `uploads.ts` had added its listener, and configuring NetInfo drops the listeners it
      has, so a waiting photo waited out its backoff (up to a minute) and the event screen kept
      saying "You're offline". Found and fixed 2026-12-20: `network.ts` configures NetInfo before
      anything listens; on reconnect the upload queue starts its backoff over and the event screen
      reloads. Checked on the Android emulator with airplane mode (sent within 2 to 3 seconds of
      the network returning); `uploads.yaml` has an Android segment that fails without the fix.
      On iOS the simulator can't lose its network, so the reconnect is still to check on a phone.
- [x] **F57.** A photo whose upload failed because storage was down waits out its backoff after
      storage is back, up to a minute (60 seconds measured on the emulator). Found 2026-12-20.
      Storage coming back isn't a network change the app can see. Fine for a short outage; revisit
      if R2 outages turn out to be more than rare.
      2026-12-21. Foregrounding or pressing Try again on the event retries immediately.
      Background retries still back off to avoid hammering storage.
- [ ] **F58.** Local only: the RustFS container (`linger-s3`) was killed for memory once during
      the uploads QA on 2026-12-20 (exit 137). `docker compose start storage` brings it back. Give
      it a memory limit with headroom in `docker-compose.yml` if it happens again.

**Developing and storage**

- [x] **F1.** Develops give up after three quick retries, so a short storage outage leaves a shot uploaded
      forever: never shown, never refunded, original kept. Sweep old uploaded shots, retry with
      backoff, then mark failed and refund.
      Done 2026-11-08: develops retry with backoff for about three hours, and a sweep every 15
      minutes queues uploaded shots again when no job is waiting (after 30 minutes) and fails and
      refunds them after six hours. API test.
- [x] **F2.** Develop reads the whole upload into memory after only a size check at confirm, so a file swapped
      in afterwards can run the instance out of memory. Check the size again before reading.
      Done 2026-11-08: the develop checks the size again before reading the file, and fails and
      refunds an original that is missing or over the limit. API test.
- [x] **F3.** Deleting a photo removes its row before its files, so a storage failure orphans them.
      Done 2026-11-08: the row goes first and the files follow in a `remove-files` job retried for
      most of a day, so a storage failure delays the delete instead of orphaning the files. The same
      job removes a removed guest's photos.
- [x] **F4.** Deleting an event or an account runs inside the request: about 18,000 objects for a 6,000-photo
      event, against the app's 20-second timeout. Move it to a job.
      Done 2026-11-08: the rows are deleted in the request and the files in a `remove-files` job
      (`deletion.ts`). API tests wait for the job.
- [x] **F5.** Account deletion skips each event's teardown, so guests' reveal reminders still fire for deleted
      events. Run the event teardown for each one.
      Done 2026-11-08: account deletion runs `deleteEvent` for each event: devices hear quietly,
      queued checks are cancelled and the files go in a job. API test: a guest phone gets the quiet
      "deleted" push and the event's checks are gone.
- [x] **F6.** Covers: `hasCover` is set before the upload, so a failed upload leaves a broken link. HEIC is
      accepted, which most link previews can't show, and covers up to 15 MB are served as the preview
      image. Convert to JPEG on the device, and set the flag after the upload.
      Done 2026-11-09: the app uploads a 1600 px JPEG copy drawn from the photo's pixels, so no
      HEIC and no location (`cover.ts`), then confirms at `/cover/done`, which checks the file
      arrived and is at most 3 MB before the event shows it. Only JPEG is signed. API tests; the
      missing GPS is still to check on a phone (S5). Since 2026-12-18 the upload lands at
      `cover-upload.jpg` and `/cover/done` moves it into place, so a new cover that was never
      confirmed isn't served in place of the old one, and one that is too large leaves the old
      cover as it was. API test.
      2026-12-21. The app now sends a unique upload ID and confirms the version it edited.
      A concurrent replacement or removal invalidates stale confirmations.
- [x] **F7.** Renew recap links and remove the page limit from Save all.
      The server rechecks visibility on renewal. Downloads follow cursors to exhaustion and reject loops.
      Checked 2026-12-25: a recap left past its links' expiry loads the slides it hadn't, in Chromium
      with the clock moved on, and on the iOS simulator and Android emulator with two-minute links.
      2026-12-26: Save all kept every photo of a 6,100-photo event on the iOS simulator, the Android
      emulator and desktop Chrome, and `gallery.e2e.ts` now checks one of 6,120.

**Joining and abuse**

- [x] **F8.** "Make room" is still offered, and sold, after joins have closed. Gate it on `joinsOpen` in the
      app and the API.
      Done 2026-11-09: the app hides Make room after the late-join hour, and the API refuses a tier
      for a started event that no one new can join (`joins-closed`) before any payment starts. The
      add-on still sells. API test.
- [x] **F9.** Joins have no rate limit, so a script with the code can fill a free event's 10 places. Add a
      per-IP join limit alongside Remove guest.
      Done 2026-11-09: one address gets 20 new places per event and 60 across events in 10
      minutes; rejoining doesn't count. That slows a script but can't stop one address taking a
      free event's 10 places, which is below what a venue's Wi-Fi needs; Remove guest is the
      answer there. Moves to Postgres with F11. API test.
- [x] **F10.** Late uploads trust the phone's time, so someone who joined after the end can add photos for up
      to 7 days after the reveal. Require the photo's time to be after the guest joined.
      Done 2026-12-20: a photo taken more than a minute before its guest joined is refused with
      409 `not-shooting`, like any photo outside the window. The minute covers the app's clock,
      which follows the server's whole-second Date header and drifts after that. API test
      (`shots.test.ts` › late photos), core test (`canReserve`) and a request with an hour-old time
      against KRK2NT. On 2026-12-21, also reject guests who joined at or after closing, even within clock slack. The in-app check with the phone's clock set back is still to do on a phone.
- [x] **F11.** The rate limiter lives in memory per instance, so it doesn't hold with two or more instances,
      and it slows down past 50,000 keys. Move it to Postgres.
      Done 2026-12-22: limits live in a `rate_limits` table, one row per key (a keyed hash of the
      address, email or device, never the value) with the times of its recent tries, taken in one
      atomic statement, so they hold after a restart and across
      instances; an hourly `expire-limits` job drops keys idle for a day, and the seed clears them.
      A join's places are counted inside its transaction. API tests (`limits.test.ts`, and
      `events.test.ts` › guessing codes › "the limits hold after a restart and on a second
      instance"), and a restart and a second API instance against the local stack.

**Purchases**

- [ ] **F12.** A purchase that can't be applied after Apple charged is dropped without telling the host.
      Re-check what's due just before buying, and show a refund path when applying fails.
- [x] **F13.** The startup check doesn't require the RevenueCat key, its webhook secret or the Expo push token,
      and `eas.json` doesn't set the RevenueCat public key. A release build without it calls the
      development claim and fails the reviewer's paid start.
      Done 2026-11-09: an EAS production build stops in `app.config.ts` without the platform's
      RevenueCat public key (set as an EAS environment variable, not in `eas.json`). The API logs
      "not ready for the stores" at startup while any of the three server settings is missing;
      it doesn't refuse to start, because production runs before RevenueCat exists (S2). Since
      F26 a release build without the key says paid plans aren't available.
- [x] **F14.** Stripe refunds have no idempotency key, so a retried webhook can refund twice.
      Done 2026-11-09: the refund carries a key from the checkout session and the refunded
      products, so a retry within Stripe's 24 hours can't pay twice; after that, the recorded
      refund rows make the retry apply nothing new.

**Guest web camera**

- [x] **F59.** Safari's private browsing refuses a Blob in IndexedDB, so photos waiting to send
      were held in memory only and a reload or a closed tab lost them. Found 2026-12-20 in WebKit,
      whose test contexts behave the same. Done 2026-12-20: the queue keeps the photo's bytes,
      which private browsing accepts. Playwright test in Chromium, with Blobs refused, and WebKit.
- [x] **F60.** A browser with no camera, or one it couldn't start, was reported as having blocked
      the camera, and the join sheet stopped there with "Allow it from the address bar", which
      Safari on iPhone doesn't have. Found 2026-12-20 on the iOS simulator. Done 2026-12-20: only
      a refusal reads as blocked, the camera screen explains the rest, and the line now says "this
      site's settings". In review, a camera that won't start (another app using it) said there was
      no camera and offered nothing; it now says to close the other app, with Try again. Playwright
      tests.
- [x] **F61.** After a reload the camera's counter showed the shots left from the copy saved on
      the first visit, then one fewer while a photo whose send the reload had cut off waited out a
      2 second retry. It settled right and no photo was lost. Found 2026-12-20 in WebKit. Done
      2026-12-20: the saved copy no longer overrides the device's own count, and a fresh start
      retries at once. In review, a count the server read before a reservation, but that arrived
      after it, still showed one shot too many; a fetched copy now dates from when it was asked
      for. Three Playwright tests, in Chromium and WebKit.
- [x] **F62.** Flash's state (Auto, On, Off) wasn't exposed to screen readers on the web, because
      React Native Web drops `accessibilityValue`. Done 2026-12-20: browsers also drop
      `aria-valuetext` on a button (checked in Chromium's accessibility tree), so on the web the
      state is in the button's name, "Flash, Auto"; native keeps the value. The flash test checks
      the accessible name in a browser whose camera has a torch. The other uses are on host
      screens, which don't run on the web.
- [x] **F63.** There's no service worker, so reloading the page with no signal shows the browser's
      own offline page instead of the camera. Photos waiting to send are safe and go once the
      guest reloads with signal. Found 2026-12-20. Caching the app shell would let the camera
      reopen offline.
      Done 2026-12-21. The production export caches only the app shell and static assets. Chromium reloaded the camera offline and delivered five queued shots on reconnect.
- [ ] **F64.** On a phone: Instagram's and WhatsApp's own browsers on an iPhone and an Android
      phone, the live preview with the look in Safari, and the flash firing in Android Chrome.
      WhatsApp on iPhone opens links in Safari's own view, whose user agent is Safari's, so if the
      camera fails there no line can tell the guest. Found 2026-12-20; the simulator and the
      emulator can't show these.
- [ ] **F65.** Local only: the Android emulator `linger_pixel` restarts its system server in a loop
      (the watchdog's "GOODBYE") when the Mac is busy, and didn't finish booting after a restart,
      so the guest web camera's Android steps ran in desktop Chromium with a Pixel profile and a
      fake camera. Found 2026-12-20 at a load average of 25 to 75.
- [x] **F66.** A photo is saved to the browser about 10 to 45 ms after the counter shows it,
      so a reload or a closed tab in that moment loses it, and it's counted as couldn't be read.
      Found 2026-12-20 when a script reloaded the instant the counter changed; a person's reload
      doesn't land there. The order is older than this work. Holding the counter until the
      photo is saved, or asking before leaving while one is saving, are the choices.
      Done 2026-12-21. Capture waits for the browser write before publishing the count. Storage failures still fall back to memory for the current visit.
- [x] **F67.** The full browser suite makes more than 60 joins in ten minutes from one address,
      so the join limit refused the last ones once the new web camera tests were in. Found and done
      2026-12-20: a development-only `POST /v1/dev/limits/reset` clears the limits, and each test
      file calls it first. API test; the suite passes in Chromium (83) and WebKit (28).
- [x] **F68.** The camera's last-photo button reads "That was your last photo. See the event" to
      a screen reader even with shots left, which sounds like none are. Found 2026-12-20; the copy
      is older than this work.
      Done 2026-12-21. The thumbnail now says “Most recent photo. See the event”. Checked after an offline reload and reconnect.

**Web guests**

- [x] **F15.** On the web, the guest's place lives in browser storage, which Safari clears after 7 days without
      a visit. A guest returning for a reveal two weeks out is locked out unless they left an email.
      Ask for the email when the reveal is more than a few days away.
      Done 2026-12-29, Playwright in Chromium and WebKit and Safari on the iOS simulator: when the
      reveal is more than three days off, the event screen asks before any photo and says why. A
      guest whose address is known isn't asked again. F131 is what's left.
- [x] **F16.** In iOS Safari, Share starts after a download, which Safari refuses on slow connections, and Save
      goes to Files. Load the photo when the viewer opens, and make Share the main way to save on iOS.
      Done 2026-12-26, Playwright tests with an iPhone's user agent and a share sheet that refuses a
      late tap, and WebKit by script with each photo taking 3 seconds: the viewer and the recap load
      the photo on screen, then one "Save or share" button opens the sheet straight from the tap.
      Photos swiped past stop downloading. A real iPhone is F122.
      2026-12-28: each recap photo's five seconds start once it can be shared (F121).
- [x] **F17.** In-app browsers (Instagram, Facebook) report no camera. Tell guests to open the link in Safari or
      Chrome.
      Done 2026-12-20, Playwright tests with Instagram's iPhone and Android user agents in Chromium
      and WebKit: in an app's own browser the join sheet says "Open this page in Safari" (or
      Chrome, on Android), shows the link with a Copy link button and doesn't ask for the camera.
      A guest who already joined there gets the camera if it opens, and the same line if it
      doesn't. A site added to the iPhone Home Screen keeps its camera, and a copy the browser
      refuses says so. Real apps on a phone wait for F64.

**Operations**

- [x] **F18.** The health check includes storage, so a storage blip fails every instance. Keep a shallow check
      for Render and a deep one for alerts.
      Done 2026-11-07: `/health` checks the database only, `/health/deep` adds storage. API test.
- [x] **F19.** The 5-second graceful stop is too short for jobs in flight.
      Done 2026-11-07: jobs get 30 seconds to finish, and Render waits up to 60
      (`maxShutdownDelaySeconds`).
- [ ] **F20.** Every guest polls exactly 3 seconds after the reveal, a burst of 200 to 400 requests per event.
      Add jitter in the app and a short per-event cache.
- [ ] **F21.** Expired sign-in codes are never cleaned up, and deleting a host also deletes purchase records
      that may need keeping for tax.
      Codes done 2026-12-15: an hourly `expire-codes` job (at :47) deletes codes past their expiry.
      Checked by an API test and on the local stack from the simulator and the emulator. The
      purchase records wait on D5.

**Create an event (LCM-4)**

- [ ] **F73.** Your events keeps every card mounted and decodes every full-size cover. On the
      seeded demo account (about 25 events) the Android development build reached 940 MB, 540 MB
      of it native heap, and a 4 GB emulator's low-memory killer started stopping other apps.
      Found 2026-12-17 in the create-event QA run. Use a virtualised list and cover thumbnails
      for the cards, then measure a release build on a low-end Android phone.
- [ ] **F74.** Local only: on this Mac under load, Android Maestro runs fail for reasons outside
      the app. A cold development launch reloads a 20 MB bundle and took up to 50 seconds to show
      anything, Maestro's Android driver sometimes stalls for two minutes on `inputText` or a
      screen dump, and the emulator slows as memory runs out (F73). `open.yaml` now waits 120
      seconds for the first screen. Run Android flows right after a fresh seed on a freshly booted
      emulator, or against a release build. Maestro's `inputText` and `hideKeyboard` can also leave
      Gboard believing its hidden keyboard is open, and it then swallows the hardware back button
      in every app until `adb shell ime reset`, even across restarts. Typing and pressing back by
      hand (or with `adb shell input`) doesn't do this, so a check of the hardware back button
      resets the keyboard first and drives that part with adb.
      2026-12-22, the moderation QA run: it happened again, with this Mac's swap nearly full. A
      cold development launch showed "isn't responding" and stayed blank for two minutes, the
      Maestro driver wouldn't start until the emulator was restarted, and the local storage
      container was stopped once. `open.yaml` now answers "isn't responding" with Wait and keeps
      waiting for the first screen.

**Found in testing**

- [x] **F22.** Storage and network errors were logged with an empty message, because AWS SDK
      errors keep the detail in their name, code and cause. Done 2026-11-04: `errorDetail` includes
      them. Checked by API tests.
- [ ] **F23.** Local only: Docker's 3.8 GB VM runs about 23 containers across projects, and it
      kills Linger's storage container (exit 137) under load, which takes uploads and deletes down
      with it. Raise Docker Desktop's memory to 8 GB, or stop other projects' containers while
      testing Linger. Production storage is R2, so this doesn't carry over.
      2026-11-06: it happened again during the device setup, this time reported as
      `OOMKilled=true`, and it cut the seed short.
- [x] **F24.** 2026-12-25. A photo tile that fails to load stays grey until the app restarts: expo-image
      doesn't retry, and the gallery keeps the failed URLs. Found when storage went down during the
      device setup; guests on weak venue Wi-Fi would see the same. Retry failed tiles when the
      screen regains focus, on pull to refresh and when the network comes back.
      2026-12-25: a photo that fails tries again after 2 seconds, then less often up to every 30,
      and at once after any refresh. From the second failure the grid says "Some photos couldn't be
      loaded." with Try again. The cover, the viewer and the faces in People retry the same way.
      Checked by stopping and starting storage on the Android emulator, with both Try again and pull
      to refresh, and by a browser test in `gallery.e2e.ts`.

- [ ] **F25.** Large events loaded slowly and showed grey cards. Found 2026-11-07 on the festival:
      the reveal's cards and the grid were grey until each photo downloaded. Part of it was the
      interrupted seed (F23), which left files missing; the rest is loading.
      2026-11-07: every developed photo now carries a thumbhash (about 25 bytes) that the grid,
      the reveal's cards, the viewer, the recap and People draw at once, in the photo's colours;
      photo URLs are signed from the start of the hour, so they repeat for an hour and can be
      cached; developed photos and thumbnails are stored with a one-year immutable Cache-Control;
      the gallery returns 60 photos a page and loads the next page two screens ahead (three photos
      ahead in the viewer). Still to do with stage 3: the CDN in front of R2 (needs
      `lingercam.app`'s DNS on Cloudflare, D4), and the 1024 px grid image.
- [x] **F26.** A release build without a store key offered paid plans, then failed with "There's no
      event with that code": it fell back to the development claim, which production answers with
      `not-found`. Found 2026-11-08 on the first phone build against production.
      Done 2026-11-08: such a build now says paid plans aren't available yet; development builds
      keep the claim.
- [x] **F27.** `pnpm check` has no Node that passes it locally. On Node 26 (time zone data 2026e,
      where British Columbia keeps daylight time all year) three reveal tests in
      `packages/core/src/reveal.test.ts` that use `America/Vancouver` fail; on Node 22.21 (2025b)
      they pass, but the site's typecheck stops because Astro needs Node 22.23.4 or later. Found
      2026-12-15. The tests moved to `America/Los_Angeles` the same day and pass on both; `pnpm
      check` passes on Node 26.
      Done 2026-12-16: `package.json` already asks for Node 26 or later, CI runs `node-version: 26`
      and Render's `NODE_VERSION` is 26. Locally, a commit from VS Code ran the pre-commit hook on
      nvm's default Node 22.21 and the site's typecheck stopped it; `.nvmrc` now says 26 and the hook
      switches to it through nvm. The hook passes when started with Node 22 first on PATH.
- [x] **F28.** The sign-in sheet on Android: the keyboard covered the field, the field didn't open
      the keyboard, Back closed the sheet mid-typing, the handle couldn't be dragged, and after Back
      on the email step the code step came up without a keyboard. On iOS a code field's letter
      spacing stayed on the next placeholder, and the first tap after a pull to refresh that found
      the session ended was lost. Found 2026-12-15 in the sign-in ticket's QA.
      Done 2026-12-15: simulator and emulator, with `flows/signin-limits.yaml` added for wrong
      codes, the resend countdown and the lock.
- [ ] **F29.** Most Maestro flows only run on an iOS simulator that has already answered the
      "Open in LingerCam?" prompt: they use `openLink` and plain-space titles, and Android joins a
      title's last two words with a no-break space. The sign-in flows handle both (`.docs/qa.md`).
      Found 2026-12-15. Move the rest to `open.yaml` and dotted titles.
      2026-12-23: `reveal.yaml` is written that way and runs on both (F99).
- [x] **F30.** The Terms and Privacy links on Welcome are 17 points tall, under the 44 that Apple
      asks for (Terms 37 by 17, Privacy Policy 80 by 17 on the simulator). Found 2026-12-15. Give
      each link a larger hit area. Fixed 2026-12-17 with separate 48-point targets.
- [x] **F31.** The review login's code could be guessed without end. Its address skips the
      per-address code limits and every new code resets the five tries, so only the per-IP limits
      slowed a guesser: 40 wrong codes from 8 addresses, then the right one signed in. Found
      2026-12-16 in the sign-in ticket's review.
      Done 2026-12-16: 20 wrong codes in a day for a fixed-code address (the review login, and the
      demo hosts locally) refuse it with "too-many", the right code included. Checked by an API
      test.
- [ ] **F32.** On Android, the first-sign-in name sheet comes up with the field focused and no
      keyboard: it opens as the sign-in sheet closes. The same sheet from Settings opens the
      keyboard. Seen on every try on the emulator (`screens/signin.yaml`, then the input method
      reports `mInputShown=false`); a longer focus delay (800 ms) didn't help. The name is prefilled
      and saves, so a tap on the field is all it costs. Found 2026-12-16 in the sign-in ticket's
      review.

**Guest limits (LCM-5)**

- [x] **F47.** A free event that filled up never told its host, because the "is full" push only
      went out when someone was turned away, and the full sheet sends no join. Found 2026-12-18 in
      the guest-limits QA run on iOS and Android.
      Done 2026-12-18, API test and both simulators: the join that takes the last place sends it,
      once per guest limit, without that guest waiting for it; a refused join still sends it if
      that one didn't. Room made before it goes out cancels it, a failed push no longer turns the
      refusal into a server error, and at 250 guests, with no bigger size to buy, it only says the
      event is full.
- [x] **F48.** A host's phone only linked its push token at a notification tap or an event's
      reminder, so a host who just signed in heard nothing about their events. Found 2026-12-18.
      Done 2026-12-18, iOS and Android simulators: the token is sent as soon as a host signs in,
      and again after signing out and back in.
- [ ] **F49.** Android phones get no push token: the app has no `google-services.json` and EAS has
      no FCM V1 key, so hosts on Android never hear that an event is full or revealed. Found
      2026-12-18. Needs a Firebase project for `app.lingercam`.
      2026-12-29: until then an Android phone relies on its own reminder, for hosted and joined
      events, on time once exact alarms are allowed (F130). A reveal moved while the app is closed
      still reaches it only at the next launch.
- [x] **F128.** A phone that registered for push dropped its own reveal reminder even though the API
      had no `EXPO_ACCESS_TOKEN` and skipped the push, so nobody on an iPhone heard about a reveal.
      Found 2026-12-29. Done the same day, API and unit tests and both simulators: `POST /v1/push`
      says whether pushes will come (`sends`), and the phone keeps its reminders until they do. It
      registers again on each launch, since a pruned token never came back. Reminders also follow
      a new event name, and cover a host's own events without opening them first. A review the same
      day found four gaps, fixed and checked on both simulators and by a unit test: signing in
      again left a host without reminders, a reveal already opened was announced again at its old
      time, coming back to an open app didn't move them, and a rename waited for the next launch.
- [x] **F129.** One failed call to Expo, or a crash right after the reveal, lost the reveal push for
      good. Found 2026-12-29. Done the same day, API tests and a local rehearsal with a fake Expo
      service: pushes and emails are queued in the reveal's own transaction (`reveal-push`, 100
      phones a job) and retried for about an hour. A suspended event's push waits until it's back.
      A finished job is deleted after an hour, since it holds the event's name and push tokens.
- [x] **F130.** Android could deliver the reveal reminder up to an hour late, because the app never
      asked for exact alarms. Found 2026-12-29 (58 seconds late on a two-minute wait). Done the
      same day on the emulator, within seconds: after Turn on, a card offers Settings once. See D13.
- [ ] **F131.** A browser guest who loses their place while the event is still live can't use "I
      joined on another device": the join sheet offers it only once the event has been over for an
      hour or has revealed, so they join again as someone new. It takes an event longer than a week
      in Safari. Found 2026-12-29.
- [x] **F132.** Finished `push-receipts` jobs keep push tokens for seven days (pg-boss's default),
      though the privacy policy says a deleted host's tokens go with the account. Give them the same
      one-hour limit as the reveal jobs (F129). Fixed 2026-12-31 and verified in the queue.
- [x] **F133.** Refusing the system's notification prompt hid the card for that event, so a guest with
      one event was never pointed to Settings (G249). Found and done 2026-12-29: the card stays and
      says how to turn notifications on. `notify.yaml` checks it on the same event.
- [ ] **F50.** Console warnings on every launch: expo-notifications says push token listeners don't
      work on the web, and Expo Router says `navigation.isFocused()` was called while rendering
      `__root`. Found 2026-12-18. Harmless today, but they hide real warnings.
- [ ] **F51.** On iOS, Home's "Coming up" label scrolls under the status bar instead of stopping
      below it. Found 2026-12-18.
- [x] **F52.** On Android the join sheet sat under the keyboard, so a guest couldn't see the name
      they typed or the Continue button, as the sign-in sheet did before F28. Found 2026-12-18 in
      the guest-limits QA run on the Android 16 emulator.
      Done 2026-12-18, the join steps on Android: the join sheet moves up with the keyboard on
      every platform, as the other sheets do.
- [x] **F53.** In the hour after the camera closes, a full event showed someone new "The camera
      has closed" and Join now, then refused them after they typed a name, and never opened up when
      the host made room. Found 2026-12-18 in review.
      Done 2026-12-18, `guest.e2e.ts` (ended and full): that hour shows the full sheet and waits
      for room, as it does while the camera is open.
- [x] **F54.** The "is full" push is marked as sent before it goes out, so if Expo is down at that
      moment the host never hears for that guest limit. Found 2026-12-18 in review. Low: an Expo
      outage at the moment an event fills.
      Done 2026-12-21. An exclusive job per event and limit retries until Expo accepts a push
      or the retry budget runs out. It skips stale limits and closed joins. API tests cover
      an outage, repeated joins and an upgrade.

**Moderation: report, hide, remove a guest and code guessing**

Taken through QA on 2026-12-22 on the iOS simulator and the Android emulator against the local
stack, fixed, reviewed and run again clean on both. Production checks are F42 and F110.

- [x] **F102.** The report email told LingerCam the host could act from "Manage tools", where hiding
      isn't, and said nothing about how LingerCam acts. Found 2026-12-22.
      Done 2026-12-22: it points the host to the photo's menu and lists `support photo`,
      `hide-photo` and `suspend` for the photo, each showing a preview before anything changes.
      Checked in Mailpit on both platforms.
- [x] **F103.** Removing a guest by holding their name in People showed no "<name> was removed from
      the event.", and the event screen then lost its gallery, recap button and faces until it was
      opened again. Found 2026-12-22.
      Done 2026-12-22: the toast shows above the People sheet and the gallery reloads. `moderation.yaml`
      on both platforms.
- [x] **F104.** A removed guest saw the sheet for strangers ("These photos are for the people who
      were there"), and on Android could join again after reinstalling, because the device id was
      new. Found 2026-12-22. The first fix also showed "This event couldn't be loaded." on the
      event screen and kept retrying waiting photos.
      Done 2026-12-22: the API answers a removed device with 403 `removed` and `viewer.removed`, the
      join and event screens say "The host removed you from this event.", waiting photos stop, and
      Android's device id is `ANDROID_ID`, which survives a reinstall (privacy policy and store
      labels updated). API test, both platforms before and after a reinstall.
      2026-12-25. Removed guests can save a refused photo and dismiss an unreadable one.
      The API also refuses a restore onto a removed device while leaving the link usable
      on another device. Removal takes a locked snapshot of the guest's photos.
- [x] **F105.** After hiding a person's photos, the event read "3 moments from 3 people": the
      moments dropped but the hidden person was still counted. Found 2026-12-22.
      Done 2026-12-22: the people count leaves them out too. `moderation.yaml`.
- [x] **F106.** A browser turned away for guessing codes was told "This event couldn't be loaded.
      Check your connection and try again." Found 2026-12-22.
      Done 2026-12-22: it reads "That's a lot of tries. Too many codes were tried from here. Wait a
      few minutes, then try again." Playwright on the web app, and the app on both platforms.
- [x] **F107.** LingerCam had no tool or runbook to hide a photo, remove one, suspend an event or
      remove a guest's email. Found 2026-12-22.
      Done 2026-12-22: `support` commands for each, every one with a preview before `--yes`, and
      "Acting on a report" and "Suspending an event" in `.docs/support.md`. A photo LingerCam hid
      can't be shown again by the host until `show-photo`. A suspended event answers as if it
      didn't exist, for its guests and its host, and its clock stops until it's given back. API
      tests (`support.test.ts`) and a local rehearsal; the production run is F42.
- [x] **F108.** Android confirm dialogs had teal buttons although F40 was done: the generated
      `android/` folder predated the Candle accent plugin. Found 2026-12-22.
      Done 2026-12-22: a clean `expo prebuild --platform android`; buttons checked on the
      emulator. A local Android build needs a clean prebuild after any config plugin change.
- [x] **F109.** "24 photos saved to Photos" and "Saved to Photos" ran into the next sentence
      without a full stop, and `gallery.yaml` failed on a fresh iOS simulator (the Photos first-run
      screen) and couldn't run on Android. Found 2026-12-22.
      Done 2026-12-22: full stops, and `gallery.yaml` passes twice in a row on both platforms.
- [ ] **F110.** On iOS, after "Hide photos from <name>", the next photo menu opened is empty to
      Maestro (only the status bar) until something is tapped, though it shows and works. It
      happens on the code before this change too, and not without the hide first. Found
      2026-12-22; the cause isn't found. Check with VoiceOver on an iPhone that the menu reads out
      after hiding someone; until then the QA flow taps that menu row by position.
- [x] **F111.** Found 2026-12-22 in the code review of moderation, and done the same day with an
      API test each: a suspended event's own guests counted as guessing codes each time they
      polled it, which could lock a venue's Wi-Fi out of every other event; `show-photo` made a
      photo public that the host or reports had hidden (it now only lifts LingerCam's hold); an
      event suspended over its reveal never sent its reveal (its clock now stops and catches up on
      `unsuspend`); and a waiting upload could still be confirmed into a suspended event.
- [x] **F112.** Found 2026-12-22 in the second code review of moderation, and done the same day:
      the `rate_limits` keys held raw IP addresses, device ids and sign-in emails, though the store
      privacy notes said addresses were never stored (keys are now a keyed hash, and the note says
      so); a reveal email held back while an already revealed event was suspended was never sent
      (`unsuspend` now sends the held emails, without a second push); the host's Show could undo
      a `hide-photo` that landed between its read and its write (the guard is in the update); and
      `remove-photo` on a photo still uploading left the late upload in storage (a second cleanup
      once upload links expire). API tests for each but the Show race, which no test can time.

## Later

Highlights read every shot per call; a partial index for gallery pages; serial checks when keeping
uploads; a second download when saving; a weekly orphan sweep; request ids in logs; gallery paging
that can miss late uploads until a refresh; guests renaming after the reveal; abandoned drafts;
upgrades charging the full tier price; and a few RevenueCat webhook edge cases.

### Settings and account deletion (LCM-3)

- [x] **F37.** Requests the privacy policy offers by email (deletion, a copy of the data,
      correction, objection, a guest leaving an event) had no written way to check who's asking or
      to carry them out. Done 2026-12-17: `.docs/support.md` and `pnpm --silent --filter api support`, and
      the policy now gives 30 days. Rehearsed locally through Mailpit and API tests; not run on
      Render yet (F42). Review the same day: a guest writes with the event's name and may have no
      email, and a joined guest can't change their name on the join sheet, so `support events`
      finds an event by name with its host's address and `support rename-guest` corrects a name;
      the commands' output is JSON only. API tests.
- [x] **F38.** 2026-12-19, Android emulator. The Android camera shows a blank viewfinder. Found
      2026-12-17 on the emulator. Two causes fixed 2026-12-17: the build's minimum was API 24,
      which leaves VisionCamera's HardwareBuffer path out (now API 26, D6), and the camera handle
      kept the screen re-rendering without end (now a ref). Still blank on the emulator, whose
      camera can't give the PRIVATE frame format at 1280x720. 2026-12-19: asking for YUV frames
      gave a picture, but black frames and native crashes in Skia's and Worklets' threads within a
      minute, so Android now shows VisionCamera's own preview without the live look, and the look
      is applied to each photo as before (D11). The viewfinder showed the camera, the screen stayed
      awake for five minutes and nothing crashed. A phone check is part of F77.
- [x] **F39.** Android: after creating an event, the hardware Back button does nothing on the event
      screen, because the create flow's back handler stays registered while that screen stays
      mounted underneath. Fixed 2026-12-17 by scoping the handler to focus.
- [x] **F40.** Android: system alerts use Material's teal accent instead of Candle. Needs the
      native theme's accent colour. Found 2026-12-17. Fixed 2026-12-17 in the create-event QA:
      `app.config.ts` sets the theme's `colorAccent` to Candle, checked on the emulator's date,
      time and discard dialogs.
- [x] **F41.** The event's stats read "1 Moments" to a screen reader. Fixed 2026-12-17 with a singular label.
- [ ] **F42.** Run each support command once on `lingercam-worker`'s Render shell against a test
      account, as `.docs/support.md` describes, and make sure someone reads support@lingercam.app
      within the 30 days the policy promises.
      2026-12-22: this now includes "Acting on a report" and "Suspending an event" (`photo`,
      `hide-photo`, `show-photo`, `remove-photo`, `suspend`, `unsuspend` and `forget-email`), all
      rehearsed on the local stack. Also send one report on production and check the email
      arrives, and that a host's phone gets "A photo at <title> was hidden after reports."
- [x] **F43.** A Stripe webhook retried after its event was deleted refunded products it had
      already applied, because the event lookup failed before the purchase was found on file.
      Found and done 2026-12-17: a transaction already on file is skipped. API test.
- [x] **F44.** A refund for an event or account deleted in the meantime wasn't recorded: the
      record pointed at rows that no longer existed. Found and done 2026-12-17: the record links
      only to what still exists. API test.
- [x] **F45.** A guest's device that keeps loading a deleted event counts a code miss each time,
      and after 20 in 10 minutes the API answers "too-many" instead of "not-found", so the camera
      and the join sheet stop saying the event is gone and show it as it was. A join sheet waiting
      for an event to start polls every 15 seconds, so it gets there in about 5 minutes. Found
      2026-12-17 in review. The cached summary now retains a deletion error until a successful reload.
- [x] **F46.** `shots.test.ts` "a custom event takes photos from before the end" fails now and
      then: it sets the reveal 2 hours from now a moment before the test helper sets the end 2
      hours from now, so a clock tick puts the reveal before the end. Found 2026-12-17 in review,
      once in three runs. The fixture now leaves an hour of margin.
- [x] **F75.** `pnpm check` failed on a machine with old QA scripts in `.scratchpad/`, because
      ESLint linted that ignored folder. Found and done 2026-12-18 in the create-event review:
      `eslint.config.js` ignores `.scratchpad/`.

### The camera

- [x] **F76.** 2026-12-19, iOS simulator, Android emulator, Maestro, Playwright and API tests. The
      camera taken through QA on both. Found and fixed: Friday office drinks (FFCE7D) was seeded to
      reveal at its end, so it never showed the closed line (now the next morning, API test); the
      camera hardware kept running behind the before-start, closed and empty-roll covers (stops
      now; web test); Android offered Flip with no camera on the other side, and a zoom sent
      before the camera started showed a red development error over the shutter; the zoom pill
      moved when the flash label changed; a camera that failed to start said nothing (now "The
      camera didn't start" with Try again, reported to Sentry); and the development seed's
      leave-the-guest route failed for a device that had joined on its own (API test). Built:
      LingerCam's own shutter sound (Q11), a native module that plays it as a system sound, so
      the silent switch mutes it on iPhone, and on Android only with the ringer on (else the
      system click, heard only where a region requires one); and the front screen flash hands
      Android's brightness back to the system. New `camera.yaml` (a five-shot roll, the flash
      remembered across a relaunch, before the start, and closing while open) passed twice in a
      row on both. After the code review's fixes every step and both flows passed again on both,
      the Android retake after a cold restart of the emulator, which had run out of memory.
      2026-12-21, the ticket's code review: LingerCam's sound now plays only on iOS 18 and later,
      because before that the camera's own click can't be turned off and both played (the system
      click stands in there); Android no longer plays a fallback system click, which the camera
      already plays where a region requires one; the camera stays off behind "This event couldn't
      be loaded" (web test); and Flip clears a failed start. `pnpm check` and the web camera
      tests passed; F79 and F80 added.
- [ ] **F77.** The camera on a physical iPhone and an Android phone, which the simulators can't
      show: the live film look, flash and the front screen flash at full brightness in a dark
      room, pinch and tap to focus, 0.5x, the haptics, the shutter sound with the silent switch
      off and on, and the screen staying awake. On Android also the plain preview (D11) and the
      sound with the ringer off. Then a `pnpm device:prod` Release build joining RVW4PP.
- [ ] **F78.** In regions that require a shutter sound (Japan, Korea) iOS plays its own click even
      when an app turns it off, so guests there hear it and LingerCam's sound together. iOS gives
      no way to tell. Found 2026-12-19 in review. Decide whether to keep both or play only the
      system sound there, by the device's region. 2026-12-21: Android does the same with the
      ringer on, since the camera plays the system click there whatever the app asks.
- [x] **F79.** "The camera didn't start" covers only a camera that can't be set up. One that fails
      after that (Android's critical camera errors, such as a camera disabled by a work profile,
      or an iOS session error) shows a blank viewfinder with nothing to tap, and isn't reported,
      because a zoom sent before the camera runs fails through the same callback and is let go.
      Found 2026-12-21 in the camera's code review. Reproduce on phones in F77, then tell the two
      apart.
      2026-12-21. Active session failures now show Try again even after setup. Only the
      known inactive zoom cancellation is ignored. Verify hardware interruptions on phones.
- [x] **F80.** The web test "offline with nothing cached: Try again loads the camera" clears all
      of the browser's storage, the guest's device included, so the camera sends it to the join
      sheet and the test checks the join sheet's copy, never the camera's. Found 2026-12-21 in the
      camera's code review. Clear only the cached event, as the new "an event that couldn't load
      leaves the camera off behind its cover" test does.
      2026-12-21. The combined test keeps the device, checks the route and camera state,
      retries without swallowing failures and waits for a live track.

### The reveal moment and right-away events

- [x] **F99.** 2026-12-23, iOS simulator, Android emulator, Maestro, Playwright and API tests. The
      reveal moment and right-away events taken through QA on both. Found and fixed: the moment's
      cards settled onto the first three tiles still showing their own photos, then cut to the
      grid's photos when the moment closed (each card now turns into its tile's photo as it
      lands); with Reduce Motion on, or Android's Remove animations, the moment cut to the grid
      instead of cross-fading, because Reanimated skipped the timings on its own reading of the
      setting, and on Android its stale reading after the setting was turned off left the
      moment's heading hidden (the moment now picks the fan or the cross-fade itself); in a
      right-away event a new photo made its row neighbour fade in again, and after that fix still
      flash blank, because FlatList's columns keyed a row by its photos and remounted it whenever a
      second photo joined (rows are now built in pairs and keyed by position); a reveal that
      landed more than 10 minutes late after the API had been down logged nothing (B11, API
      test); and with the API down but the phone online, the event screen said the photos would
      load "when you're back online" (it now says LingerCam can't be reached). Built:
      `reveal.yaml`, an at-end event that reveals with the screen open: the moment within 10
      seconds of the reveal, its counts and personal line, See every moment, and no moment on
      reopening. It passed twice in a row on both, and failed without the code that remembers the
      moment was seen. A development-only `POST /v1/dev/shots` gives an event developed photos
      from named guests, for device flows that can't upload. The ticket's note that CI fails on
      three time zone cases was out of date (F27 was done 2026-12-16): CI on main passes, and a
      next-morning reveal across the 28 March 2027 clock change lands at 10:00 in Warsaw.
      2026-12-23, the ticket's code review: a fanned card no longer shows its tile's photo while
      its own is still loading (the tile's photo appears only as the card lands); an unknown
      network state no longer counts as offline; the record of tiles already faded in lasts as long
      as the event screen instead of the app; and the late-reveal API test listens before it
      backdates the events, so the worker's minute sweep can't reveal them unheard. After the
      fixes the moment, its settle, the downtime copy and the right-away grid passed again on
      both, and `reveal.yaml` passed twice in a row on both. The last `pnpm check` and browser
      suite of that run stopped at a Postgres timeout, so they were run again on 2026-12-24.
      2026-12-24, a second code review, API tests, Chromium and the Android emulator. Found and
      fixed: photos taken in an event's last seconds were missing from the moment and never came
      (six guests sent 24 just before the end, and the screen stayed on 6), because developing
      paused two seconds between pairs and the revealed screen stopped asking; it now clears a
      backlog without pausing, and the screen keeps asking for up to a minute while photos are
      short of the count from before the reveal. A grid scrolled during the wait left the moment's
      cards landing away from their tiles; it now goes back to the top. With photos already on
      screen, a failed refresh said "The photos are ready" and would load later; it now says new
      photos will show.
      2026-12-25. The API counts uploads still developing within the viewer's gallery, including
      on first opening after reveal. The browser listens for offline and online changes even
      when its network type stays the same.
- [ ] **F100.** The moment on a physical iPhone and an Android phone, opened from the reveal
      notification, which the simulators can't show: the success haptic on See every moment, the
      fan and the settle at full frame rate, and the cross-fade with Reduce Motion on.

- [ ] **F101.** Run `reveal.yaml` and a reveal with last-second photos on the iOS simulator again.
      The 2026-12-24 fixes in F99 ran in Chromium and on the Android emulator only, because that
      Mac no longer had Xcode.

## Decisions for Naib

- [ ] **D1.** Built as proposed, waiting for Naib to confirm. **The review account:** confirm a fixed review login is acceptable, and which events it shows.
- [ ] **D2.** Built as proposed (reports email support@lingercam.app since 2026-11-07, support@galleo.app before; removing a guest removes their photos), waiting for Naib to confirm. **Moderation:** where reports should reach Linger (an email to support@galleo.app is enough to
      start), and whether removing a guest also removes their photos.
- [ ] **D3.** **Plans:** Render Pro and the split services at about $97 a month, or the single-service $47
      setup to start.
      2026-11-07: with Neon, the split services on Render's Hobby workspace come to about $95 to
      $115 a month (two Standard services at $25 each, Neon at $40 to $60). Pro waits for F11.
      Waiting for Naib to confirm.
- [ ] **D4.** **The media domain and email provider,** and confirming `lingercam.app` for links and email.
- [ ] **D5.** Built as proposed 2026-12-17 (kept without the account or the event until 7 years
      after the payment, then deleted by a daily job; the privacy policy and the Delete your account
      page say so), waiting for Naib to confirm. **Purchase records:** how long to keep them after
      an account is deleted.
- [ ] **D8.** Built as proposed on 2026-12-17, waiting for Naib to confirm. **Creating an event:**
      each occasion suggests a look (Wedding Mono, Trip Natural, Birthday, Party and Just everyday
      Warm '98), kept once the host picks one by hand; a cover that fails to upload puts the tile
      back to the last cover the server confirmed, with the failure line above it; the time zone
      sheet leads with the event's and the phone's zones and searches every IANA zone. Open
      question: step 3's reveal line reads in the host's own clock (the 2026-11-04 rule) while the
      date and time pickers use the event's zone, so a host planning in another zone sees two
      clocks. Keep it, or name the zone in create? Also built: if a cover upload fails after the
      host has left the cover step, Start my film goes back to that step with the failure line
      instead of starting without the photo, and a draft restored after the app closed keeps all
      its values when the host changes the occasion.
- [ ] **D6.** Built as proposed 2026-12-17, waiting for Naib to confirm. **Android 8 (API 26) as
      the minimum,** which the camera needs (F38). It leaves out Android 7 phones.
- [ ] **D11.** Built as proposed 2026-12-19, waiting for Naib to confirm. **Android's viewfinder
      without the live film look.** Drawing each frame through Skia gave black frames and crashes
      on the emulator (F38), so Android shows the camera's own preview and the look is applied to
      the photo. iPhone keeps the live look. Revisit once it can be tried on Android phones.
- [ ] **D7.** Built as proposed 2026-12-17, waiting for Naib and the lawyer (legal question 13).
      **Answering privacy requests within 30 days,** checked by writing to the address on file.
- [ ] **D9.** Built as it is today, waiting for Naib to confirm. **Moving Ends earlier on an
      at-end event** moves the reveal earlier with it, which `lockedSettings` allows though the
      reveal can otherwise only move later once guests are shooting. Asked 2026-11-02 (`plan.md`).
- [ ] **D10.** Built as the rules allow 2026-12-21, waiting for Naib to confirm. **Renaming after
      the reveal:** the host can still change the name of a revealed event (`lockedSettings` and its
      tests allow the title), though the product notes said "editable until revealed". Past events
      lock it.

- [ ] **D13.** Built as proposed 2026-12-29, waiting for Naib to confirm. **Asking about reveals:**
      the early email question starts at three days, in every browser, on the event screen after
      joining. On Android, a card asks for "Alarms & reminders" until push exists there (F49); it
      needs `SCHEDULE_EXACT_ALARM`, which Google Play may ask about. After one refusal Android still
      allows a second ask, so the card offers Turn on again and points to Settings after that.
- [ ] **D12.** Built as proposed 2026-12-22, waiting for Naib to confirm. **LingerCam's moderation
      tools:** a suspended event disappears for its host too, not only its guests, and its reveal
      waits until it's given back; `show-photo` leaves the photo hidden for the host to decide; a
      removed guest's Android phone is known by `ANDROID_ID`, which the privacy policy and store
      labels now name.

## Order of work

1. App Store blockers: the review account, the microphone string, and the content rules.
2. Reveal correctness: the sweep, the notification queue, the limiter fix, the pg-boss listener.
3. Storage: R2 buckets, tokens and cache, CORS, upload expiry, the develop checks and retries, and
   the grid image.
4. Deploy: split services, pre-deploy migrations, the database plan, Sentry and alerts.
5. The remaining fixes above, then the device pass on a real iPhone, TestFlight, and submission.

## Submission and launch

- [ ] **S1.** Apple Developer team id in `app.config.ts` and the association files (universal
      links).
- [ ] **S2.** Render: `REVIEW_EMAIL` and `REVIEW_CODE`, then `pnpm --filter api review-seed` after the
      first deploy. EAS secrets: the RevenueCat public key, the Expo access token; Render secrets: the
      RevenueCat webhook secret, Stripe, R2, email.
      2026-12-29: upload the APNs key to EAS before setting `EXPO_ACCESS_TOKEN` on Render. Once the
      token is set, iPhones drop their own reminders and count on the push (F128).
      2026-12-20: `review-seed` had stopped working, because RVW4PP used a photo removed from
      `brand/photos`; it uses `p-couch.jpg` now, an API test seeds all three events, and the seed
      was rehearsed locally. The join site's `EXPO_PUBLIC_APP_STORE_URL` and
      `EXPO_PUBLIC_PLAY_STORE_URL` are in both blueprints; set them once the listings exist, and
      until then the store buttons on /new and /settings go to `/support/#get-the-app`.
- [ ] **S3.** App Store Connect products for every tier and Unlimited shots, as consumables.
- [x] **S4.** Privacy nutrition labels: email, name, photos, user and device ids, purchase
      history. Age rating answered for user-generated content.
      Done 2026-11-08: the answers for App Store Connect and Google Play Data safety are in
      `.docs/store/privacy-labels.md`, each type traced to the table or file it comes from, with the
      age-rating answers. Two checks remain on a device: whether library covers carry location (F6),
      and adding the diagnostics rows only with the build that sets a Sentry DSN.
- [ ] **S5.** Steps in `.docs/device-testing.md`. Device pass on a real iPhone: remote push, the film look, uploads with the phone
      locked, haptics, the front flash, the Live Activity, and Safari as a guest.
- [ ] **S6.** TestFlight build and a real event with a handful of people.
- [ ] **S7.** Store listing: screenshots, description, keywords, support and privacy URLs, and
      review notes with the review account and its event code.
      Drafted 2026-11-08: the name, subtitle, promotional text, description, keywords, URLs, category,
      review notes and a ten-screen shot list are in `.docs/store/listing.md`. The review notes name
      RVW4PP, RVW8TF and RVW2DR and point to Render for the login itself. Screenshots are still to
      capture.
- [ ] **S8.** Legal pages reviewed by a lawyer, with the postal address and governing law.
      Prepared 2026-11-08: both pages now carry the postal address and the
      Delaware entity, the named processors (Render, Neon, Resend, Sentry when on) and where data is
      processed, how covers keep their metadata, how deletion works in time, a governing-law clause
      with the choice marked, and Apple's licensed application terms. The twelve open questions are
      in `.docs/store/legal-review.md`. Stays open until a lawyer has reviewed them.
- [ ] **S9.** Submit, answer review, release.
- [ ] **S10.** Live: error rates, reveal-lag alerts and storage costs watched for the first weeks;
      problems from live users go in as new items here.

## Not verified

Nothing has run on Render or R2 yet. Unchecked: R2's CORS behaviour, whether it enforces a signed
content length, the WAF token rule on the zone's plan, what Render puts in `X-Forwarded-For`,
develop time and memory on a Render CPU, and Expo's push rate limit. Not checked on a phone: Safari
sharing and storage clearing, the camera in in-app browsers (F64), and whether the photo picker returns
HEIC. No App Store Connect upload has run, so the binary checks and the privacy report are
unconfirmed. The Android camera has only run on the emulator, and no Android phone has had the quiet
push that drops a deleted event's reminder. The keyboard on the create screens and sheets has only
been checked on Android 16, where every window draws edge to edge; Android 14 and earlier are
unchecked.

## Change log

- 2026-12-25: the reveal moment merged with main. Its items, first written as F81 to F83, are now
  F99 to F101, as main had used those ids and LCM-17 has F96 to F98. The wait for photos still
  developing at the reveal now asks only while the event screen is in focus, like its other polls.
- 2026-12-24: second code review of the reveal moment. Last-second photos now join the moment, the
  cards land on their tiles after a scroll, and a failed refresh no longer says photos on screen
  are still to load (F99). F101 added for iOS.
- 2026-12-23: the reveal moment and right-away events taken through QA on the iOS simulator and
  the Android emulator, three runs, fixed and reviewed. F99 done, F100 added; B11, F29 and F35
  moved on. New `reveal.yaml` and a development-only `POST /v1/dev/shots`.
- 2026-12-25: moderation merged with main. Its items, first written as F81 to F91, are now F102
  to F112, as main had used those ids, LCM-17 has F96 to F98 and LCM-16 has F99 to F101.
  `guest.yaml` now expects its removed guest to be told so instead of invited (F104).
- 2026-12-22: moderation's second code review. F112: hashed rate limit keys and the privacy note,
  held reveal emails sent on `unsuspend`, the host's Show guarded in the update, and a second
  cleanup for a photo removed while uploading. F11 updated.
- 2026-12-22: moderation (report, hide, remove a guest and code guessing) taken through QA on the
  iOS simulator and the Android emulator against the local stack, fixed and run again until
  clean. F11 done (limits in Postgres); F102 to F109 found and done; F110 added for an iPhone check;
  F42 and F74 updated; D12 added. New Maestro flow `moderation.yaml`; `gallery.yaml` runs on Android.
- 2026-12-22: moderation's code review. F111: suspended events no longer count as code guesses,
  freeze their reveal and refuse uploads; `show-photo` no longer makes a host-hidden photo
  public; the report email's commands show a preview first; the removed-guest screen no longer
  offers to recover photos that are gone.
- 2026-12-24: F90 and F91 cover demo guest ownership and camera access during joining.

- 2026-12-20: uploads QA on both simulators against the local stack, four runs. F10 done; F35 and
  F38 tracked by LCM-9; F55 to F58 added, F56 done. The event screen shows the waiting count while
  offline, the "all in" line for 3 seconds, and the saved-to-Photos line on the invite of a
  removed guest; the review seed's missing photo fixed.
- 2026-12-20: uploads code review. The invite and gone screens now also say when a waiting photo
  couldn't be read; the reconnect's fresh backoff is saved; F10's one-minute edge has a test; F55
  now says to try Android's default frame format on a phone before keeping `yuv`.
- 2026-12-21. LCM-10 checks recovery after an interrupted upload.
- 2026-12-16: events list QA on both simulators. F34 done; F33 and F35 added. A development-only
  outage route (`POST /v1/dev/outage`) isolates network failures to one Maestro run.
- 2026-12-19: the camera taken through QA on the iOS simulator and the Android emulator, fixed and
  reviewed. F38 and F76 done; F35 moved on; F77, F78 and D11 added.
- 2026-12-21: code review of the camera. The doubled shutter sound before iOS 18 and on Android,
  the camera left on behind the couldn't-load cover, `guest.yaml`'s name step and Flip after a
  failed start fixed; F78 widened; F79 and F80 added.
- 2026-12-21. LCM-9 handles runtime camera failures and tests recovery on the camera screen.
- 2026-12-17: code review of the events list. F36 added: the discard jump and the coverless card's
  icon fixed, the Android flow run still to do.
- 2026-12-19: joining QA on both simulators and the browser, then its code review. F81 and F82
  done; F83 to F86 added; F35 and F38 updated. New flow `join-edges.yaml`.
- 2026-12-22: joining QA again on both simulators and the browser, then its code review. F88
  and F89 found and fixed, F87 added, F35 updated. `guest.yaml` checks a removed guest and joining
  after an event's link; `join-edges.yaml` waits on the sign-out it depends on.
- 2026-12-22: joining merged with main. Its items, first written as F47 to F55, are now F81 to
  F89, as main had used those ids. Main's camera rework (D11) replaces the YUV fallback in F82;
  the screens' focused-only redirect landed in main too and is kept once. `guest.yaml` now looks
  for main's "Most recent photo" button. Both joining flows pass twice from a fresh seed on both
  simulators after the merge.

- 2026-12-20: the guest web camera taken through QA in simulator Safari, WebKit and Chromium (the
  Android emulator wouldn't boot, F65). F17 done; F59 to F68 added, F59 to F62 and F67 done; S2
  notes the review seed fix and the store link settings. Code review fixes: Home Screen sites,
  members in an app's browser, refused copies and the camera's count. A second review fixed a
  count read before a reservation arriving after it (F61), a busy camera reported as missing
  (F60) and the flash state that browsers drop from a button (F62).
- 2026-12-21. LCM-11 checks capture persistence and thumbnail accessibility.
- 2026-12-17. Both local native builds, seven iOS flows, the two-browser QR test and the hosted Android build passed. Two hosted iOS jobs expired in the queue. The manual workflow now offers both Mac runner pools for the same arm64 simulator target.

- 2026-12-17. Main requires the CI check on a current pull request. The hook and CI check strict project coverage, generated routes, lint directives and focused tests. The join deployment validates signed associations. Account deletion now returns owned codes on request. Gallery renewal uses server time and locally hidden photographers no longer conceal later pages. Signed devices, live push and purchases still need release verification.

- 2026-12-21: Manage (edit, end early and delete) taken through QA on the iOS simulator and the
  Android emulator against the local stack and reviewed. F69 and F70 found and done, F71 added for
  the phone, D9 and D10 added, F35 moved on: `manage.yaml` runs on Android.
- 2026-12-21: Manage's code review: Android's silent move of an early end pick and iOS's stale
  earliest end fixed (F69), an ended event's end locked before its reveal job runs (F70), F72 added
  for the Android re-check.
- 2026-12-21. LCM-12 checks edits across clock changes.
- 2026-12-17: LCM-3 adds guest recovery, separate host confirmation for guest data and
  retryable per-product refunds. F21 purchase handling is implemented pending D5.
  API tests cover F37, F43 and F44. D5 to D7 still need confirmation.

- 2026-12-17. F7 implemented. Added Vancouver clock regression cases for both historical DST and the permanent offset. Store, device and signing checks still require release evidence.

- 2026-12-18: creating an event taken through QA on the iOS simulator and the Android emulator
  against the local stack, fixed and reviewed; the last full run passed on both. F73, F74 and D8
  added; F40 done. New Maestro flows `create-cover.yaml` and `create-past-end.yaml` check a refused
  cover upload and a draft whose end has passed. Step 11 (an iPhone HEIC cover) is still to do on a
  real phone.
- 2026-12-18: code review of creating an event. Fixed: a new cover was served before
  `/cover/done` confirmed it (F6 updated); a cover picked just before Continue uploaded twice,
  and a failed first copy could leave the tile empty while the server kept the photo; iOS cover
  uploads waited for a connection instead of failing; Discard while the draft was still being
  created left it behind. F65 and F66 renumbered F73 and F74, since the guest-limits branch uses
  F65 to F72. F75 found and done.
- 2026-12-21. LCM-4 checks cover confirmation and draft recovery.
- 2026-11-04: written from the three code reviews in `.docs/review/`; blockers re-checked against
  the code.
- 2026-11-04: B1 to B3 done (review login and seed, microphone string, guest removal, hiding a
  person, terms on the join sheet, reports emailed to Linger). D1 and D2 built as proposed, waiting
  for confirmation. Stage 2 is next.
- 2026-11-04: B7 done after it crashed the local API during the Maestro run.
- 2026-11-04: F22 done and F23 added, both found while rerunning the Maestro suite. All six flows
  pass on the build with B1 to B3 and B7.
- 2026-11-05: S5 planned step by step in `.docs/device-testing.md`.
- 2026-11-06: device testing step 2 done (`pnpm device:on`). F24 added; F23 happened again.
- 2026-11-07: `device-testing.md` rewritten as a walkthrough for the QA run against the local backend
  and a staging backend (`render.staging.yaml`, `pnpm device:staging`, the `staging` EAS profile).
- 2026-11-07: deploy setup for R2, Render and Neon in `.docs/deployment.md`. The API and the worker
  are split by `ROLE`, migrations run in Render's pre-deploy step, both blueprints use Neon. F18
  and F19 done; B10 decided; Neon Auth ruled out.
- 2026-11-07: renamed to LingerCam everywhere people see the name. Neon project `lingercam` set up
  in AWS us-east-2 (0.5 to 2 CU, always on, 7-day restore), so Render moves to Ohio beside it.
  Render project `lingercam` exists with no services yet; the Blueprint needs the repository on
  GitHub first, and the first migration against Neon waits for Naib's go-ahead.
- 2026-11-07: production created from the CLI: R2 bucket `lingercam` with CORS (B9), the Render env
  group and the four `lingercam-*` services in Ohio, with domains added. Builds use
  `pnpm install --frozen-lockfile --prod=false`, because `corepack enable` fails on Render's
  read-only `/usr/bin`. Waiting on the R2 keys, Resend and the Expo token, and DNS at Squarespace.
- 2026-11-07: production is live: api, worker, lingercam.app and join.lingercam.app on Render, Neon,
  R2 and Resend (lingercam.app verified, a sending key limited to it). Review events seeded with a
  Render job and checked end to end. B10 done. Still to set: `EXPO_ACCESS_TOKEN`, and Render's
  GitHub app access for deploys on push.
- 2026-11-07: support and report emails moved from support@galleo.app to support@lingercam.app, on
  the site, in the API's default and in Render's `MODERATION_EMAIL`.
\n
- 2026-11-07: F25 added and mostly done (thumbhash placeholders, hour-stable photo URLs, immutable
  caching, bigger gallery pages). Local demo data can live on R2 (`pnpm storage:r2`, bucket
  `lingercam-dev`). The Welcome screen's demo button is gone: demo hosts sign in through email
  with the code 000000 in development.
- 2026-11-07: site pages for How it works, Guests, The reveal and Questions, linked from the nav and
  from each home section. Facts read from core where they can be; nothing planned is described.
- 2026-11-08: B4 done: a reveal sweep every minute and an index on events.state.
- 2026-11-08: B5 done: reveal emails go through a queue, one job per email, marked after sending,
  over pooled SMTP.
- 2026-11-08: B6 done: code misses are counted per device and address, and guests already in an
  event are never checked.
- 2026-11-08: B8 and F1 to F5 done: deletes move files to a retried job with a second pass after
  upload URLs expire, develops retry for hours and a sweep catches stuck uploads, and account
  deletion tears down each event.
- 2026-11-08: B11 done: Sentry in the API, the app and the web build, off until a DSN is set, with
  an error for any event that misses its reveal.
- 2026-11-08: S4 done: privacy labels, Data safety answers and the age-rating answers in
  .docs/store/privacy-labels.md.
- 2026-11-08: S7 drafted: the listing and review notes in .docs/store/listing.md; screenshots still
  to capture.
- 2026-11-08: S8 prepared: legal pages filled in where the facts are known, open questions in
  .docs/store/legal-review.md.
- 2026-11-08: the bundle id and Android package are now `app.lingercam`. Until GalleoApp, Inc.'s
  Apple team exists, phone builds use the free Personal Team as `app.lingercam.dev`, without push
  or join links (`.docs/device-testing.md`). The first Release build against production is on
  Naib's iPhone Air. F26 found and fixed there. D-U-N-S requested for GalleoApp, Inc. (S1 waits on
  it).
- 2026-11-09: production deployed at 75a0328 (migration 0006 and the new jobs). F6, F8, F9, F13
  and F14 done. D&B acknowledged the D-U-N-S request (case 11256007); the number is still to come.
- 2026-12-15: sign-in by email code and the review login taken through QA on the iOS simulator and
  the Android emulator against the local stack. F21's codes half done; F27 to F30 added, F28 done,
  F27's tests fixed.
- 2026-12-16: the sign-in ticket reviewed. F27 done (CI and Render already on Node 26); F31 found
  and fixed: the review login allows 20 wrong codes a day. F32 found: no keyboard on the
  first-sign-in name sheet on Android.
- 2026-12-17: LCM-1 now tests concurrent verification, session expiry during refresh and sheet dismissal. F32 waits for the emulator check after changing focus to follow the native modal opening.
- 2026-12-18: guest limits, full events and Make room checked on iOS and Android. F47, F48 and
  F52 found and fixed, F49 to F51 added, and F38's YUV trial still showed black on the
  emulator. The seed's Karaoke night and Jun's housewarming now have 8 of 10 guests, so Make room
  shows at one and is hidden for being closed at the other. Review found F53 (fixed) and F54; the
  browser test for late joins makes its own event, so it no longer uses up Karaoke night's two
  free places.
- 2026-12-21. LCM-5 queues full notices for retry and handles full events before their start.
- 2026-12-23: the event screen before the reveal, its countdown and the Live Activity taken
  through QA on the iOS simulator and the Android emulator against the local stack, four runs and
  a code review. F92 done; F93 and F94 added. `developing.yaml` joins the Maestro suite. A second
  review fixed the closed card's day, the Live Activity after an early end and the right-away empty
  state.
- 2026-12-24. LCM-14 now uses F92 to F95 to keep the joining records distinct. Added
  automated lifecycle and developing grid checks. The time tests end events through the host API.

- 2026-12-25. F99 covers opening after reveal during development and live browser connectivity.
- 2026-12-25. F104 and F112 cover recovery of queued photos, removal during a restore,
  suspension checks and concurrent reveal email retries. The browser download test checks
  the full sentence from F109.
- 2026-12-25: the gallery, viewer, likes and people taken through QA on the Android emulator and the
  web against the local stack, with a code review. F24 and F96 done; F97 and F98 added; F35 moved
  on. `gallery-error.yaml` and `like-offline.yaml` join the Maestro suite.
- 2026-12-25: the same QA on the iOS simulator, then again on Android and the web, with a second code
  review. F98 now covers only a real phone and production; F35 moved on. `people.yaml` joins the
  Maestro suite.

- 2026-12-25. F96 and F97 cover access changes, direct photo retry, large events in CI and
  Only me notification counts. F98 still needs physical devices and production.
- 2026-12-28: coming back later (joined events, the email link and the archive) taken through QA on
  the iOS simulator, the Android emulator and the web against the local stack, fixed and reviewed.
  F113 done, F114 added, F35 moved on. `joined.yaml` joins the Maestro suite.
- 2026-12-28: F113 now covers damaged storage and revoked membership during a list outage.
- 2026-12-25: the recap taken through QA on the iOS simulator and the Android emulator against the
  local stack, four runs and a code review. F115 done, F116 and F117 added, and F7 checked with links that live two
  minutes. `gallery.yaml` runs on Android again and `recap.yaml` is new.
- 2026-12-25: a review of the recap work closed F116 and added and fixed F118.
  `gallery.yaml` no longer mistakes Home for the event, which made it fail at random on Android.
- 2026-12-28: a second review of the recap found and fixed F119, and added F120 for the same two
  faults in the camera and the photo viewer.
- 2026-12-28: the recap merged with main. Its items, first written as F113 to F116, are now F115 to
  F118, as LCM-20 has F113 and F114.
- 2026-12-28: F117 and F120 revisited across the viewer, camera and recap.
- 2026-12-26: saving and sharing photos taken through QA on the iOS simulator, the Android emulator
  and in browsers against the local stack, with a code review. F16 done, F7 confirmed with 6,100
  photos, F121 done, F122 and F123 added, F35 and F87 updated. `photo-access.yaml` joins the Maestro
  suite. The new items start at F121 because F113 to F120 are taken on the recap and coming-back
  branches.
- 2026-12-28: saving and sharing reviewed again. Two faults with "Save or share" on slow connections
  in iPhone browsers and one in the Maestro flows fixed (F16, F121).
- 2026-12-28: F121 and F123 updated for overlapping shares and large text in the event header.
- 2026-12-28: the invite, table cards and link previews taken through QA on the iOS simulator and
  the Android emulator, with a code review. F124 fixed and checked on both; F125 added for phones
  and production. `invite.yaml` joins the Maestro suite. A second code review found and fixed F126
  and added F127.
- 2026-12-28: F121 now holds the selected recap photo until saving or sharing finishes.
- 2026-12-28: F127 aligned the preview, event, camera, home and Manage with the join cutoff.
- 2026-12-29: reveal notifications taken through QA on the iOS simulator, the Android emulator and the
  web against the local stack, three runs and a code review. F15, F128 to F130 and F133 done; F131,
  F132 and D13 added; F49 and S2 updated. `notify-reveal.yaml` joins the Maestro suite, and `notify.yaml` runs on
  Android. Remote and silent pushes on a real iPhone wait for S1 and S2.

- 2026-12-31. LCM-15 was rebased after the invite changes. Its findings now use F128 through F133.
  Reveal retries recheck recipients and visibility. Partial Expo failures retry only the missing
  phones. Receipt jobs expire one hour after completion. Sign-out also covers late responses.

# Required journeys

Each row names one Playwright scenario, its primary Linear owner, and the required CI runs. A dash marks general site coverage. See [launch QA](qa.md) for cross-ticket coverage and checks that still need a person.

CI reads this table in `scripts/results.ts`. Keep it in sync when adding or renaming a test. A device row runs on both Android and iOS. Split uses separate API and worker processes. Export uses the production web bundle on local services.

| Owner | Spec | Targets | Runs | Scenario |
| --- | --- | --- | --- | --- |
| LCM-1 | native | device | full | native account |
| LCM-1 | native | device | full | native signin-limits |
| LCM-2 | native | device | full | native host |
| LCM-2 | native | device | full | native events-offline |
| LCM-2 | native | device | full | native events-large |
| LCM-3 | uploads | chromium, webkit | split | a queued host capture waits for the original account after switching sessions |
| LCM-3 | uploads | chromium, webkit | split | deleting a host revokes two guest sessions, purges the object and preserves an unsent original |
| LCM-3 | site | chromium, webkit | export, split | legal pages and account deletion are reachable from the footer |
| LCM-3 | native | device | full, smoke | native delete-account |
| LCM-3 | native | device | full | native signout-uploads |
| LCM-3 | native | device | full | native notify |
| LCM-3 | native | device | full, smoke | two browser guests join a native invite and lose access after account deletion |
| LCM-4 | native | device | full | native create-included |
| LCM-4 | native | device | full | native create-cover |
| LCM-4 | native | device | full | native create-past-end |
| LCM-5 | guest | chromium, webkit | split | two guests race for the last place and the waiting guest joins after an upgrade |
| LCM-5 | guest | chromium, webkit | split | full: the title says so, and the sheet opens up when the host makes room |
| LCM-5 | guest | chromium, webkit | split | ended and full: the sheet says so, and opens up when the host makes room |
| LCM-5 | site | chromium, webkit | export, split | all guest limits and prices match checkout |
| LCM-5 | native | device | full | native pricing |
| LCM-7 | gallery | chromium | split | sharing an event's link without a share sheet says it was copied |
| LCM-7 | guest | chromium, webkit | split | a right-away event can still invite from the camera and the event |
| LCM-7 | guest | chromium, webkit | split | a member can share a return link once late joins close |
| LCM-7 | native | device | full | native invite |
| LCM-8 | guest | chromium, webkit | split | live and open: the host's name, the rules and one camera button |
| LCM-8 | guest | chromium, webkit | split | the Terms and the Privacy Policy open the site's pages |
| LCM-8 | guest | chromium, webkit | split | keyboard join keeps focus in order at a narrow width |
| LCM-8 | guest | chromium, webkit | split | loading shows the sheet's shape, not a spinner |
| LCM-8 | guest | chromium, webkit | split | before the start: when the camera opens, and Join now |
| LCM-8 | guest | chromium, webkit | split | a draft says so, retries, and moves on by itself once it goes live |
| LCM-8 | guest | chromium, webkit | split | closed event link: someone new can join for an hour after the camera closes |
| LCM-8 | guest | chromium, webkit | split | ended over an hour ago: someone new is treated as after the reveal |
| LCM-8 | guest | chromium, webkit | split | revealed, not a member: no name step, and a way back by email |
| LCM-8 | guest | chromium, webkit | split | an unknown code offers the code entry, prefilled |
| LCM-8 | guest | chromium, webkit | split | pasting a whole link into the code entry joins that event |
| LCM-8 | guest | chromium, webkit | split | offline with nothing cached: a line and Try again |
| LCM-8 | guest | chromium, webkit | split | a returning guest joins under their name, and can change it |
| LCM-8 | guest | chromium, webkit | split | a sheet left open moves from live to ended to revealed as the clock passes |
| LCM-8 | guest | chromium | split | the camera reuses what the join sheet loaded |
| LCM-8 | guest | chromium, webkit | split | an email link moves a guest to this browser |
| LCM-8 | guest | chromium, webkit | split | Have a code? takes a typed code to its join sheet |
| LCM-8 | home | chromium, webkit | export, split | the web root is the guest home |
| LCM-8 | home | chromium, webkit | export, split | host routes send each store button to its own place |
| LCM-8 | home | chromium, webkit | export, split | serves the universal link and app link files as JSON |
| LCM-8 | home | chromium, webkit | export, split | the page shell fits the screen and names the app |
| LCM-8 | home | chromium, webkit | export, split | a shared code link carries the event's preview tags |
| LCM-8 | home | chromium, webkit | export, split | an unknown path says the page doesn't exist |
| LCM-8 | home | chromium, webkit | export, split | a code in the path still goes to the join route |
| LCM-8 | uploads | chromium | split | camera access can recover after the browser denies it |
| LCM-8 | site | chromium, webkit | export, split | Try LingerCam opens the guest home on the join domain |
| LCM-8 | native | device | full | native guest |
| LCM-8 | native | device | full, smoke | native join-edges |
| LCM-9 | native | device | full, smoke | native camera |
| LCM-9 | gallery | chromium | split | a direct camera link returns to the event and releases a delayed wake lock |
| LCM-10 | guest | chromium | split | a device clock that is an hour fast still shoots on the server's time |
| LCM-10 | guest | chromium | split | offline: the camera keeps working and says photos will send later |
| LCM-10 | guest | chromium | split | a photo still waiting when the event is deleted is kept for the guest |
| LCM-10 | uploads | chromium | split | thirty photos taken without signal survive a reload and all upload |
| LCM-10 | uploads | chromium, webkit | split | photos waiting to send survive a reload where IndexedDB refuses Blobs |
| LCM-10 | uploads | chromium | split | a storage outage during PUT keeps the original and the same reservation across relaunch |
| LCM-10 | uploads | chromium | split | after PUT a reopened tab confirms exactly one shot |
| LCM-10 | uploads | chromium, webkit | split | a reload shows the shots left this device counted, not the copy from its first visit |
| LCM-10 | uploads | chromium, webkit | split | a new visit sends a waiting photo at once, whatever its last retry said |
| LCM-10 | uploads | chromium, webkit | split | a count the server read before a reservation doesn't undo it |
| LCM-10 | uploads | chromium, webkit | split | the camera takes a newer count that the event screen fetched |
| LCM-10 | uploads | chromium, webkit | split | a photo whose reservation reply was lost doesn't count twice after a reload |
| LCM-10 | uploads | chromium | split | reconnecting sends a waiting photo at once instead of at the next retry |
| LCM-10 | uploads | chromium, webkit | split | server time rescues a skewed clock but a queued pre-join photo is recoverable after closing |
| LCM-10 | uploads | chromium | split | a photo the event refuses for good is kept until the guest downloads it |
| LCM-10 | uploads | chromium | split | a photo refused as too large is made smaller and sent once more |
| LCM-10 | uploads | chromium | split | a queued photo whose file is gone is dropped and reported |
| LCM-10 | uploads | chromium | split | photos waiting without signal are counted, then all in for 3 seconds |
| LCM-10 | uploads | chromium | split | a reconnect whose first try fails still sends within seconds |
| LCM-10 | native | device | full | native uploads |
| LCM-10 | native | device | full | native uploads-restart |
| LCM-10 | uploads | chromium, webkit | export | offline camera reload preserves five shots and uploads them once on reconnect |
| LCM-11 | guest | chromium | split | offline with nothing cached: Try again loads the camera |
| LCM-11 | guest | chromium | split | a camera the browser can't start says so and opens on Try again |
| LCM-11 | guest | chromium | split | tools: flash cycles and is remembered, a single lens has no zoom pill |
| LCM-11 | guest | chromium | split | the last shot survives leaving and reopening the camera |
| LCM-11 | guest | chromium | split | the screen stays awake, and the camera stops on a hidden tab |
| LCM-11 | guest | chromium, webkit | split | Instagram's browser tells the guest to open the link in Safari or Chrome |
| LCM-11 | guest | chromium, webkit | split | a guest whose app browser does open the camera keeps shooting |
| LCM-11 | guest | chromium, webkit | split | a site added to the iPhone Home Screen isn't taken for an app's browser |
| LCM-11 | guest | chromium, webkit | split | a copy the app's browser refuses says so and leaves the link to copy |
| LCM-11 | guest | chromium, webkit | split | events this browser joined are listed, and a deleted one drops out |
| LCM-11 | site | chromium, webkit | export, split | privacy covers the guest's optional email |
| LCM-11 | uploads | chromium, webkit | export | offline camera reload survives a waiting service worker upgrade with unsent originals |
| LCM-12 | guest | chromium, webkit | split | closed event link: the host ends the event during name entry |
| LCM-12 | guest | chromium | split | the camera stops once it has closed |
| LCM-12 | guest | chromium | split | the end passing with the camera open closes it on time |
| LCM-12 | guest | chromium, webkit | split | a deleted event says so in the camera and on the join sheet |
| LCM-12 | guest | chromium | split | a deleted event takes its last shot and counts off this browser |
| LCM-12 | native | device | full | native manage |
| LCM-13 | gallery | chromium, webkit | split | reports hide a photo across devices and a host can review it |
| LCM-13 | uploads | chromium, webkit | split | a guest removed while a photo waits is told it wasn't added |
| LCM-13 | uploads | chromium | split | a removed guest whose waiting photo can't be read is told on the invite |
| LCM-13 | native | device | full | native moderation |
| LCM-14 | guest | chromium | split | before the start: when it opens, a countdown, and no shutter |
| LCM-14 | guest | chromium, webkit | split | closing soon, then closed while open, with when the photos appear |
| LCM-14 | guest | chromium, webkit | split | the event screen counts the last minute down in seconds |
| LCM-14 | guest | chromium, webkit | split | the line in place of the camera counts the reveal's last minute in seconds |
| LCM-14 | guest | chromium, webkit | split | the developing grid renders forty tiles and counts the remaining photos |
| LCM-14 | guest | chromium, webkit | split | reveal times keep the hour's leading zero |
| LCM-14 | guest | chromium | split | the event under the camera reads focus only after it renders |
| LCM-14 | native | device | full | native developing |
| LCM-16 | gallery | chromium, webkit | split | offline before the reveal, the photos aren't called ready while it tries again |
| LCM-16 | guest | chromium | split | the worker catches up a missed reveal and the email transfers access once |
| LCM-16 | guest | chromium | split | after the reveal the closed camera says the photos are ready |
| LCM-16 | guest | chromium, webkit | split | a right-away event with no photos yet asks for the first one |
| LCM-16 | reveal | chromium | split | the reveal lands on the moment within seconds, with the server's three cards |
| LCM-16 | reveal | chromium, webkit | split | photos still developing at the reveal join the moment, over a grid back at the top |
| LCM-16 | reveal | chromium, webkit | split | photos already on screen are never described as still to load |
| LCM-16 | reveal | chromium, webkit | split | a right-away event reads Live while shooting and closes with the night's line |
| LCM-16 | web | chromium | split | guests join, shoot, and see each other's photos only after the reveal |
| LCM-16 | native | device | full | native reveal |
| LCM-17 | gallery | chromium | split | a roll pages from the server and the viewer pages within it |
| LCM-17 | gallery | chromium, webkit | split | the viewer moves with the arrow keys and closes with Escape |
| LCM-17 | gallery | chromium | split | signed URLs are renewed before they lapse |
| LCM-17 | gallery | chromium | split | a failed renewal retries without moving the viewer |
| LCM-17 | gallery | chromium, webkit | split | likes roll back offline, persist online and local hiding survives reopening |
| LCM-17 | gallery | chromium, webkit | split | a roll that fails to load says so, and Try again loads it |
| LCM-17 | gallery | chromium, webkit | split | broken photos recover after storage returns (manual) |
| LCM-17 | gallery | chromium, webkit | split | broken photos recover after storage returns (automatic) |
| LCM-17 | gallery | chromium, webkit | split | a failed load or refresh offers a retry that works |
| LCM-17 | gallery | chromium, webkit | split | a direct photo link stops at a failed page and retries on request |
| LCM-17 | gallery | chromium, webkit | split | a next page that fails can be loaded from the end of the grid |
| LCM-17 | gallery | chromium | split | closing a photo far down the grid leaves the grid where it was |
| LCM-17 | gallery | chromium, webkit | split | a photo stays on screen when an earlier one arrives late |
| LCM-17 | gallery | chromium | split | a photo that fails far down the grid says so at the top, not above the grid |
| LCM-17 | gallery | chromium, webkit | split | a people list that fails isn't an empty one |
| LCM-17 | gallery | chromium, webkit | split | in an Only me event a guest is told whose photos they can see |
| LCM-17 | gallery | chromium, webkit | split | an open viewer drops restricted photos and revoked guests lose their own roll |
| LCM-17 | gallery | chromium, webkit | split | the people list draws only what is on screen |
| LCM-17 | native | device | full | native gallery |
| LCM-17 | native | device | full, smoke | native gallery-error |
| LCM-17 | native | device | full | native like-offline |
| LCM-17 | native | device | full | native people |
| LCM-17 | gallery | chromium, webkit | split | a direct photo link returns to the event with reduced motion |
| LCM-18 | gallery | chromium | split | recap renews the same slides after likes change |
| LCM-18 | gallery | chromium | split | the recap plays a fixed set, ends on a card and shares the photo |
| LCM-18 | gallery | chromium | split | a recap paused past its links' expiry still loads the slides it hadn't |
| LCM-18 | gallery | chromium | split | a landscape slide pans across the frame without uncovering it |
| LCM-18 | gallery | chromium | split | going back in the recap draws each photo once |
| LCM-18 | gallery | chromium | split | slides hidden while the recap is open give way to the next one |
| LCM-18 | gallery | chromium | split | a slide waits for its photo without showing the one before it |
| LCM-18 | gallery | chromium, webkit | split | leaving the recap opens the event, from there or from its own link |
| LCM-18 | gallery | chromium | split | a recap photo that failed is tried again each time its slide comes up |
| LCM-18 | gallery | chromium | split | Watch again waits for a photo that failed the first time |
| LCM-18 | gallery | chromium | split | the recap's title doesn't come back when another slide is hidden |
| LCM-18 | gallery | chromium | split | the recap's title stays up for three seconds with Reduce Motion on |
| LCM-18 | gallery | chromium | split | a wake lock granted after the recap was paused and closed is let go |
| LCM-18 | gallery | chromium | split | the recap moves once Reduce Motion is turned off while it's open |
| LCM-18 | gallery | chromium | split | the screen stays awake only while the recap plays |
| LCM-18 | native | device | full | native recap |
| LCM-19 | gallery | chromium | split | stopping Save all finishes the current file and a fresh run can complete |
| LCM-19 | gallery | chromium | split | Download all carries on past a failure and says how many were saved |
| LCM-19 | gallery | chromium | split | phone browsers are told to save from the viewer |
| LCM-19 | gallery | chromium | split | split archives preserve each original JPEG exactly once |
| LCM-19 | gallery | chromium | split | Save all uses server time with a -6 hour device offset |
| LCM-19 | gallery | chromium | split | Save all uses server time with a 6 hour device offset |
| LCM-19 | gallery | chromium, webkit | split | a toast leaves the photographer's name in the viewer clear |
| LCM-19 | gallery | chromium, webkit | split | on an iPhone, sharing is how a photo is saved and starts with the tap |
| LCM-19 | gallery | chromium, webkit | split | in the recap on an iPhone, sharing waits for the photo |
| LCM-19 | gallery | chromium | split | on an iPhone, photos swiped past stop downloading |
| LCM-19 | gallery | chromium | split | on an iPhone, coming back to a photo waits for it again before sharing |
| LCM-19 | gallery | chromium | split | on an iPhone, the recap stays on a slow photo until it can be shared |
| LCM-19 | gallery | chromium | split | a photo that couldn't be shared says so, and the next tap shares it |
| LCM-19 | gallery | chromium, webkit | split | an iPhone without a working share API can still download the photo |
| LCM-19 | gallery | chromium | split | a browser says a photo was downloaded, and Save all still says its size once |
| LCM-19 | gallery | chromium | split | Save all follows the gallery past 6,000 photos |
| LCM-19 | gallery | chromium | split | the recap waits on the selected photo while the share sheet is open |
| LCM-19 | native | device | full | native photo-access |
| LCM-20 | guest | chromium, webkit | split | an event joined right after the list loaded is on it, under its state |
| LCM-20 | guest | chromium, webkit | split | with no connection the events joined stay listed after a reload |
| LCM-20 | guest | chromium, webkit | split | an event this browser has no place in any more leaves the list |
| LCM-20 | guest | chromium, webkit | split | a list that couldn't load comes back with the connection |
| LCM-20 | native | device | full | native joined |
| — | site | chromium, webkit | export, split | the hero and the acts describe what ships |
| — | site | chromium, webkit | export, split | each nav tab has its own page, and the home sections link to them |
| — | site | chromium, webkit | export, split | support describes the hosting tools the app has |

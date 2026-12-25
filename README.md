# LingerCam

LingerCam is a shared camera for events. A host creates an event, guests join by scanning a QR code
and each takes a set number of photos. Nothing is visible until the reveal, when everyone receives
every photo from the event at once, each signed by the guest who took it.

The repo holds the API (`apps/api`), one Expo app for iOS, Android and the guest web app
(`apps/app`), the marketing site (`apps/site`) and the rules they share (`packages/core`). How it
fits together is in [`.docs/architecture.md`](.docs/architecture.md), and the build plan with its
contracts is in [`.docs/plan.md`](.docs/plan.md).

## Running it locally

You need Node 26 (`.nvmrc`, which the pre-commit hook switches to through nvm), pnpm 10 and Docker.
The iOS app also needs Xcode and an iOS simulator, and the native flows need
[Maestro](https://maestro.mobile.dev).

```sh
pnpm install
cp .env.example .env          # every value works with docker compose as it is
docker compose up -d          # Postgres, S3 storage (RustFS) and Mailpit
pnpm --filter api db:migrate  # the API also migrates on boot
pnpm --filter api seed        # demo hosts and events, including the large galleries
```

Then start what you need, each in its own terminal:

```sh
pnpm --filter api dev         # API on 8171, with the demo sign-in and dev purchases
pnpm --filter site dev        # marketing site on 8170
pnpm --filter app web         # guest web app on 8173
pnpm --filter app start       # Metro on 8173 for the iOS dev build (instead of web)
```

The web app and Metro share port 8173, so run one or the other. Metro serves the web build too:
press `w` in its terminal.

To build and install the iOS dev client on the simulator (only needed after native changes):

```sh
cd apps/app
npx expo run:ios --device <simulator udid> --port 8173
```

Once it's installed, `pnpm --filter app start` and opening LingerCam on the simulator is enough.

### Checks

```sh
pnpm static                   # policy probes, Expo routes, formatting, lint and strict types
pnpm check                    # static checks plus core and API tests
pnpm --filter api test        # API integration tests on linger_test and the linger-test bucket
pnpm --filter api db:migrate
pnpm --filter api seed:local
pnpm exec playwright install chromium webkit
pnpm --filter app export:web && pnpm test:export  # production join build and rewrites
E2E_SPLIT=1 pnpm test:e2e     # browser checks with a separate API and worker
pnpm --filter app flows       # Maestro on the iOS simulator; needs the API, Metro and the dev build
```

The pre-commit hook rejects partial staging and runs `pnpm check`. Run `pnpm install` to install the hook. Main requires an up-to-date pull request and a successful `check` job. Keep all source files in a checked project. Inline lint configuration, TypeScript suppression directives and focused or skipped tests fail the checks.

Use the Docker services and the local `.env` from `.env.example`. Stop existing app, site and API processes for the split run so the suite owns the worker lifecycle. Browser specs use Mailpit sign-in and clean up their temporary hosts. Maestro uses the seeded demo account and disposable events.

For a release, run the Native builds workflow for the iOS simulator and Android debug builds. It targets an arm64 simulator on either Mac runner. If the default Intel pool is full, choose `macos-26` when starting the workflow. With exclusive use of a booted test simulator, the dev client installed, and the local services seeded, run `E2E_IOS_DEVICE=<simulator-udid> pnpm test:ios` on macOS. This serializes the Maestro suite and the connected QR test, including picker cancellation across backgrounding. It resets the test app and changes its permissions. Keep physical device, push, signed link and store checks on the release checklist.

To check the iOS invitation in two real browser sessions, run the API and Metro with the local defaults, install the iOS dev client on a test simulator and run `E2E_IOS_DEVICE=<simulator-udid> pnpm test:e2e --project=chromium -g "iOS invite"` on macOS. This runs the account flow, decodes its QR with Core Image, checks the guest count on the host screen and verifies the link stops working after account deletion. Run it separately from other Maestro flows.

Render checks the exported association files before publishing the join site. Set `APPLE_TEAM_ID` and `ANDROID_SHA256_FINGERPRINTS` (comma-separated, colon-delimited SHA-256 certificate hashes) in the build environment. Run `pnpm --filter app export:web` and then `pnpm --filter app check:links`. The release check rejects placeholder or missing identifiers in the exported files. Test links on signed devices before publishing.

### Demo data and QA

The seed creates the demo host Alex Morgan (`demo@lingercam.app`). In the app, tap "Continue as
demo host" on the welcome screen. That button and the development purchase claim only exist when
the API runs with `DEV_ROUTES=1`, which `pnpm --filter api dev` and `.env` both set.

See [Demo accounts](.docs/demo-accounts.md) for the event codes, personas and relative times.
Use `pnpm --filter api seed:local` for the browser suite, including full-size galleries.
For a smaller development seed, run `pnpm --filter api seed:local --quick`.

Deep links for QA:

- iOS app: `linger://j/<code>` joins as a guest, `linger://e/<code>` opens the event. On the
  simulator: `xcrun simctl openurl <udid> linger://e/EMMADN`.
- Web: `http://localhost:8173/j/<code>` joins, `http://localhost:8173/e/<code>` opens the event,
  and `http://localhost:8173/<code>` redirects to the join page, as the production QR links do.

Sign-in codes for email sign-in go to Mailpit at http://localhost:8176.

### Local stand-ins

Nothing needs a key locally. These parts behave differently from production:

- Photos are stored in RustFS, an S3-compatible server on 8174, in place of Cloudflare R2. MinIO
  no longer publishes Docker images, so RustFS took its place.
- Sign-in emails go to Mailpit and are never delivered.
- Purchases complete through `POST /v1/billing/dev-claim` when no RevenueCat or Stripe key is set.
- Reveal pushes are skipped unless `EXPO_ACCESS_TOKEN` is set; the app schedules a local
  notification for the reveal.
- Signed photo URLs point at `localhost:8174`, which the iOS simulator and the browser can reach.
  An Android emulator, or an Android phone on USB, reaches it, the API, Metro, the site and Mailpit
  once each port is forwarded. A phone on Wi-Fi can't.

    ```sh
    for p in 8170 8171 8173 8174 8176; do adb reverse tcp:$p tcp:$p; done
    ```

- The Live Activity works on the simulator, but the API doesn't send Live Activity pushes, so it
  updates only while the app is used and goes stale at the reveal.

## Ports

Every port sits in the 8170 block so LingerCam can run beside the other projects on this machine.

| Port | Service                                                           |
| ---- | ----------------------------------------------------------------- |
| 8170 | Site (Astro dev)                                                  |
| 8171 | API                                                               |
| 8172 | Postgres (`linger`, and `linger_test` for tests)                  |
| 8173 | Expo dev server (native and web)                                  |
| 8174 | S3 API (buckets `linger` and `linger-test`)                       |
| 8175 | S3 console, at `/rustfs/console/` (user `linger`, `linger-local`) |
| 8176 | Mailpit web                                                       |
| 8177 | Mailpit SMTP                                                      |
| 8178 | Drizzle Studio                                                    |
| 8179 | Spare                                                             |

## Brand

`brand/mark.svg` is the source for the app icon, splash, favicons and social image. The palette and
type are listed in the plan.

LingerCam is made by GalleoApp, Inc.

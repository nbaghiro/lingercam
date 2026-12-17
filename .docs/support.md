# Support requests

How to answer the requests the privacy policy and the Delete your account page offer by email to
support@lingercam.app: deleting an account, a copy of someone's data, a correction, an objection,
and a guest asking to leave an event. The policy promises an answer within 30 days. Aim for a
week.

The commands are in `apps/api/src/support.ts`. A command that changes something first prints what
it would do, and does it only when run again with `--yes`.

## Checking who's asking

Act only for the person the data is about. The From line of an email can be forged, and Reply can
go to a different address than the one shown, so:

1. Find the address the request is about: the account's email for a host, or the email a guest
   gave when joining.
2. Write a new email to that address. Don't use Reply. Say what was asked and ask them to reply
   to confirm. The first reply below has the wording.
3. Act only on a reply in that thread, from that address.

Because the answer only ever goes to the address on file, it tells nobody else whether an account
exists.

A guest who joined without an email has nothing on file to write to. Ask the host of the event to
confirm who they are, since the host sees everyone who joined; `support events "<name>"` gives
the host's address. A guest can also remove their own photos after the reveal from each photo's
menu.

## Where to run the commands

- **Locally**, from the repo root: `pnpm --filter api support <command>`. It reads `.env`, so it
  works on the docker compose stack.
- **In production**, in the Shell tab of `lingercam-worker` on Render, from `apps/api`:
  `node src/support.ts <command>`. The worker has the production settings in its environment, and
  it runs the file-removal jobs the commands queue. Production has not been tried yet.

Every command prints JSON. `export` output holds personal data: send it, then delete your copy.

## Deleting a host's account

1. Check who's asking, as above.
2. `support delete <email>` shows the event codes, the number of purchase records and
   `guestPlaces`, each event where the address joined as a guest, and deletes nothing.
3. `support delete <email> --yes` deletes it, the same way as Delete account in the app: every
   event with its guests, photos, likes, reports and cover; the sessions, push tokens and any
   sign-in code waiting for that address. Guests' phones get a quiet push that drops their
   reminder. The worker removes the stored files within minutes and checks again about 15 minutes
   later for photos that were still uploading.
4. Purchase records stay, with no link to the account or the event, for 7 years, then a daily job
   removes them.
5. Remove each of the `guestPlaces` with `support remove-guest <event> <guest> --yes`, as in "A
   guest leaving an event" below. The check in step 1 covers them.
6. Reply with "Your account is deleted" below.

If the command answers `"found": false`, there's no host account for that address. If
`guestPlaces` is empty too, reply with "No account for this address" below. If it isn't, remove
each place as in step 5 and reply with "You're removed from the event" below.

## A copy of someone's data

1. Check who's asking.
2. `support export <email> > export.json` holds the account (email, name, when it was made, when
   each sign-in session began and ends, how many push tokens), each event with its settings and
   counts, the host's own photos, purchases, and every event where someone joined as a guest with
   that email, with their photos. Each photo has a download link that lasts 7 days.
3. Attach the file to a new email to that address, with "Your data" below. Delete `export.json`.

## Correcting something

- **A host's name:** Settings, Name, in the app. If they can't sign in, check who's asking and
  write back once they can.
- **A guest's name:** the join sheet doesn't offer it once someone has joined. Find the event and
  the guest as in "A guest leaving an event" below, check who's asking, then
  `support rename-guest <event code> <guest id> "<new name>"` shows the change and `--yes` makes
  it. Reply with "Your name is changed" below.
- **An email address:** it can't be changed. The person signs in with the new address as a new
  account, and can ask for the old one to be deleted.

## A guest leaving an event

1. Find the event. Guests usually write with its name: `support events "<part of the name>"`
   lists matching events, newest first, with each code and the host's name and email. With an
   email on file, `support export <email>` lists every event that address joined.
2. `support guests <event code>` lists who joined, with each guest's id, name, email, when they
   joined and how many photos they took.
3. Check who's asking: by their email if they gave one, otherwise with the host.
4. `support remove-guest <event code> <guest id>` shows the name and photo count;
   `--yes` removes them. Their name, email, photos and likes go, and that phone or browser can't
   join the event again, the same as the host's Remove.
5. Reply with "You're removed from the event" below.

## An objection

LingerCam uses data only to run the service: no ads, no selling, no training. An objection to that
use means the person wants to stop using LingerCam, so offer to delete their account or remove
them from an event, and do it once they confirm.

## Replies

**Checking it's you** (a new email to the address on file):

> Hi, we got a request to [delete the LingerCam account for / send a copy of the data for] this
> email address. If it was you, reply to this email to confirm and we'll take care of it. If it
> wasn't, you can ignore this message and nothing will change.

**Your account is deleted:**

> Your LingerCam account is deleted, with your events [codes] and every photo in them. Guests
> can't open those events any more. We keep a record of each payment, with no name, email or
> event attached, for 7 years for tax, then delete it.

**No account for this address:**

> We couldn't find a LingerCam account for this email address. If you signed in with another
> address, write to us from that one.

**Your data:**

> Here's a copy of what LingerCam keeps for this email address. The photo links in it work for
> 7 days.

**Your name is changed:**

> We've changed the name you joined [event] under to [name]. Everyone at the event sees it now.

**You're removed from the event:**

> We've removed you from [event]: your name, your email and the photos you took there. Photos that
> other people already saved to their phones stay with them.

## Keeping a record

The email thread is the record of the request and what was done. Don't keep exports or copies of
photos.

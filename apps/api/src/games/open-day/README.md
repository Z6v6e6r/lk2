# Internal test bindings for the open game stand

Use with D07 cancellation support. Supply a trusted current session from the server at each
read. The session must use the same verified tenant, actor and station as the D07 host. Recheck
the grant after reading and reject incomplete days, changed grants and ambiguous lists.
The player sees confirmed games, own drafts and cancelled games with their orders. Staff use
a separate roster permission. Moscow days are half open. Refresh a player list within 30 seconds.
The host must still authorize each detail read and command. No public routes are installed here.
A list is not proof of purchase or a reservation.

For the synthetic receipt worker, pass the trusted rental policy and an independent revocable
approval reader to `rentalRegistry` and consume it through `checkPolicy`. Only the test rental
item with Alfa acquiring and a single direct CloudKassir issuer is supported. All four templates,
the exact approved profile, equality of seller, merchant and register test identities, distinct
proof references, OFD binding and validity windows are required. Never log the approval or
supply it from a client. No bank, device or OFD is contacted. This does not certify any seller.

To suspend, detach both hosts and withdraw the approval. Keep the existing journal, reservations
and reconciliation cases. Never replay a payment or receipt on the basis of missing evidence.

## Request binding and reload

The server binds `bindShiftDay(options, request, session)` for a single authenticated
staff request. Its `list(day)` uses the D07 roster read permission. The player host is
`bindPlayerDay(options, request, day, session, journal)`. Both bindings are asynchronous.
Resolve the grant from the same verified request at every check. A changed grant,
station, tenant, actor or expiry requires a new binding. Neither binding installs
an HTTP handler or grants new rights.

The server supplies a complete journal for the exact tenant, tenant key, station,
actor, grant and Moscow day. Return that stored scope plus `complete: true` and
`entries: [{draftId, operationKey, body}]`. The original key is an independent
lowercase UUID. Persist the original body and key on the server before dispatch.
Keep the pointer until the caller has resolved the original outcome. Reject
unavailable or partial reads. A genuinely empty journal returns an empty list.
D07 stores digests and receipts, so it cannot reconstruct a missing pointer or
command. The explicit test composition below provides that private store.

Expose only the returned directory and the lookup result to the D09 host.
The directory provides draft and operation references, never the source bodies.
Lookup checks the original command with D07 and requires that its game belongs
to the current directory. Unresolved results stay pending. Neither callback
creates a game, starts a payment or retries the command.

## D10 PostgreSQL intent journal

Migration 0150 adds two append-only tables for the synthetic stand. The D07 actor,
tenant, station and Moscow day restrict every journal operation. Use a non-owner
role with SELECT and INSERT on `games.open_creation_intents` and
`games.open_invite_intents`, plus the existing D07 privileges. No runtime grant is
included. Each table forces row security. The binding requires a fresh verified
session and compares the actor, grant, expiry and permission throughout the request.
A renewed grant needs a new binding for the same verified owner. Neither table stores
tokens, session identifiers, contact values or provider replies.

For players, call `await bindCreationJournal(options, request, day, session)` in
the trusted server. Pass its `journal` callback to `bindPlayerDay`. For submission,
call `create(draftId, body, key, dispatch)` on that same binding. The host supplies
the D07 client for the authenticated actor as `dispatch(original, key)`. The journal
checks the locked hold, quote, seller protection, verified contact and seat-one
price before committing the typed fields of the command. Only the winner may call
the dispatcher. A failed validation leaves the key available. A duplicate key,
draft, or hold cannot start a second call. The complete day limit is 100 drafts.
Every stored reference remains available on reload for D07 receipt verification.

For the CUP server, call `await bindInviteJournal(options, request, session)` and
supply `recentInvite(target)` and `reserveInvite(ref)` to the test roster binding.
The target includes tenant, station, actor, game and Moscow day. The reference adds
the original key, UTC issue and expiry times and the CUP invitation fingerprint.
The test host checks both roster permissions, the first queue member, free seat,
current roster revision and protection. Only `inserted` permits one D07 dispatch.
The result `existing` permits receipt lookup only. The original times stay fixed.
A later key requires the prior D07 receipt to match the stored actor, game,
version and fingerprint. An expired unresolved reference blocks the next invitation.

A crash after commit but before dispatch is indistinguishable from a lost reply.
Keep the reference and investigate missing evidence with the original owner.
Rollback disables intake at the server binding and preserves the tables and D07
receipts for reconciliation. Never retry a write on the basis of missing evidence.
There is no production bootstrap, retention job or change to client API routes.

### Player session and organizer quote

In the local preview, call `bindAuthenticatedPlayerDay` after authentication and tenant resolution.
The binding checks the live access session, current user, player audience and station authorization
again for each operation. Its grant is request-local. A newly authenticated request must bind again
to read an earlier intent. Never serialize the grant or use a client-supplied identity.

`quote(holdId, receiptContactId)` reads the organizer's held booking, test seller route, verified
contact, protection and seat benefit. It returns seat 1 and the earliest business deadline.
A revoked session invalidates access even if the price deadline is later. Reading the price never
reserves an operation key or triggers a provider. Creation rechecks price and ownership before
recording the intent. No public route or production payment path is enabled.

### Personal seat quotes

On that same authenticated binding use
`seatQuote(gameId, receiptContactId, { expectedVersion, seat })` for a free seat. For an
invitation also supply `applicationId` from the player's current roster. Pass the result
as `seatOffer` to the preview for this player and roster only. The method needs the existing
`canReadCreation` decision for this specific subject even if another player organized the game.
Do not reuse the organizer's grant or quote.

D07 locks the booking, interval, roster, applications and orders. A free seat cannot bypass the
queue. An invitation must match the player, application, seat and current roster version.
The price owner must already have issued exactly one live personal quote matching the station,
interval, service, test seller, terms, total and current protection. The server verifies the
player's contact, applies the personal benefit to this seat and returns only the offer.
No player ID, benefit basis, contact value or settlement identifier is included. Price validity
ends at the earliest of recruitment close, invitation expiry, quote expiry, seller expiry and
protection expiry. The organizer's old hold deadline does not apply to a confirmed game.

Reject stale, ambiguous or missing evidence. Read the current roster and request a new offer
after a version change. Reading does not reserve capacity or start a payment. D07 checks
the versions, eligibility and accepted amount again on `apply` or `acceptInvite`.

### Recovering a seat after a lost response

The authenticated test host exposes `player.seatJournal` from the same
`bindAuthenticatedPlayerDay` result as `directory` and `seatQuote`. Use the current
`directory().access` for this request. A new login must create a new binding. Migration
`0152_open_seat_intents.sql` adds an append-only table scoped by tenant, player,
station and Moscow day. The test role needs SELECT and INSERT on this table in
addition to the existing D07 and day reader permissions. Keep row security enabled.

Call `read(gameId)` before asking for a price and again before confirming. Only
`clear` permits a new intent. Submit `reserve(intent)` with an independent operation
UUID, the selected seat, accepted amount, personal quote and contact references,
roster, terms and price versions. For an invitation also supply the original
application ID and version. The server verifies the active session, locks the D07
booking and roster and recomputes the offer before storing the typed fields.
No grant, session or contact value is stored. Only `inserted` authorizes the host
to dispatch the original D07 command once. An `existing` result supplies the
winning key for read-only reconciliation, including races between different keys.

An unconfirmed intent stays `unknown` across restarts. A `recorded` result requires
the original D07 payload digest, command receipt, matching personal order and
application. Read the current roster for payment status. Neither a notification
nor a missing response authorizes a retry. The pilot allows one durable seat
intent per player and game. A crash before dispatch also requires reconciliation
with the owner. To suspend, disable new intake and keep the journal and D07
receipts for investigation. The binding itself performs no payment or dispatch.

### Checking the combined pilot schema

The pilot package has 157 SQL files. Both `0146_game_sales.sql` and
`0146_profile_player_counters.sql` must be present. The latter is identical to
the main-branch migration. Compare full filenames and checksums before any upgrade.
The isolated rehearsals cover the exact 150-file main ledger (seven pending)
and 156-file pilot ledger (one pending). Neither is eligible for creating a
directory role with the combined scripts. Do not edit the existing ledger.

After migration, require `SCHEMA_0152` and the complete 157-file fingerprint
from the inventory script. The customer directory role has no game or player
counter grants. A successful inventory does not authorize role creation.
On failure, stop intake and preserve the ledger. Reverting the application
must retain the expanded schema. An old migrator will reject unfamiliar filenames.
The historical customer-only baseline does not cover this pilot upgrade.

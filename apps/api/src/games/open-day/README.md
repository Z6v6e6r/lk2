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
command. This module does not provision that private store.

Expose only the returned directory and the lookup result to the D09 host.
The directory provides draft and operation references, never the source bodies.
Lookup checks the original command with D07 and requires that its game belongs
to the current directory. Unresolved results stay pending. Neither callback
creates a game, starts a payment or retries the command.

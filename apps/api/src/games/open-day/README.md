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

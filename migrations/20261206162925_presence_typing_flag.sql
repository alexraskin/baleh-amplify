-- Whether a member's last relayed typing event was a start, so a "stopped" is relayed once
-- per start. "typingAt" then keeps the last relayed start even after a stop, which is what
-- throttles starts (it used to be cleared on stop, letting alternating reports through).
alter table "roomPresence" add column "typing" integer not null default 0 check ("typing" in (0, 1));

-- The in-process Freehand modes had no ACP session. Keep the event log and
-- parked Pi state. A new revision hands the conversation to the first ACP turn.
UPDATE threads
SET freehand = 0, freehand_extended = 0, freehand_model = NULL,
    acp_agent_id = 'freehand', engine_revision = engine_revision + 1,
    context_pct = NULL, context_at = NULL
WHERE freehand = 1;

UPDATE thread_cleanup SET engine = 'acp' WHERE engine = 'freehand';

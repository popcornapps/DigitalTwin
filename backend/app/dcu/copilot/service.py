"""Public API for the DCU AI Assistant - the only module app.routers.dcu
should import from for copilot chat, matching the convention app.copilot.
service documents for Pharma's. Only the streaming path is implemented,
mirroring what Pharma's own router actually uses (its non-streaming
handle_chat_message has no live caller)."""
from app.dcu import conversation_store
from app.dcu.copilot import llm_agent


def resolve_conversation_id(conversation_id: str | None) -> str:
    return conversation_id or conversation_store.new_conversation_id()


HISTORY_EXCHANGE_LIMIT = 5
HISTORY_TURN_LIMIT = HISTORY_EXCHANGE_LIMIT * 2


async def stream_chat_message(
    conv_id: str, persona: str, drum_id: str | None, message: str, client_history: list[dict],
):
    """Streaming chat reply - persists the finished turn once the stream
    completes. Prefers the server's own stored history (conversation_store)
    over the client-supplied one, falling back to the client's copy only
    once the server-side copy has expired (same reasoning as Pharma's
    stream_chat_message)."""
    server_history = conversation_store.get_history(conv_id)
    history = (server_history or client_history)[-HISTORY_TURN_LIMIT:]
    full_reply_parts = []
    async for piece in llm_agent.stream_reply(persona, history, message, drum_id):
        full_reply_parts.append(piece)
        yield piece
    await conversation_store.append_turn(conv_id, message, ''.join(full_reply_parts))

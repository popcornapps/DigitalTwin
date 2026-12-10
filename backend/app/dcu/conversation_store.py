"""In-process, in-memory chat history per conversation_id, for the DCU AI
Copilot - same "lost on restart, single-process only" tradeoff app.
copilot.conversation_store accepts for Pharma's copilot, for the same
reason. Deliberately its OWN module/own dict, not an import of Pharma's -
same shape, but fully independent state, matching this project's rule that
anything STATEFUL gets its own copy rather than a shared import (see
app.dcu.ai_mode's own docstring for the same reasoning).
"""
import asyncio
import time
import uuid
from collections import defaultdict

_conversations: dict[str, dict] = {}
_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

CONVERSATION_TTL_SECONDS = 3600  # 1 hour of inactivity


def new_conversation_id() -> str:
    return uuid.uuid4().hex


def _purge_expired(now: float | None = None) -> None:
    now = now if now is not None else time.time()
    for cid in [cid for cid, convo in _conversations.items() if convo['expires_at'] < now]:
        del _conversations[cid]
        _locks.pop(cid, None)


def get_history(conversation_id: str) -> list[dict]:
    convo = _conversations.get(conversation_id)
    if convo is None:
        return []
    if convo['expires_at'] < time.time():
        del _conversations[conversation_id]
        _locks.pop(conversation_id, None)
        return []
    return convo['messages']


async def append_turn(conversation_id: str, user_message: str, reply: str) -> None:
    async with _locks[conversation_id]:
        messages = get_history(conversation_id) + [
            {'role': 'user', 'content': user_message},
            {'role': 'assistant', 'content': reply},
        ]
        _conversations[conversation_id] = {
            'messages': messages, 'expires_at': time.time() + CONVERSATION_TTL_SECONDS,
        }
    _purge_expired()

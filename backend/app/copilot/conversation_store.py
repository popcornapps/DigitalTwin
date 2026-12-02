"""In-process, in-memory chat history per conversation_id - same "lost on
restart, single-process only" tradeoff app.session_store already accepts for
auth sessions, for the same reason (nothing else in this codebase uses
external session/cache infra). Not wired into Postgres: chat history isn't
part of the durable analytics record the way alerts/batches are.
"""
import asyncio
import time
import uuid
from collections import defaultdict

_conversations: dict[str, dict] = {}

# One lock per conversation_id, so two overlapping append_turn calls for the
# SAME conversation can't ever read-before-either-writes and silently drop a
# turn. Not currently reachable (this process runs a single worker, and
# append_turn has no internal await, so one call always finishes before the
# next one can start) - kept anyway as cheap insurance against that changing
# (e.g. a future multi-worker deploy, or an await ever added inside
# append_turn for a persistent store).
_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

CONVERSATION_TTL_SECONDS = 3600  # 1 hour of inactivity


def new_conversation_id() -> str:
    return uuid.uuid4().hex


def _purge_expired(now: float | None = None) -> None:
    """Drop every expired conversation AND its lock, so both dicts stay bounded
    by the count of ACTIVE conversations rather than growing forever with one
    entry per conversation id ever seen (the lock dict in particular was never
    swept). Safe to call outside any conversation's lock: only already-expired
    entries are removed, never one being actively appended to (its expires_at
    was just refreshed)."""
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
    # Sweep other expired conversations/locks now that this one's lock is
    # released (cheap at this scale, keeps both dicts from growing unbounded).
    _purge_expired()

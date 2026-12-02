from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from app.copilot import service
from app.rate_limit import rate_limit
from app.schemas.copilot import CopilotChatRequest

router = APIRouter(prefix='/api/copilot', tags=['copilot'])

# Each chat message is a real (paid) LLM round-trip, so cap how fast one client
# can fire them - stops a single user from running up unbounded token cost or
# DoSing the backend. Generous enough for normal interactive use.
_chat_rate_limit = rate_limit(max_requests=20, window_seconds=60)


@router.post('/chat', dependencies=[Depends(_chat_rate_limit)])
def chat(req: CopilotChatRequest):
    # conversation_id is resolved up front (cheap, synchronous) so it can go
    # out as a response header immediately, before the streamed reply body -
    # the client needs it right away to keep tagging this conversation on
    # every later message, not just once the full reply has finished.
    conv_id = service.resolve_conversation_id(req.conversation_id)
    client_history = [turn.model_dump() for turn in req.history]
    return StreamingResponse(
        service.stream_chat_message(conv_id, req.persona, req.running_batch_id, req.message, client_history),
        media_type='text/plain',
        headers={'X-Conversation-Id': conv_id},
    )

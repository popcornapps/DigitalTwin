from typing import Literal

from pydantic import BaseModel, Field

# The only personas the UI offers (see frontend App.tsx) and the only values
# the system prompt should ever interpolate. Constraining this to a fixed set
# closes a prompt-injection vector: `persona` is embedded verbatim into the
# LLM system prompt (app.copilot.llm_agent._system_prompt), so an arbitrary
# free string could smuggle instructions into it. Anything outside this set is
# now rejected with a 422 at the API boundary.
Persona = Literal['Plant Manager', 'Plant Operator', 'Quality Engineer']

# No per-message / per-turn CHARACTER cap: the request size is bounded by the
# turn cap below (at most 5 exchanges = 10 history turns ever reach the LLM),
# which is the real control - a long individual question/answer is fine.
# min_length=1 is kept only to reject a genuinely EMPTY message (an empty
# string would call the model for nothing), not as a length limit.
MAX_HISTORY_TURNS = 10


class CopilotHistoryTurn(BaseModel):
    role: str  # 'user' | 'assistant'
    content: str


class CopilotChatRequest(BaseModel):
    message: str = Field(min_length=1)
    conversation_id: str | None = None
    persona: Persona = 'Plant Operator'
    # Optional hint only (e.g. a batch detail page could pass "the batch this
    # page is showing") - never required by the router/service/UI. The
    # copilot resolves which batch(es) a question is about itself, via the
    # list_running_batches tool, so this never gates what can be asked.
    running_batch_id: str | None = None
    # Client-supplied conversation history (the messages already visible in
    # the chat UI) - the frontend keeps these regardless of the backend's own
    # 1-hour-inactivity conversation_store, so a user returning after a long
    # gap still gets real context instead of a silently-forgotten chat. Only
    # the latest 5 EXCHANGES (10 entries) are ever used (see
    # app.copilot.service.stream_chat_message's HISTORY_EXCHANGE_LIMIT). The
    # 10-turn cap here bounds the request size at the boundary - 5 exchanges is
    # enough context, so an oversized history simply isn't accepted/ingested.
    history: list[CopilotHistoryTurn] = Field(default_factory=list, max_length=MAX_HISTORY_TURNS)


class CopilotChatResponse(BaseModel):
    reply: str
    conversation_id: str

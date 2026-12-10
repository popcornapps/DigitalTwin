from typing import Literal

from pydantic import BaseModel, Field

# The only DCU personas the UI offers (see frontend App.tsx's
# DCU_PERSONA_CONFIGS) and the only values the system prompt should ever
# interpolate. Constraining this to a fixed set closes a prompt-injection
# vector - same reasoning as app.schemas.copilot.Persona - `persona` is
# embedded verbatim into app.dcu.copilot.llm_agent._system_prompt, so an
# arbitrary free string could smuggle instructions into it.
DcuPersona = Literal['Operations Manager', 'Panel/Process Operator', 'Process/Quality Engineer']

MAX_HISTORY_TURNS = 10


class DcuCopilotHistoryTurn(BaseModel):
    role: str  # 'user' | 'assistant'
    content: str


class DcuCopilotChatRequest(BaseModel):
    message: str = Field(min_length=1)
    conversation_id: str | None = None
    persona: DcuPersona = 'Panel/Process Operator'
    # Optional hint only - e.g. Process Monitoring could pass the drum it's
    # currently showing. The assistant resolves which drum(s) a question is
    # about itself via get_fleet_overview, so this never gates what can be asked.
    drum_id: str | None = None
    history: list[DcuCopilotHistoryTurn] = Field(default_factory=list, max_length=MAX_HISTORY_TURNS)

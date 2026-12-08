"""LiveKit voice worker -- UNTESTED SKELETON. Requires LiveKit/Deepgram/ElevenLabs/OpenAI credentials and
`pip install livekit-agents livekit-plugins-deepgram livekit-plugins-elevenlabs livekit-plugins-openai`.
It has NOT been run in this repository's build environment. The livekit-agents API changes between
releases: verify against the version you install. It is meant to show where the backend plugs in:
tool calls must go to the backend's tenant-bound endpoints (POST /api/agent/turn logic), never to the DB directly.
"""
from livekit import agents
from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions
from livekit.plugins import deepgram, elevenlabs, openai


class Receptionist(Agent):
    def __init__(self, instructions: str):
        super().__init__(instructions=instructions)


async def entrypoint(ctx: JobContext):
    await ctx.connect()
    # TODO: resolve business_id from the dialed SIP number via the backend, load greeting/instructions,
    # expose tools (check_availability, book_appointment, escalate) that call the backend with a service token.
    session = AgentSession(stt=deepgram.STT(), llm=openai.LLM(model="gpt-4o-mini"), tts=elevenlabs.TTS())
    await session.start(room=ctx.room, agent=Receptionist("You are a receptionist. Use tools for facts; never guess."))


if __name__ == "__main__":
    agents.cli.run_app(WorkerOptions(entrypoint_fnc=entrypoint))

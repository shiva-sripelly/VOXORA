"""LiveKit audio worker. FastAPI owns conversation state and executes every business tool."""
import asyncio
from contextlib import suppress
from datetime import UTC, datetime, timedelta
import json
import logging
import os
import secrets
from urllib.parse import urlsplit

import httpx
from dotenv import load_dotenv
from google.protobuf.duration_pb2 import Duration
from livekit import api, rtc
from livekit.agents import (
    Agent, AgentServer, AgentSession, APIConnectOptions, AutoSubscribe, JobContext, JobProcess, StopResponse, cli,
)
from livekit.agents.voice import SessionConnectOptions, room_io
from livekit.plugins import deepgram, silero

AGENT_NAME = "voxora-receptionist"
SIP_PREFIX = "voxora-sip-"
TOPIC = "voxora.voice"
if __name__ == "__main__":
    load_dotenv()
server = AgentServer(host=os.environ.get("VOICE_HEALTH_HOST", "127.0.0.1"),
                     port=int(os.environ.get("VOICE_HEALTH_PORT", "8081")), drain_timeout=330)
logger = logging.getLogger("voxora.worker")


def prewarm(process: JobProcess):
    process.userdata["vad"] = silero.VAD.load()


server.setup_fnc = prewarm


class VoiceAgent(Agent):
    def __init__(self, queue: asyncio.Queue):
        super().__init__(instructions="Use the authorized VOXORA voice service for each committed utterance.")
        self.queue = queue

    async def on_user_turn_completed(self, turn_ctx, new_message):
        text = (new_message.text_content or "").strip()[:1000]
        if any(char.isalnum() for char in text):
            await self.queue.put((new_message.id, text))
        raise StopResponse()


async def sip_binding(participant, expected_trunk: str) -> str:
    for _ in range(30):
        attrs = participant.attributes
        if expected_trunk and attrs.get("sip.trunkID") == expected_trunk and attrs.get("voxora.ticket"):
            return attrs["voxora.ticket"]
        await asyncio.sleep(0.2)
    raise ValueError("SIP call lacks the configured trunk binding")


def worker_config() -> tuple[str, str]:
    endpoint = os.environ.get("VOXORA_VOICE_API_URL", "").rstrip("/")
    secret = os.environ.get("VOICE_WORKER_SECRET", "")
    allow_private_http = os.environ.get("VOICE_ALLOW_PRIVATE_HTTP", "").strip().lower() == "true"
    parsed = urlsplit(endpoint)
    host = (parsed.hostname or "").lower()
    loopback_http = parsed.scheme == "http" and host in {"127.0.0.1", "localhost", "::1"}
    internal_service_http = (
        allow_private_http
        and parsed.scheme == "http"
        and "." not in host
        and host.replace("-", "").replace("_", "").isalnum()
    )
    if (not host or parsed.username or parsed.password or parsed.query or parsed.fragment
            or not (parsed.scheme == "https" or loopback_http or internal_service_http)
            or len(secret.encode()) < 32):
        raise ValueError("Configure a secure VOXORA API URL and a service secret")
    return endpoint, secret


class Conversation:
    def __init__(self, client, session, notify, job, call_id, sequence=0, handoff=None):
        self.client = client
        self.session = session
        self.notify = notify
        self.job = job
        self.call_id = call_id
        self.sequence = sequence
        self.seen = set()
        self.handoff = handoff
        self.handed_off = False

    async def submit(self, message_id: str, text: str) -> bool:
        if message_id in self.seen:
            return False
        self.seen.add(message_id)
        self.sequence += 1
        payload = {"job": self.job, "sequence": self.sequence, "text": text}
        for attempt in range(2):
            try:
                response = await self.client.post(f"{self.call_id}/turn", json=payload)
                response.raise_for_status()
                break
            except httpx.TransportError:
                if attempt:
                    raise
                await asyncio.sleep(0.25)
        result = response.json()
        if not result["replayed"] or attempt:
            await self.notify({"event": "turn", "caller": text, "reply": result["reply"]})
        playback = self.session.say(result["reply"], add_to_chat_ctx=False, allow_interruptions=True)
        await playback.wait_for_playout()
        if result["confirmation"] and not playback.interrupted:
            acknowledged = await self.client.post(f"{self.call_id}/heard", json={
                "job": self.job, "sequence": self.sequence,
            })
            acknowledged.raise_for_status()
        if result.get("handoff") and self.handoff and not playback.interrupted:
            self.handed_off = await self.handoff()
            if self.handed_off:
                return True
            await self.session.say(
                "I couldn't connect you. I've recorded your request, and you can leave a message.",
                add_to_chat_ctx=False, allow_interruptions=True,
            ).wait_for_playout()
        return result["end_call"] and not playback.interrupted


async def bridge_to_staff(ctx, assignment, expires):
    """Call privately, require a human keypress, then move the answered SIP leg."""
    if assignment["room"] != ctx.room.name:
        return False, "provider_failure"
    consult_name = "voxora-consult-" + secrets.token_hex(16)
    identity = "voxora-staff-" + secrets.token_hex(12)
    consult = rtc.Room()
    attendant = None
    move_attempted = False
    connected = False
    accepted = asyncio.Event()
    prompted = False

    @consult.on("sip_dtmf_received")
    def member_pressed(event):
        if prompted and event.digit == "1" and event.participant and event.participant.identity == identity:
            accepted.set()

    try:
        timeout = min(60, max(1, (expires - datetime.now(UTC)).total_seconds()))
        async with asyncio.timeout(timeout):
            token = (api.AccessToken(os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
                     .with_identity("voxora-consult-agent")
                     .with_ttl(timedelta(seconds=60))
                     .with_grants(api.VideoGrants(room_join=True, room=consult_name, can_subscribe=True))
                     .to_jwt())
            await consult.connect(os.environ["LIVEKIT_URL"], token)
            remaining = int((expires - datetime.now(UTC)).total_seconds())
            if remaining <= 0:
                return False, "no_answer"
            await ctx.api.sip.create_sip_participant(api.CreateSIPParticipantRequest(
                sip_trunk_id=assignment["trunk_id"], sip_call_to=assignment["destination"],
                room_name=consult_name, participant_identity=identity, hide_phone_number=False,
                wait_until_answered=True, ringing_timeout=Duration(seconds=assignment["ring_seconds"]),
                max_call_duration=Duration(seconds=remaining), media_encryption=api.SIP_MEDIA_ENCRYPT_REQUIRE,
            ))
            attendant = AgentSession(tts=deepgram.TTS(
                model=os.environ.get("VOICE_TTS_MODEL", "aura-2-asteria-en"), mip_opt_out=True,
            ))
            await attendant.start(
                Agent(instructions="Play the handoff acceptance prompt."), room=consult, record=False,
                room_options=room_io.RoomOptions(participant_identity=identity, audio_input=False,
                                                text_input=False, text_output=False),
            )
            prompted = True
            attendant.say("VOXORA has a caller waiting. Press one to accept.", add_to_chat_ctx=False)
            try:
                await asyncio.wait_for(accepted.wait(), 8)
            except TimeoutError:
                return False, "not_accepted"
            move_attempted = True
            await ctx.api.room.move_participant(api.MoveParticipantRequest(
                room=consult_name, identity=identity, destination_room=ctx.room.name,
            ))
            staff = await ctx.api.room.get_participant(api.RoomParticipantIdentity(room=ctx.room.name, identity=identity))
            if staff.attributes.get("sip.callStatus") == "active":
                connected = True
                return True, None
            return False, "provider_failure"
    except TimeoutError:
        return False, "no_answer"
    except Exception:
        return False, "provider_failure"
    finally:
        if attendant:
            with suppress(Exception):
                await attendant.aclose()
        with suppress(Exception):
            await consult.disconnect()
        with suppress(Exception):
            await ctx.api.room.delete_room(api.DeleteRoomRequest(room=consult_name))
        if move_attempted and not connected:
            with suppress(Exception):
                await ctx.api.room.remove_participant(api.RoomParticipantIdentity(room=ctx.room.name, identity=identity))


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext):
    call_id = None
    session = None
    reason = None
    keep_room = False
    job = ctx.job.id
    api_url, secret = worker_config()
    async with httpx.AsyncClient(
        base_url=f"{api_url}/api/internal/voice/", timeout=75,
        headers={"Authorization": f"Bearer {secret}"},
    ) as client:
        try:
            async with asyncio.timeout(25):
                await ctx.connect(auto_subscribe=AutoSubscribe.AUDIO_ONLY)
                sip = ctx.room.name.startswith(SIP_PREFIX)
                kind = (rtc.ParticipantKind.PARTICIPANT_KIND_SIP if sip
                        else rtc.ParticipantKind.PARTICIPANT_KIND_STANDARD)
                participant = await ctx.wait_for_participant(kind=kind)
                ticket = (await sip_binding(participant, os.environ.get("VOICE_SIP_TRUNK_ID", "")) if sip
                          else json.loads(ctx.job.metadata)["ticket"])
                response = await client.post("claim", json={
                    "ticket": ticket, "room": ctx.room.name, "participant": participant.identity, "job": job,
                })
                response.raise_for_status()
                binding = response.json()
                call_id = binding["call_id"]

            async def notify(payload):
                if not sip:
                    with suppress(rtc.PublishDataError):
                        await ctx.room.local_participant.publish_data(
                            json.dumps(payload).encode(), reliable=True, topic=TOPIC,
                            destination_identities=[participant.identity],
                        )

            settings = APIConnectOptions(
                max_retry=int(os.environ.get("VOICE_SPEECH_MAX_RETRIES", "1")),
                timeout=float(os.environ.get("VOICE_SPEECH_TIMEOUT_SECONDS", "8")),
            )
            session = AgentSession(
                stt=deepgram.STT(model="nova-3", language=os.environ.get("VOICE_LANGUAGE", "en-US"),
                                 interim_results=True, smart_format=True, mip_opt_out=True),
                tts=deepgram.TTS(model=os.environ.get("VOICE_TTS_MODEL", "aura-2-asteria-en"), mip_opt_out=True),
                vad=ctx.proc.userdata["vad"],
                turn_handling={"turn_detection": "vad",
                               "endpointing": {"min_delay": 0.55, "max_delay": 2.0},
                               "interruption": {"enabled": True, "mode": "vad"}},
                conn_options=SessionConnectOptions(stt_conn_options=settings, tts_conn_options=settings),
            )
            queue = asyncio.Queue(maxsize=8)
            stopped = asyncio.Event()

            @session.on("close")
            def session_closed(_):
                stopped.set()

            @session.on("error")
            def provider_error(event):
                nonlocal reason
                if not event.error.recoverable:
                    reason = "provider_failure"
                    stopped.set()

            @ctx.room.on("disconnected")
            def room_disconnected(*_):
                stopped.set()

            @ctx.room.on("participant_disconnected")
            def participant_disconnected(remote):
                if remote.identity == participant.identity:
                    stopped.set()

            async def consume():
                while True:
                    message_id, text = await queue.get()
                    if await conversation.submit(message_id, text):
                        return

            expires = datetime.fromisoformat(binding["expires_at"])
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=UTC)

            async def handoff_staff():
                nonlocal keep_room
                response = await client.post(f"{call_id}/handoff/claim", json={"job": job}, timeout=8)
                response.raise_for_status()
                assignment = response.json()
                if not assignment:
                    return False
                success, failure = await bridge_to_staff(ctx, assignment, expires)
                logger.info(json.dumps({"event": "voice_handoff", "call_id": call_id,
                                        "connected": success, "failure": failure}))
                keep_room = success
                try:
                    persisted = await client.post(f"{call_id}/handoff/result", json={
                        "job": job, "status": "connected" if success else "failed", "reason": failure,
                    }, timeout=8)
                    persisted.raise_for_status()
                except httpx.HTTPError:
                    if not success:
                        raise
                return success

            conversation = Conversation(client, session, notify, job, call_id, binding["last_sequence"],
                                        handoff_staff if sip else None)
            async with asyncio.timeout(max(0, (expires - datetime.now(UTC)).total_seconds())):
                await session.start(
                    VoiceAgent(queue), room=ctx.room, record=False,
                    room_options=room_io.RoomOptions(
                        participant_identity=participant.identity, text_input=False, video_input=False,
                        delete_room_on_close=False,
                    ),
                )
                await notify({"event": "ready", "greeting": binding["greeting"]})
                session.say(binding["greeting"], add_to_chat_ctx=False, allow_interruptions=True)
                tasks = {asyncio.create_task(consume()), asyncio.create_task(stopped.wait())}
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in done:
                        task.result()
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
            if reason:
                await notify({"event": "failure"})
        except TimeoutError:
            reason = "timeout"
        except (ValueError, KeyError, httpx.HTTPError, RuntimeError):
            reason = "worker_failure"
            if call_id:
                await notify({"event": "failure"})
        finally:
            try:
                if session:
                    await session.aclose()
            finally:
                if call_id and not keep_room:
                    with suppress(Exception):
                        await ctx.api.room.delete_room(api.DeleteRoomRequest(room=ctx.room.name))
                if call_id and not keep_room:
                    logger.info(json.dumps({"event": "voice_worker_end", "call_id": call_id, "failure": reason}))
                    try:
                        response = await client.post(f"{call_id}/end", json={"job": job, "reason": reason}, timeout=8)
                        response.raise_for_status()
                    except httpx.HTTPError:
                        logger.warning("Voice session finalization failed for call_id=%s", call_id)
                ctx.shutdown(reason="voice session finished")


if __name__ == "__main__":
    cli.run_app(server)

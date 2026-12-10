import asyncio
from datetime import UTC, datetime, timedelta
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

pytest.importorskip("livekit.agents")
WORKER_FILE = Path(__file__).resolve().parents[2] / "voice_agent" / "agent.py"
spec = importlib.util.spec_from_file_location("voxora_voice_worker", WORKER_FILE)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def test_only_final_turn_hook_enqueues_text():
    async def scenario():
        queue = asyncio.Queue()
        agent = worker.VoiceAgent(queue)
        for message in (SimpleNamespace(id="empty", text_content=" "), SimpleNamespace(id="final", text_content="hello")):
            with pytest.raises(worker.StopResponse):
                await agent.on_user_turn_completed(None, message)
        assert queue.get_nowait() == ("final", "hello")
        assert queue.empty()

    asyncio.run(scenario())


def test_worker_retry_keeps_sequence_and_interruption_cannot_acknowledge_confirmation():
    async def scenario():
        calls = []
        replies = [
            httpx.ReadTimeout("connection lost after send"),
            httpx.Response(200, json={"reply": "Confirm the appointment?", "replayed": True, "confirmation": True, "end_call": False}),
            httpx.Response(200, json={"reply": "Confirm the appointment?", "replayed": False, "confirmation": True, "end_call": False}),
            httpx.Response(204),
        ]

        def transport(request):
            calls.append(request)
            result = replies.pop(0)
            if isinstance(result, Exception):
                raise result
            return result

        interrupted = SimpleNamespace(wait_for_playout=AsyncMock(), interrupted=True)
        finished = SimpleNamespace(wait_for_playout=AsyncMock(), interrupted=False)
        audio = iter([interrupted, finished])
        notify = AsyncMock()
        async with httpx.AsyncClient(base_url="https://voice.example/", transport=httpx.MockTransport(transport)) as client:
            conversation = worker.Conversation(client, SimpleNamespace(say=lambda *args, **kwargs: next(audio)), notify, "job", 1)
            assert await conversation.submit("id-a", "book it") is False
            assert len(calls) == 2 and calls[0].content == calls[1].content
            assert await conversation.submit("id-a", "book it") is False
            assert len(calls) == 2
            assert await conversation.submit("id-b", "yes") is False
            assert calls[-1].url.path == "/1/heard"
            assert notify.await_count == 2

    asyncio.run(scenario())


def test_worker_requires_staff_keypress_and_active_provider_participant(monkeypatch):
    async def scenario():
        events = {}

        class ConsultRoom:
            name = "private-fixture-room"
            connect = AsyncMock()
            disconnect = AsyncMock()

            def on(self, event):
                def register(callback):
                    events[event] = callback
                    return callback
                return register

        monkeypatch.setenv("LIVEKIT_URL", "wss://rtc.example.com")
        monkeypatch.setenv("LIVEKIT_API_KEY", "fixture")
        monkeypatch.setenv("LIVEKIT_API_SECRET", "fixture-signing-key-for-transfer-tests")
        monkeypatch.setattr(worker.rtc, "Room", ConsultRoom)
        monkeypatch.setattr(worker.deepgram, "TTS", lambda **kwargs: object())
        rooms = SimpleNamespace(move_participant=AsyncMock(), delete_room=AsyncMock(), remove_participant=AsyncMock(),
                                get_participant=AsyncMock(return_value=SimpleNamespace(attributes={"sip.callStatus": "active"})))
        dial = AsyncMock()
        ctx = SimpleNamespace(room=SimpleNamespace(name="caller-fixture"),
                              api=SimpleNamespace(room=rooms, sip=SimpleNamespace(create_sip_participant=dial)))

        def say(*args, **kwargs):
            assert rooms.move_participant.await_count == 0
            identity = dial.call_args.args[0].participant_identity
            events["sip_dtmf_received"](SimpleNamespace(digit="1", participant=SimpleNamespace(identity="other")))
            events["sip_dtmf_received"](SimpleNamespace(digit="2", participant=SimpleNamespace(identity=identity)))
            events["sip_dtmf_received"](SimpleNamespace(digit="1", participant=SimpleNamespace(identity=identity)))

        monkeypatch.setattr(worker, "AgentSession", lambda **kw: SimpleNamespace(start=AsyncMock(), say=say, aclose=AsyncMock()))
        result = await worker.bridge_to_staff(ctx, {
            "room": ctx.room.name, "ring_seconds": 8, "destination": "+12025550148", "trunk_id": "fixture",
        }, datetime.now(UTC) + timedelta(seconds=30))
        assert result == (True, None)
        assert dial.await_count == 1 and dial.call_args.args[0].wait_until_answered
        assert rooms.move_participant.await_count == 1 and rooms.delete_room.await_count == 1
        assert rooms.remove_participant.await_count == 0

        dial.side_effect = RuntimeError("Synthetic unanswered outbound leg")
        result = await worker.bridge_to_staff(ctx, {
            "room": ctx.room.name, "ring_seconds": 8, "destination": "+12025550148", "trunk_id": "fixture",
        }, datetime.now(UTC) + timedelta(seconds=30))
        assert result == (False, "provider_failure")
        assert dial.await_count == 2 and rooms.move_participant.await_count == 1
        assert rooms.delete_room.await_count == 2

    asyncio.run(scenario())

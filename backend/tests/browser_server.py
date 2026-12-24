"""Disposable loopback API for the opt-in Playwright workspace journey."""
import os
import secrets
import socket
import sys
import tempfile
from threading import Thread
from pathlib import Path
from unittest.mock import patch

if __name__ != "__main__" or os.environ.get("VOXORA_BROWSER_TEST") != "1":
    raise RuntimeError("Browser fixture requires explicit test mode")

with tempfile.TemporaryDirectory(prefix="voxora-browser-") as root:
    # Load no local .env and use no external services.
    backend = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(backend))
    os.chdir(root)
    required = {name: os.environ[name] for name in ("SystemRoot", "PATH", "TEMP", "TMP") if name in os.environ}
    os.environ.clear()
    os.environ.update(required)
    os.environ.update(APP_ENV="development", DATABASE_URL=f"sqlite:///{root}/test.sqlite",
                      JWT_SECRET=secrets.token_urlsafe(48), LLM_FALLBACK_TO_RULES="true",
                      SESSION_PUBLIC_ORIGIN="http://127.0.0.1:4173", REDIS_URL="")
    from alembic import command
    from alembic.config import Config
    import uvicorn
    from app.main import app
    from app.db import engine
    from app.services import phone

    cfg = Config(str(backend / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend / "alembic"))
    command.upgrade(cfg, "head")
    with patch.object(phone, "generate_otp", return_value="123456"), patch.object(phone, "send_verification_sms"):
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, access_log=False, log_level="warning"))

        def stop_on_disconnect():
            sys.stdin.buffer.read()
            server.should_exit = True

        Thread(target=stop_on_disconnect, daemon=True).start()
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            print(listener.getsockname()[1], flush=True)
            server.run(sockets=[listener])
    engine.dispose()

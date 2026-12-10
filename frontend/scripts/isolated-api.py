"""Launch the existing API or seed roles solely in an explicitly isolated local DB."""
import os
from pathlib import Path
import sys

from sqlalchemy.engine import make_url
from app.config import settings


def verify_db():
    target = Path(os.environ["VOXORA_TEST_DB"]).resolve()
    cache = (Path.cwd().parent / "frontend/node_modules/.cache").resolve()
    effective = make_url(settings.database_url)
    if (
        target.parent.parent != cache
        or not target.parent.name.startswith("phase2-live-")
        or target.name != "isolated.sqlite"
        or effective.drivername != "sqlite"
        or not effective.database
        or Path(effective.database).resolve() != target
        or effective.query
        or settings.redis_url.strip()
        or settings.auto_create_tables
        or settings.trusted_proxies.strip()
        or settings.gemini_api_key.strip()
        or settings.llm_api_key.strip()
        or settings.twilio_account_sid.strip()
        or settings.twilio_auth_token.strip()
        or settings.twilio_from_number.strip()
        or settings.llm_fallback_to_rules
    ):
        raise RuntimeError("Isolated API settings did not pass verification")
    return target


target = verify_db()
mode = sys.argv[1]

if mode == "serve":
    from alembic import command
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    if target.exists():
        raise RuntimeError("Refusing to migrate a database that already exists")
    cfg = Config("alembic.ini")
    if cfg.get_main_option("sqlalchemy.url"):
        raise RuntimeError("Alembic has a separate database URL")
    heads = ScriptDirectory.from_config(cfg).get_heads()
    print("Verified fresh isolated SQLite target and disabled Redis", flush=True)
    try:
        command.upgrade(cfg, "head")
    except Exception:
        print("Existing Alembic migrations failed against isolated SQLite", flush=True)
        raise
    from alembic.migration import MigrationContext
    from app.db import engine

    with engine.connect() as connection:
        current = MigrationContext.configure(connection).get_current_heads()
        if set(current) != set(heads):
            raise RuntimeError("Migration heads do not match")
    print("Verified Alembic head " + ", ".join(current), flush=True)
    import uvicorn

    uvicorn.run("app.main:app", host="127.0.0.1", port=8012, access_log=False)
elif mode == "seed":
    from sqlalchemy import select
    from app.db import SessionLocal
    from app.models import Role, User
    from app.security import hash_password

    with SessionLocal() as db:
        owner = db.scalar(select(User).where(User.email == os.environ["VOXORA_TEST_OWNER"]))
        if not owner or owner.role != Role.owner.value or owner.business_id is None:
            raise RuntimeError("Designated test owner was not found")
        password_hash = hash_password(os.environ["VOXORA_TEST_PASSWORD"])
        db.add_all([
            User(email=os.environ["VOXORA_TEST_EMPLOYEE"], password_hash=password_hash,
                 role=Role.employee.value, business_id=owner.business_id),
            User(email=os.environ["VOXORA_TEST_ADMIN"], password_hash=password_hash,
                 role=Role.admin.value),
        ])
        db.commit()
else:
    raise RuntimeError("Unknown isolated API command")

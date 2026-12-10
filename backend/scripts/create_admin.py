"""Provision a platform administrator against the configured PostgreSQL database."""

import argparse
import sys

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session


class ProvisioningError(Exception):
    """Safe command error that can be shown to the operator."""


def configure_credentials(email: str, password: str) -> tuple[str, str]:
    from app.schemas import NewPassword

    try:
        address = TypeAdapter(EmailStr).validate_python(email.strip()).lower()
    except ValidationError:
        raise ProvisioningError("Set ADMIN_EMAIL to a valid email address.") from None
    if len(address) > 255:
        raise ProvisioningError("ADMIN_EMAIL must be at most 255 characters.")
    try:
        TypeAdapter(NewPassword).validate_python(password)
    except ValidationError:
        raise ProvisioningError("Set ADMIN_PASSWORD to a password of 10 to 128 characters.") from None
    if not password.strip():
        raise ProvisioningError("ADMIN_PASSWORD must contain a non-whitespace character.")
    return address, password


def matching_admin(db: Session, email: str, *, lock: bool = False):
    from app.models import Role, User

    query = select(User).where(func.lower(User.email) == email)
    matches = db.scalars(query.with_for_update() if lock else query).all()
    if any(user.role != Role.admin.value for user in matches):
        raise ProvisioningError("This email belongs to an existing non-administrator account.")
    if len(matches) > 1:
        raise ProvisioningError("Multiple accounts match ADMIN_EMAIL. Resolve the conflicting records first.")
    return matches[0] if matches else None


def create_admin(db: Session, email: str, password: str) -> bool:
    from app.models import Role, User
    from app.security import hash_password

    if matching_admin(db, email):
        return False
    created_id = db.scalar(
        insert(User)
        .values(email=email, password_hash=hash_password(password), role=Role.admin.value, business_id=None)
        .on_conflict_do_nothing(index_elements=[User.email])
        .returning(User.id)
    )
    if created_id is not None:
        return True
    if matching_admin(db, email):
        return False
    raise ProvisioningError("The email changed during provisioning. Run the command again.")


def reset_admin_password(db: Session, email: str, password: str) -> None:
    from app.models import RefreshSession, now
    from app.security import hash_password

    user = matching_admin(db, email, lock=True)
    if user is None:
        raise ProvisioningError("Platform administrator does not exist.")
    user.password_hash = hash_password(password)
    user.token_version += 1
    user.failed_logins = 0
    user.locked_until = None
    db.execute(
        update(RefreshSession)
        .where(RefreshSession.user_id == user.id, RefreshSession.revoked_at.is_(None))
        .values(revoked_at=now())
    )


def run(*, reset: bool = False) -> int:
    try:
        from app.config import settings

        email, password = configure_credentials(settings.admin_email, settings.admin_password.get_secret_value())
        if make_url(settings.database_url).get_backend_name() != "postgresql":
            raise ProvisioningError("DATABASE_URL must point to a PostgreSQL database.")
        from app.db import SessionLocal

        with SessionLocal.begin() as db:
            if reset:
                reset_admin_password(db, email, password)
                message = "Platform administrator password reset. Existing sessions were revoked."
            elif create_admin(db, email, password):
                message = "Platform administrator created successfully."
            else:
                message = "Platform administrator already exists. No changes were made."
    except ProvisioningError as error:
        print(error, file=sys.stderr)
        return 1
    except (SQLAlchemyError, ImportError, ValidationError):
        print("Administrator command failed. Check the backend configuration and PostgreSQL migrations.", file=sys.stderr)
        return 1

    print(message)
    return 0


def main(description: str | None, *, reset: bool = False) -> int:
    parser = argparse.ArgumentParser(description=description)
    args = sys.argv[1:]
    if args in (["-h"], ["--help"]):
        parser.print_help()
        return 0
    if args:
        parser.error("This command takes no arguments. Configure credentials in the backend environment.")
    return run(reset=reset)


if __name__ == "__main__":
    sys.exit(main(__doc__))

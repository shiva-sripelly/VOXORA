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
        raise ProvisioningError("Set ADMIN_PASSWORD to a password of 15 to 128 characters.") from None
    if len(password.strip()) < 15:
        raise ProvisioningError("ADMIN_PASSWORD must have at least 15 characters excluding surrounding whitespace.")
    if password.strip().casefold() in {address.casefold(), address.split("@", 1)[0].casefold()}:
        raise ProvisioningError("ADMIN_PASSWORD must differ from the administrator email and its username.")
    return address, password


def matching_admin(db: Session, email: str, *, lock: bool = False):
    from app.models import Admin, User

    query = select(Admin).where(Admin.email == email)
    admin = db.scalar(query.with_for_update() if lock else query)
    if admin is None and db.scalar(select(User.id).where(func.lower(func.trim(User.email)) == email).limit(1)):
        raise ProvisioningError("This email belongs to an existing non-administrator account.")
    return admin


def create_admin(db: Session, email: str, password: str) -> bool:
    from app.deps import audit
    from app.models import Admin
    from app.security import hash_password

    if matching_admin(db, email):
        return False
    created_id = db.scalar(
        insert(Admin)
        .values(email=email, password_hash=hash_password(password))
        .on_conflict_do_nothing(index_elements=[Admin.email])
        .returning(Admin.id)
    )
    if created_id is not None:
        audit(db, db.get(Admin, created_id), "admin.provisioned")
        return True
    if matching_admin(db, email):
        return False
    raise ProvisioningError("The email changed during provisioning. Run the command again.")


def reset_admin_password(db: Session, email: str, password: str) -> None:
    from app.deps import audit
    from app.models import AdminRefreshSession, now
    from app.security import hash_password

    admin = matching_admin(db, email, lock=True)
    if admin is None:
        raise ProvisioningError("Platform administrator does not exist.")
    admin.password_hash = hash_password(password)
    admin.token_version += 1
    admin.failed_logins = 0
    admin.locked_until = None
    db.execute(
        update(AdminRefreshSession)
        .where(AdminRefreshSession.admin_id == admin.id, AdminRefreshSession.revoked_at.is_(None))
        .values(revoked_at=now())
    )
    audit(db, admin, "admin.password_reset")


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

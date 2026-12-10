"""Explicitly rotate an existing platform administrator password."""

import sys

from .create_admin import main


if __name__ == "__main__":
    sys.exit(main(__doc__, reset=True))

from pathlib import Path
import os
from urllib.parse import urlsplit

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[3] / ".env", interpolate=False)


def production_mode() -> bool:
    return os.getenv("APP_ENV", "development").strip().lower() == "production"


def public_origin() -> str:
    origin = os.getenv("PICKMATE_PUBLIC_ORIGIN", "").strip().rstrip("/")
    parsed = urlsplit(origin)
    if (
        parsed.scheme != "https" or not parsed.hostname or parsed.path
        or parsed.query or parsed.fragment or parsed.username or parsed.password
        or origin != f"https://{parsed.netloc.lower()}"
    ):
        raise RuntimeError("PICKMATE_PUBLIC_ORIGIN must be the HTTPS origin of the website")
    return origin


def registration_open() -> bool:
    return os.getenv("PICKMATE_REGISTRATION_OPEN", "true").strip().lower() == "true"

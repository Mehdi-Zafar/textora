from collections.abc import Mapping
from dataclasses import dataclass
from ipaddress import ip_address
from re import fullmatch


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    log_level: str


class ConfigurationError(ValueError):
    def __init__(self, fields: list[str]) -> None:
        super().__init__("Invalid service configuration.")
        self.fields = fields


def load_settings(environment: Mapping[str, str]) -> Settings:
    host = environment.get("ANALYSIS_HOST", "127.0.0.1")
    port = environment.get("ANALYSIS_PORT", "8000")
    log_level = environment.get("TEXTORA_LOG_LEVEL", "info")
    invalid = []

    try:
        ip_address(host)
    except ValueError:
        invalid.append("ANALYSIS_HOST")

    if not fullmatch("[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        invalid.append("ANALYSIS_PORT")
    if log_level not in {"debug", "info", "warn", "error"}:
        invalid.append("TEXTORA_LOG_LEVEL")
    if invalid:
        raise ConfigurationError(invalid)

    return Settings(host, int(port), log_level)

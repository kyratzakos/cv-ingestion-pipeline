from __future__ import annotations

import logging
import re
from dataclasses import dataclass, replace
from typing import Any, Optional

from ingest.models import Rejected


@dataclass(frozen=True)
class Location:
    city: Optional[str]
    country: Optional[str]
    is_remote: bool
    lat: Optional[float]
    lon: Optional[float]


KNOWN_CITIES = {
    "athens": Location("Athens", "GR", False, 37.9838, 23.7275),
    "thessaloniki": Location("Thessaloniki", "GR", False, 40.6401, 22.9444),
    "berlin": Location("Berlin", "DE", False, 52.52, 13.405),
    "amsterdam": Location("Amsterdam", "NL", False, 52.3676, 4.9041),
    "lisbon": Location("Lisbon", "PT", False, 38.7223, -9.1393),
    "london": Location("London", "GB", False, 51.5072, -0.1276),
}


REMOTE_FIELD = re.compile(r"^\s*remote\s*\((?P<city>[^)]*)\)\s*$", re.IGNORECASE)
TRAILING_NOISE = r"(?:\s*(?:\((?:[a-z]\s*/\s*)+[a-z]\)|\[[^\]]*\]|!+|\burgent\b))*"
TITLE_REMOTE_MARKER = re.compile(
    r"[-\u2013\u2014|]\s*remote" + TRAILING_NOISE + r"\s*$|\(\s*100%\s*remote\s*\)",
    re.IGNORECASE,
)
TITLE_CITY_TAG = re.compile(r"\[([^\]]+)\]")

log = logging.getLogger(__name__)


def has_remote_marker(title: str) -> bool:
    return TITLE_REMOTE_MARKER.search(title) is not None


def known_city(name: Any) -> Optional[Location]:
    if not isinstance(name, str):
        return None
    return KNOWN_CITIES.get(name.strip().lower())


def parse_field(value: Any) -> Optional[Location]:
    if isinstance(value, dict):
        return known_city(value.get("city"))
    if isinstance(value, str):
        remote = REMOTE_FIELD.match(value)
        if remote:
            city = known_city(remote.group("city"))
            return replace(city, is_remote=True) if city else None
        return known_city(value.split(",")[0])
    return None


def title_city(title: str) -> Optional[Location]:
    for tag in TITLE_CITY_TAG.findall(title):
        city = known_city(tag)
        if city:
            return city
    return None


def normalize_location(value: Any, title: str, source_id: Any = None) -> Location:
    field_location = parse_field(value)
    tagged = title_city(title)
    remote = has_remote_marker(title)

    if field_location and tagged and tagged.city != field_location.city:
        log.warning(
            "location conflict source_id=%s field=%s title=%s; keeping field",
            source_id,
            field_location.city,
            tagged.city,
        )

    location = field_location or tagged
    if location is None:
        if not remote:
            raise Rejected("unrecognized location")
        return Location(None, None, True, None, None)
    return replace(location, is_remote=True) if remote else location

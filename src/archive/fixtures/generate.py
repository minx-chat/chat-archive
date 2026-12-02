"""Regenerate the independently authored format-v1 examples with Python 3."""

import hashlib
import json
from pathlib import Path
import struct
from zipfile import ZIP_STORED, ZipFile, ZipInfo
import zlib


HERE = Path(__file__).resolve().parent
TIMESTAMP = 1704067200000
LOCATOR = "https://assets.invalid/PRIVATE-LOCATOR"
MARKUP = f"![Map]({LOCATOR})"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def chunk(kind, content):
    return struct.pack(">I", len(content)) + kind + content + struct.pack(">I", zlib.crc32(kind + content))


def write_zip(name, entries):
    with ZipFile(HERE / name, "w", ZIP_STORED) as archive:
        for path, data in entries.items():
            member = ZipInfo(path, (2024, 1, 1, 0, 0, 0))
            member.create_system = 3
            member.external_attr = 0o100644 << 16
            archive.writestr(member, data)


def descriptor(data, name, mime):
    return {
        "name": name, "type": mime, "lastModified": TIMESTAMP,
        "bytes": len(data), "sha256": sha(data),
    }


def main():
    # One red RGB pixel; the first byte of the scanline is the filter type.
    pixel = (b"\x89PNG\r\n\x1a\n"
             + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
             + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00", level=0))
             + chunk(b"IEND", b""))
    media_path = "media/" + sha(pixel)
    original = b"\r\n".join(json_bytes(row) for row in [
        {"user_name": "Eli", "character_name": "Mara"},
        {"name": "Eli", "is_user": True, "mes": "I found the trail."},
        {"name": "Mara", "is_user": False, "mes": MARKUP,
         "swipe_id": 0, "swipes": [MARKUP, "PRIVATE-ALTERNATE"],
         "swipe_info": [{}, {"extra": {"image": "PRIVATE-MISSING.png"}}]},
        {"name": "Mara", "is_user": False, "is_system": True, "mes": "PRIVATE-HIDDEN"},
    ]) + b"\r\n"
    chat = {
        "title": "The ridge map", "source": "Synthetic contract fixture", "solo": True, "warnings": [],
        "turns": [
            {"id": "turn-1", "role": "user", "name": "Eli", "text": "I found the trail.", "photos": []},
            {"id": "turn-2", "role": "assistant", "name": "Mara", "text": MARKUP,
             "variants": [MARKUP, "PRIVATE-ALTERNATE"], "variant": 0, "photos": [
                 {"id": "ref-map", "label": "Map", "variant": 0, "kind": "image", "placement": "inline",
                  "start": 0, "end": len(MARKUP), "locator": LOCATOR},
                 {"id": "ref-gap", "label": "Missing map", "variant": 1, "kind": "image",
                  "placement": "attachment", "locator": "PRIVATE-MISSING.png"}]},
            {"id": "turn-3", "role": "assistant", "name": "Mara", "text": "PRIVATE-HIDDEN",
             "hidden": True, "photos": []},
        ],
    }
    file = descriptor(pixel, "PRIVATE-MAP.png", "image/png")
    archive = {
        "format": "chat-archive", "version": 1, "chat": chat,
        "originals": [{**descriptor(original, "PRIVATE-山.jsonl", "application/x-ndjson"), "path": "originals/o1"}],
        "placements": [
            {"id": "slot-manual", "turnId": "turn-1", "ordinal": 0, "file": file},
            {"id": "slot-map", "turnId": "turn-2", "refId": "ref-map", "variant": 0, "ordinal": 0, "file": file},
        ],
    }
    transfer_photo = {"sha256": sha(pixel), "bytes": len(pixel), "mime": "image/png"}
    transfer = {
        "format": "minx.chat/import", "version": 1,
        "character": {"name": "Mara", "age": 24, "persona": "Draws maps."},
        "thread": {"title": "The ridge map", "messages": [
            {"role": "user", "text": "I found the trail.", "photoIds": ["p1"]},
            {"role": "assistant", "text": "", "photoIds": ["p2"]},
        ]},
        "recap": "Eli and Mara met at the ridge.",
        "photos": [{"id": "p1", **transfer_photo}, {"id": "p2", **transfer_photo}],
    }
    portable = "portable-v1.chatarchive.zip"
    selected = "selected-v1.minx.zip"
    write_zip(portable, {"manifest.json": json_bytes(archive), "originals/o1": original, media_path: pixel})
    write_zip(selected, {"import.json": json_bytes(transfer), media_path: pixel})
    with (HERE / "SHA256SUMS").open("w", encoding="ascii", newline="\n") as stream:
        for name in (portable, selected):
            stream.write(f"{sha((HERE / name).read_bytes())}  {name}\n")


if __name__ == "__main__":
    main()

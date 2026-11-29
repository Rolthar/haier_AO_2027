"""Validate every file in shared/fixtures against the committed JSON Schema in shared/json-schema.

This is the check the Python (photo) side relies on. Run it from the repo root with:

    uv run --with jsonschema --with regex python shared/scripts/validate_fixtures.py

Schema patterns use ECMA-262 syntax such as \\p{L}, which Python's `re` cannot compile, so the
`pattern` keyword is checked with the `regex` module instead.
"""

import json
import sys
from pathlib import Path

import regex
from jsonschema import Draft202012Validator, validators
from jsonschema.exceptions import ValidationError

SHARED = Path(__file__).resolve().parent.parent
FIXTURES = SHARED / "fixtures"
SCHEMAS = SHARED / "json-schema"


def pattern(validator, value, instance, schema):
    if validator.is_type(instance, "string") and not regex.search(value, instance):
        yield ValidationError(f"{instance!r} does not match {value!r}")


Validator = validators.extend(Draft202012Validator, {"pattern": pattern})
# Checks schema structure only; the meta-schema's "regex" format would use `re`.
MetaValidator = Draft202012Validator(Draft202012Validator.META_SCHEMA)


def schema_for(fixture: Path) -> Path:
    rel = fixture.relative_to(FIXTURES)
    area = rel.parts[0]
    if area == "device-api":
        return SCHEMAS / "device-api" / f"{fixture.stem.split('--')[0]}.json"
    if area == "station-protocol":
        return SCHEMAS / rel
    if area == "game-api":
        return SCHEMAS / "game-api" / f"{fixture.stem.split('--')[0]}.json"
    if area == "tennis-contract":
        return SCHEMAS / "tennis-contract" / "tennis-message.json"
    raise ValueError(f"No schema mapping for {rel}")


def main() -> int:
    fixtures = sorted(FIXTURES.rglob("*.json"))
    failures = 0
    for fixture in fixtures:
        schema = json.loads(schema_for(fixture).read_text(encoding="utf-8"))
        MetaValidator.validate(schema)
        instance = json.loads(fixture.read_text(encoding="utf-8"))
        errors = list(Validator(schema).iter_errors(instance))
        for error in errors:
            print(f"FAIL {fixture.relative_to(SHARED)}: {error.message}")
        failures += bool(errors)
    print(f"{len(fixtures) - failures}/{len(fixtures)} fixtures valid")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

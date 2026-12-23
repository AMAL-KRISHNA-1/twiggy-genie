"""Pure safety checks used by the commerce and MCP layers."""

from __future__ import annotations

from decimal import Decimal
import re
from typing import Iterable
from html import escape

_DIET_ALLOWED = {
    "jain": {"veg"},
    "veg": {"veg"},
    "eggetarian": {"veg", "egg"},
    "nonveg": {"veg", "egg", "nonveg"},
}
_ALLERGEN_ALIASES = {"peanuts": "peanut", "tree nuts": "tree_nut", "milk": "dairy"}
_VALUE_CONFIRMATION_LIMIT = Decimal("2000")


def normalize_allergen(value: str) -> str:
    cleaned = "_".join(value.strip().lower().replace("-", " ").split())
    return _ALLERGEN_ALIASES.get(cleaned.replace("_", " "), cleaned)


def is_diet_compatible(diet: str, veg_type: str, jain_friendly: bool = False) -> bool:
    """Check the user's diet against a dish's dataset classification."""
    allowed_types = _DIET_ALLOWED.get(diet.strip().lower())
    dish_type = veg_type.strip().lower()
    return bool(allowed_types and dish_type in allowed_types and (diet.strip().lower() != "jain" or jain_friendly))


def contains_user_allergen(user_allergens: Iterable[str], dish_allergens: Iterable[str]) -> bool:
    """Return whether any normalized dish allergen matches the user profile."""
    blocked = {normalize_allergen(value) for value in user_allergens}
    present = {normalize_allergen(value) for value in dish_allergens}
    return bool(blocked & present)


def requires_high_value_confirmation(total: Decimal | int | float | str) -> bool:
    """The extra confirmation threshold is strictly greater than ₹2,000."""
    return Decimal(str(total)) > _VALUE_CONFIRMATION_LIMIT


def wrap_untrusted_text(text: str, source: str) -> str:
    """Mark restaurant or dish text as data and neutralize a closing-tag spoof."""
    safe_source = escape("".join(character for character in source if character.isalnum() or character in "_- ").strip() or "data", quote=True)
    safe_text = re.sub(r"</untrusted_data", "&lt;/untrusted_data", text, flags=re.IGNORECASE)
    return f'<untrusted_data source="{safe_source}">\n{safe_text}\n</untrusted_data>'

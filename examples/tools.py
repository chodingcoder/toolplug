# Try it: npx toolplug examples/tools.py
# Every top-level function becomes a tool. Type hints and the docstring tell the AI how to use it.
from datetime import date
from typing import Literal


def word_count(text: str) -> dict:
    """Count the words, lines and characters in a piece of text."""
    return {"words": len(text.split()), "lines": text.count("\n") + 1, "characters": len(text)}


def age(birthday: str, on: str = "") -> int:
    """How old someone is.

    Args:
        birthday: Date of birth, like 1990-05-17
        on: The day to count to (default: today)
    """
    b = date.fromisoformat(birthday)
    d = date.fromisoformat(on) if on else date.today()
    return d.year - b.year - ((d.month, d.day) < (b.month, b.day))


def convert_length(value: float, unit: Literal["cm", "inch"] = "cm") -> str:
    """Convert centimetres to inches, or inches to centimetres."""
    if unit == "cm":
        return f"{value} cm = {value / 2.54:.2f} inch"
    return f"{value} inch = {value * 2.54:.2f} cm"

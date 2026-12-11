from typing import Literal, Optional


def greet(name: str, excited: bool = False) -> str:
    """Greet someone.

    Args:
        name: Who to greet
        excited: Add an exclamation mark
    """
    print("this goes to stderr")
    return f"Hello, {name}{'!' if excited else '.'}"


def stats(numbers: list[float]) -> dict:
    """Mean and count of some numbers."""
    return {"count": len(numbers), "mean": sum(numbers) / len(numbers)}


def mode(kind: Literal["a", "b"], note: Optional[str] = None) -> str:
    """Pick a mode.

    :param kind: The mode
    """
    return kind + (note or "")


async def later(x: int) -> int:
    """Async works too."""
    return x * 2


def boom() -> None:
    """Always fails."""
    raise ValueError("bad input")


def _hidden():
    pass

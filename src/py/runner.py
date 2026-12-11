"""toolplug's Python side: loads a .py file and runs its functions on request.

Talks to toolplug over stdin/stdout, one JSON message per line:
  -> {"id": 1, "op": "list"}                      <- {"id": 1, "tools": [...]}
  -> {"id": 2, "op": "call", "name": "...", "args": {...}}   <- {"id": 2, "result": "..."} or {"id": 2, "error": "..."}
Anything the user's code prints goes to stderr, so it can never break the messages.
"""
import asyncio
import importlib.util
import inspect
import json
import os
import re
import sys
import traceback
import typing

PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr  # print() in the user's code goes to stderr


def send(message):
    PROTOCOL_OUT.write(json.dumps(message, ensure_ascii=False, default=str) + "\n")
    PROTOCOL_OUT.flush()


def json_type(annotation):
    """Map a Python annotation to a JSON Schema fragment. Returns (schema, optional)."""
    if annotation is inspect.Parameter.empty or annotation is typing.Any:
        return {}, False
    if isinstance(annotation, str):
        mapping = {"str": "string", "int": "integer", "float": "number", "bool": "boolean", "list": "array", "dict": "object"}
        base = annotation.replace(" ", "").split("|")
        optional = "None" in base
        base = [b for b in base if b != "None"]
        if len(base) == 1 and base[0] in mapping:
            return {"type": mapping[base[0]]}, optional
        return {}, optional
    origin = typing.get_origin(annotation)
    args = typing.get_args(annotation)
    if origin is typing.Union or (origin is not None and getattr(origin, "__name__", "") == "UnionType") or type(annotation).__name__ == "UnionType":
        rest = [a for a in args if a is not type(None)]
        optional = len(rest) != len(args)
        if len(rest) == 1:
            schema, _ = json_type(rest[0])
            return schema, optional
        return {}, optional
    if origin is typing.Literal:
        values = list(args)
        if all(isinstance(v, str) for v in values):
            return {"type": "string", "enum": values}, False
        if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values):
            return {"type": "number", "enum": values}, False
        return {"enum": values}, False
    if origin in (list, tuple, set, frozenset) or annotation in (list, tuple, set, frozenset):
        schema = {"type": "array"}
        if args:
            inner, _ = json_type(args[0])
            if inner.get("type") in ("string", "integer", "number", "boolean"):
                schema["items"] = {"type": inner["type"]}
        return schema, False
    if origin is dict or annotation is dict:
        return {"type": "object"}, False
    simple = {str: "string", int: "integer", float: "number", bool: "boolean"}
    if annotation in simple:
        return {"type": simple[annotation]}, False
    return {}, False


def doc_params(doc):
    """Parameter descriptions from a Google-style "Args:" section or ":param x:" lines."""
    found = {}
    if not doc:
        return found
    for m in re.finditer(r":param\s+(?:\w+\s+)?(\w+):\s*(.+)", doc):
        found[m.group(1)] = m.group(2).strip()
    section = re.search(r"^\s*(?:Args|Arguments|Parameters|Params):\s*\n((?:[ \t]+.+\n?|\s*\n)+)", doc, re.M)
    if section:
        current = None
        for line in section.group(1).splitlines():
            m = re.match(r"\s+(\*{0,2}\w+)\s*(?:\(([^)]*)\))?\s*:\s*(.*)", line)
            if m and len(line) - len(line.lstrip()) <= 8:
                current = m.group(1).lstrip("*")
                found[current] = m.group(3).strip()
            elif current and line.strip():
                found[current] = (found[current] + " " + line.strip()).strip()
    return found


def summary(doc):
    if not doc:
        return ""
    text = inspect.cleandoc(doc)
    cut = re.split(r"^\s*(?:Args|Arguments|Parameters|Params|Returns|Raises|Example|Examples):\s*$|^\s*:param", text, maxsplit=1, flags=re.M)[0]
    return cut.strip()


def describe(name, fn):
    sig = inspect.signature(fn)
    try:
        hints = typing.get_type_hints(fn)
    except Exception:
        hints = {}
    doc = inspect.getdoc(fn) or ""
    pdocs = doc_params(doc)
    properties = {}
    required = []
    for p in sig.parameters.values():
        if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
            continue
        schema, optional = json_type(hints.get(p.name, p.annotation))
        if "type" not in schema and "enum" not in schema:
            if p.default is not inspect.Parameter.empty and p.default is not None:
                t = {str: "string", int: "integer", float: "number", bool: "boolean", list: "array", dict: "object"}.get(type(p.default))
                schema["type"] = t or "string"
            else:
                schema["type"] = "string"
        if p.default is not inspect.Parameter.empty:
            if isinstance(p.default, (str, int, float, bool)):
                schema["default"] = p.default
        elif not optional:
            required.append(p.name)
        if p.name in pdocs:
            schema["description"] = pdocs[p.name]
        properties[p.name] = schema
    input_schema = {"type": "object", "properties": properties}
    if required:
        input_schema["required"] = required
    return {"name": name, "description": summary(doc), "inputSchema": input_schema}


def coerce(value, annotation):
    schema, _ = json_type(annotation)
    t = schema.get("type")
    try:
        if t == "integer" and isinstance(value, str):
            return int(value)
        if t == "number" and isinstance(value, str):
            return float(value)
        if t == "boolean" and isinstance(value, str):
            return value.lower() in ("true", "yes", "1")
        if t in ("array", "object") and isinstance(value, str):
            return json.loads(value)
    except Exception:
        pass
    return value


def to_text(value):
    if value is None:
        return "Done."
    if isinstance(value, str):
        return value
    if isinstance(value, bytes):
        return "<%d bytes>" % len(value)
    try:
        return json.dumps(value, ensure_ascii=False, indent=2, default=str)
    except Exception:
        return str(value)


def load(path):
    folder = os.path.dirname(os.path.abspath(path))
    if folder not in sys.path:
        sys.path.insert(0, folder)
    spec = importlib.util.spec_from_file_location("toolplug_user_module", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules["toolplug_user_module"] = module
    spec.loader.exec_module(module)
    tools = {}
    exported = getattr(module, "__all__", None)
    for name, obj in vars(module).items():
        if name.startswith("_") or not inspect.isfunction(obj):
            continue
        if exported is not None and name not in exported:
            continue
        if exported is None and getattr(obj, "__module__", None) != module.__name__:
            continue  # imported from elsewhere
        tools[name] = obj
    return tools


def main():
    path = sys.argv[1]
    try:
        tools = load(path)
    except BaseException:
        send({"ready": False, "error": traceback.format_exc(limit=6)})
        return 1
    send({"ready": True, "python": sys.version.split()[0], "executable": sys.executable})
    loop = asyncio.new_event_loop()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        mid = msg.get("id")
        op = msg.get("op")
        if op == "list":
            listed = []
            for name, fn in tools.items():
                try:
                    listed.append(describe(name, fn))
                except Exception as e:
                    sys.stderr.write("toolplug: skipped %s: %s\n" % (name, e))
            send({"id": mid, "tools": listed})
        elif op == "call":
            fn = tools.get(msg.get("name"))
            if fn is None:
                send({"id": mid, "error": "Unknown tool: %s" % msg.get("name")})
                continue
            args = msg.get("args") or {}
            try:
                sig = inspect.signature(fn)
                try:
                    hints = typing.get_type_hints(fn)
                except Exception:
                    hints = {}
                kwargs = {}
                for p in sig.parameters.values():
                    if p.name in args:
                        kwargs[p.name] = coerce(args[p.name], hints.get(p.name, p.annotation))
                result = fn(**kwargs)
                if inspect.isawaitable(result):
                    result = loop.run_until_complete(result)
                send({"id": mid, "result": to_text(result)})
            except BaseException as e:
                if isinstance(e, (KeyboardInterrupt, SystemExit)):
                    raise
                send({"id": mid, "error": "%s: %s" % (type(e).__name__, e)})
        elif op == "ping":
            send({"id": mid, "pong": True})
    return 0


if __name__ == "__main__":
    sys.exit(main())

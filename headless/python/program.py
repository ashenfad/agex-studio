"""The Hub's Python: runs agents' scripts, each in a worker process of its own.

The Hub (`program.mjs`) starts one of these and talks to it over stdin and
stdout. A message is a length (4 bytes, big-endian), a JSON header, and as many
raw bytes as the header's `n` says. Every message has its call's `id`.

    Hub to here:  run, stop, answer        here to the Hub:  ask, done

A script's files, cache and database stay in the Hub. What it opens or queries is an
`ask`, and it waits for the `answer`. A call has one of those at a time.

multiprocessing imports this file again in each worker, so nothing happens here
until `main`.
"""

import ctypes
import datetime
import errno
import io
import json
import os
import posixpath
import queue
import signal
import struct
import sys
import threading
import time
import traceback
from collections.abc import MutableMapping

ROOT = "/workspace"
# The most bytes a value in the cache has. Each one is kept in the history.
MOST_CACHED = 32 * 1024**2
# How long a stopped script has before its worker is killed.
GRACE = 0.3


class Pipe:
    """The Hub's end. Anything else that prints goes to the Hub's log."""

    def __init__(self):
        self.source = os.fdopen(os.dup(0), "rb")
        self.sink = os.fdopen(os.dup(1), "wb")
        self.lock = threading.Lock()
        with open(os.devnull, "rb") as nothing:
            os.dup2(nothing.fileno(), 0)
        os.dup2(2, 1)

    def send(self, head, *parts):
        head = json.dumps({**head, "n": sum(map(len, parts))}).encode()
        with self.lock:
            self.sink.write(struct.pack(">I", len(head)))
            for part in (head, *parts):
                self.sink.write(part)
            self.sink.flush()

    def receive(self):
        """The next message, or None once the Hub is gone."""
        size = self.source.read(4)
        if len(size) < 4:
            return None
        head = json.loads(self.source.read(struct.unpack(">I", size)[0]))
        return head, self.source.read(head["n"])


def to_hub(value):
    """A SQL parameter as JSON. SQLite has numbers, text, blobs and null."""
    if hasattr(value, "item") and not isinstance(value, (bytes, str)):
        value = value.item()  # numpy's
    if value is None or type(value).__name__ in ("NaTType", "NAType"):  # pandas'
        return None
    if isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        return value if abs(value) < 2**53 else {"int": str(value)}
    if isinstance(value, float):
        if value != value:
            return None
        return value if abs(value) != float("inf") else {"float": "Infinity" if value > 0 else "-Infinity"}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"blob": bytes(value).hex()}
    if isinstance(value, datetime.datetime):
        return value.isoformat(" ")
    if isinstance(value, datetime.date):
        return value.isoformat()
    raise TypeError(f"db can't store a {type(value).__name__}: pass a number, text, bytes, a date or None")


def from_hub(value):
    if not isinstance(value, dict):
        return value
    ((kind, text),) = value.items()
    return {"int": int, "float": float, "blob": bytes.fromhex}[kind](text)


def statement(sql, params=None):
    if not isinstance(sql, str):
        raise TypeError(f"db takes SQL as text, not a {type(sql).__name__}")
    if params is None:
        return [sql, None]
    if isinstance(params, dict):
        return [sql, {str(name): to_hub(value) for name, value in params.items()}]
    if isinstance(params, (str, bytes)):
        raise TypeError("db takes params as a list: [value]")
    return [sql, [to_hub(value) for value in params]]


class Db:
    """`from host import db`: the app's database, as `run_ts` has it."""

    def __init__(self, ask):
        self._ask = ask

    def _rows(self, result):
        return [{name: from_hub(value) for name, value in row.items()} for row in result]

    def query(self, sql, params=None):
        """The rows one statement gives, as dicts."""
        return self._rows(self._ask("db.query", *statement(sql, params)))

    def transaction(self, statements):
        """Run `[sql, params]` pairs together, all or none: each one's rows."""
        given = [statement(one) if isinstance(one, str) else statement(*one) for one in statements]
        return [self._rows(result) for result in self._ask("db.transaction", given)]

    def tables(self):
        """The app's tables, each with its SQL."""
        return self._rows(self._ask("db.tables"))


# numpy's names for the typed arrays JavaScript has. Its Uint8Array is bytes.
ARRAYS = ("i1", "i2", "u2", "i4", "u4", "i8", "u8", "f4", "f8")
# On what only Python reads back: what it was.
MARK = "$python"


def pack(value, parts, where="it"):
    """A cache value as `values.mjs` has it. Its bytes go to `parts`."""
    import numpy as np
    import pandas as pd

    def kept(kind, **more):
        return pack_dict({MARK: kind, **more})

    def pack_dict(items):
        return {"o": [[name, pack(one, parts, f"{where}[{name!r}]")] for name, one in items.items()]}

    if isinstance(value, np.generic) and value.dtype.kind in "biufSU":
        value = value.item()
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        return int(value) if abs(value) < 2**53 else {"i": str(int(value))}
    if isinstance(value, float):
        return value if abs(value) < float("inf") else {"f": "NaN" if value != value else "Infinity" if value > 0 else "-Infinity"}
    if isinstance(value, (bytes, bytearray, memoryview)):
        parts.append(bytes(value))
        return {"b": len(parts[-1])}
    if isinstance(value, (list, tuple)):
        return [pack(one, parts, f"{where}[{at}]") for at, one in enumerate(value)]
    if isinstance(value, dict):
        if MARK not in value and all(isinstance(name, str) for name in value):
            return pack_dict(value)
        return {"m": [[pack(name, parts, f"a key of {where}"), pack(one, parts, f"{where}[{name!r}]")] for name, one in value.items()]}
    if isinstance(value, (set, frozenset)):
        return {"s": [pack(one, parts, f"in {where}") for one in value]}
    if value is pd.NaT or value is pd.NA:
        return None
    if isinstance(value, datetime.datetime) and not getattr(value, "nanosecond", 0):
        at = value.timestamp() * 1000 if value.tzinfo else 0.5
        return {"d": int(at)} if at.is_integer() else kept("datetime", text=value.isoformat())
    if isinstance(value, datetime.date) and not isinstance(value, datetime.datetime):
        return kept("date", text=value.isoformat())
    if isinstance(value, np.ndarray):
        kind = value.dtype.str[1:]
        if value.ndim == 1 and kind in ARRAYS:
            parts.append(value.astype("<" + kind).tobytes())
            return {"a": [kind, len(value)]}
        if not value.dtype.hasobject:
            file = io.BytesIO()
            np.save(file, value, allow_pickle=False)
            return kept("ndarray", npy=file.getvalue())
    if isinstance(value, (pd.DataFrame, pd.Series)):
        import pyarrow as pa
        import pyarrow.parquet as pq

        frame = isinstance(value, pd.DataFrame)
        file = pa.BufferOutputStream()
        try:
            pq.write_table(pa.Table.from_pandas(value if frame else value.to_frame("value")), file)
        except (ValueError, TypeError, NotImplementedError) as error:
            raise TypeError(f"the cache keeps a table as Parquet, which can't hold {where}: {error}") from None
        parquet = file.getvalue().to_pybytes()
        return kept("DataFrame", parquet=parquet) if frame else kept("Series", parquet=parquet, name=value.name)
    raise TypeError(
        f"the cache can't keep a {type(value).__name__} ({where} is one). It keeps numbers, text, bytes, dates, lists, dicts, sets, numpy arrays, DataFrames and Series"
    )


def unpack(value, body):
    """What `pack` and `values.mjs` packed. `body` is read as it comes up."""
    import numpy as np
    import pandas as pd

    def key(one):
        # A tuple comes as a list, which can't be a key.
        return tuple(map(key, one)) if isinstance(one, list) else frozenset(one) if isinstance(one, set) else one

    def read(value):
        if isinstance(value, list):
            return [read(one) for one in value]
        if not isinstance(value, dict):
            return value
        ((kind, held),) = value.items()
        if kind == "o":
            items = {name: read(one) for name, one in held}
            return marked(items) if isinstance(items.get(MARK), str) else items
        if kind == "m":
            return {key(read(name)): read(one) for name, one in held}
        if kind == "s":
            return {key(read(one)) for one in held}
        if kind == "d":
            return datetime.datetime.fromtimestamp(0, datetime.timezone.utc) + datetime.timedelta(milliseconds=held)
        if kind == "b":
            return body.read(held)
        if kind == "a":
            dtype = np.dtype("<" + held[0])
            return np.frombuffer(body.read(held[1] * dtype.itemsize), dtype).copy()
        return {"i": int, "f": float}[kind](held)

    def marked(items):
        match items:
            case {"$python": "datetime", "text": str(text)}:
                return datetime.datetime.fromisoformat(text)
            case {"$python": "date", "text": str(text)}:
                return datetime.date.fromisoformat(text)
            case {"$python": "ndarray", "npy": bytes(npy)}:
                return np.load(io.BytesIO(npy), allow_pickle=False)
            case {"$python": "DataFrame", "parquet": bytes(parquet)}:
                return table(parquet)
            case {"$python": "Series", "parquet": bytes(parquet)}:
                return table(parquet)["value"].rename(key(items.get("name")))
        return items

    def table(parquet):
        import pyarrow.parquet as pq

        return pq.read_table(io.BytesIO(parquet)).to_pandas()

    return read(value)


class HubCache(MutableMapping):
    """The session's cache, which `run_ts` and apps have too, as nontainer
    asks for it: with its own names for the keys."""

    def __init__(self, ask, prefix):
        self._ask = ask
        self._prefix = prefix

    def __getitem__(self, name):
        head, body = self._ask("cache.get", name.removeprefix(self._prefix), whole=True)
        if "value" not in head:
            raise KeyError(name.removeprefix(self._prefix))
        return unpack(head["value"], io.BytesIO(body))

    def __setitem__(self, name, value):
        parts = []
        try:
            tree = pack(value, parts)
        except RecursionError:
            raise ValueError("the cache can't keep a value that holds itself, or one this deep") from None
        size = len(json.dumps(tree)) + sum(map(len, parts))
        if size > MOST_CACHED:
            raise ValueError(
                f"this is {size / 1024**2:.0f} MB, and a value in the cache has at most {MOST_CACHED // 1024**2} MB, since the history keeps it. Write it to a file under /tmp, or cache less of it"
            )
        self._ask("cache.set", name.removeprefix(self._prefix), tree, body=b"".join(parts))

    def __delitem__(self, name):
        if not self._ask("cache.delete", name.removeprefix(self._prefix)):
            raise KeyError(name.removeprefix(self._prefix))

    def __contains__(self, name):
        return self._ask("cache.has", name.removeprefix(self._prefix))

    def __iter__(self):
        return iter([self._prefix + name for name in self._ask("cache.keys")])

    def __len__(self):
        return len(self._ask("cache.keys"))


class HubFiles:
    """A session's files, as monkeyfs asks for them."""

    def __init__(self, ask, cwd):
        self._ask = ask
        self._cwd = cwd
        # Readers come back for parts of the same file.
        self._last = (None, b"")

    def _change(self, name, *args, body=b""):
        self._last = (None, b"")
        self._ask(name, *args, body=body)

    def resolve_path(self, path):
        return posixpath.normpath(posixpath.join(self._cwd, os.fspath(path)))

    realpath = resolve_path

    def getcwd(self):
        return self._cwd

    def chdir(self, path):
        at = self.resolve_path(path)
        if not self.isdir(at):
            code = errno.ENOTDIR if self.exists(at) else errno.ENOENT
            raise OSError(code, os.strerror(code), path)
        self._cwd = at

    def stat(self, path):
        from monkeyfs import FileMetadata

        found = self._ask("fs.stat", self.resolve_path(path))
        return FileMetadata(size=found["size"], created_at=found["createdAt"], modified_at=found["modifiedAt"], is_dir=found["isDir"])

    def getsize(self, path):
        return self.stat(path).size

    def exists(self, path):
        return self._ask("fs.exists", self.resolve_path(path))

    lexists = exists

    def isfile(self, path):
        return self._ask("fs.isFile", self.resolve_path(path))

    def isdir(self, path):
        return self._ask("fs.isDir", self.resolve_path(path))

    def islink(self, path):
        return False

    def access(self, path, mode):
        return self.exists(path)

    def list(self, path=".", recursive=False):
        return self._ask("fs.list", self.resolve_path(path), {"recursive": recursive})

    def read(self, path, offset=0, size=-1):
        at = self.resolve_path(path)
        if self._last[0] != at:
            self._last = (at, self._ask("fs.read", at))
        data = self._last[1]
        return data[offset:] if size < 0 else data[offset : offset + size]

    def write(self, path, content, mode="w"):
        self._change("fs.write", self.resolve_path(path), "a" if "a" in mode else "w", body=content.encode() if isinstance(content, str) else bytes(content))

    def remove(self, path):
        self._change("fs.remove", self.resolve_path(path))

    def rmdir(self, path):
        self._change("fs.rmdir", self.resolve_path(path))

    def mkdir(self, path, parents=False, exist_ok=False):
        self._change("fs.mkdir", self.resolve_path(path), {"parents": parents, "existOk": exist_ok})

    def makedirs(self, path, exist_ok=True):
        self.mkdir(path, parents=True, exist_ok=exist_ok)

    def rename(self, src, dst):
        self._change("fs.rename", self.resolve_path(src), self.resolve_path(dst))

    replace = rename


def held(pid):
    """The bytes a process holds, or 0."""
    try:
        if sys.platform == "darwin":
            # Its footprint, as Activity Monitor has it. What's compressed counts.
            usage = (ctypes.c_uint64 * 32)()
            ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage(pid, 0, usage)
            return usage[9]
        with open(f"/proc/{pid}/status") as status:
            sizes = dict(line.split(":", 1) for line in status)
        return sum(int(sizes.get(name, "0 kB").split()[0]) for name in ("RssAnon", "RssShmem", "VmSwap")) * 1024
    except OSError:
        return 0


class Call:
    """One script."""

    def __init__(self, program, head, body):
        self.program = program
        self.head = head
        self.code = body[: head["code"]].decode("utf-8-sig", "replace")
        self.stdin = body[head["code"] :].decode("utf-8", "replace")
        self.answers = queue.SimpleQueue()
        self.stopped = threading.Event()
        self.over = threading.Event()
        self.executor = None
        self.outgrown = False

    def ask(self, name, *args, body=b"", whole=False):
        if self.stopped.is_set():
            raise InterruptedError("stopped")
        self.program.pipe.send({"t": "ask", "id": self.head["id"], "ask": name, "args": args}, body)
        head, data = self.answers.get()
        if "error" not in head:
            if whole:
                return head, data
            return data if head.get("raw") else head.get("value")
        code = getattr(errno, head.get("code") or "", None)
        if code is not None:
            raise OSError(code, os.strerror(code), args[0])
        raise (OSError if name.startswith("fs.") else RuntimeError)(head["error"])

    def stop(self):
        self.stopped.set()
        # What it's waiting for doesn't matter now.
        self.answers.put(({"error": "stopped"}, b""))

        def insist():
            # Again until it's over: its worker may be starting.
            while not self.over.wait(0.05):
                if self.executor:
                    self.executor.interrupt(grace=GRACE)

        threading.Thread(target=insist, daemon=True).start()

    def look(self, limit):
        """End it if its worker holds more than `limit` bytes."""
        worker = getattr(getattr(self.executor, "_sandbox", None), "_process", None)
        if worker is not None and worker.pid and held(worker.pid) > limit:
            self.outgrown = True
            worker.kill()

    def run(self):
        out, err, done = "", "", {}
        try:
            out, err, done = self.program.execute(self)
        except Exception:
            traceback.print_exc()
            done = {"exit": 1, "error": "it couldn't be run: " + traceback.format_exc(limit=0).strip().splitlines()[-1]}
        finally:
            self.over.set()
            del self.program.calls[self.head["id"]]
        out, err = out.encode("utf-8", "replace"), err.encode("utf-8", "replace")
        self.program.pipe.send({"t": "done", "id": self.head["id"], **done, "out": len(out)}, out, err)


class Program:
    def __init__(self, timeout, memory):
        from nontainer import presets

        self.modules = [presets.dataframes(), presets.plotting()]
        self.timeout = timeout
        self.memory = memory
        self.calls = {}
        # matplotlib draws one figure at a time.
        self.drawing = threading.Lock()
        self.pipe = Pipe()

    def execute(self, call):
        from nontainer import PythonConfig, ui
        from nontainer.adapters.render import artifacts_note
        from nontainer.executor import LocalExecutor
        from nontainer.planes import CACHE_PREFIX
        from nontainer.protocol import ExecutionContext

        head = call.head
        fs = HubFiles(call.ask, head["cwd"])
        executor = LocalExecutor()
        config = PythonConfig(
            modules=self.modules,
            isolation="process",
            preload_grants=True,
            timeout=self.timeout,
            host_objects={"db": Db(call.ask)} if head["db"] else {},
        )
        executor.open(ExecutionContext(fs=fs, kv=HubCache(call.ask, CACHE_PREFIX), commands={}, python_config=config, cache_enabled=head["cache"], max_observation=32_000, root=ROOT))
        call.executor = executor
        try:
            result = executor.exec_python(
                call.code,
                inputs={"__name__": "__main__", "ui": {}, **({"__file__": head["file"]} if head["file"] else {})},
                stdin=call.stdin,
                argv=head["argv"],
                echo="last" if head["tool"] else "none",
                keep=("ui",),
                whole_output=not head["tool"],
            )
        finally:
            executor.close()
        notes = ""
        if result.error is None and "ui" in result.namespace:
            with self.drawing:
                artifacts, problems = ui.materialize_ui(fs, result.namespace["ui"], root=ROOT)
            notes = "\n".join([artifacts_note(artifacts).strip(), *(f"[ui note: {one}]" for one in problems)]).strip()
        error = result.error or ""
        if call.outgrown:
            error = f"used more than {self.memory / 1024**3:g} GB of memory, so it was stopped"
        return result.stdout, result.stderr, {"exit": 1 if error else result.exit_code or 0, "error": error, "notes": notes, "cut": result.truncated}

    def watch(self):
        while True:
            time.sleep(1)
            for call in list(self.calls.values()):
                call.look(self.memory)

    def serve(self):
        threading.Thread(target=self.watch, daemon=True).start()
        while message := self.pipe.receive():
            head, body = message
            if head["t"] == "run":
                call = self.calls[head["id"]] = Call(self, head, body)
                threading.Thread(target=call.run, daemon=True).start()
            elif call := self.calls.get(head["id"]):
                if head["t"] == "stop":
                    call.stop()
                else:
                    call.answers.put((head, body))


def main():
    options = json.loads(sys.argv[1])
    try:
        Program(**options).serve()
    finally:
        # The Hub is gone, or this can't start: its workers go too. The Hub
        # starts it as the leader of a group.
        if os.getpgrp() == os.getpid():
            sys.stderr.flush()
            os.killpg(0, signal.SIGKILL)


if __name__ == "__main__":
    main()

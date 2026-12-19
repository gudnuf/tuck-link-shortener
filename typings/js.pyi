# The Pyodide `js` module exists only inside the Worker. This stub declares
# only what src/ and the workers package's annotations use.
from typing import Any

class URL:
    hostname: str
    pathname: str
    port: str
    protocol: str
    # Pyodide calls a JS constructor through `.new`; it throws on a bad URL.
    @staticmethod
    def new(url: str, /) -> URL: ...

class AbortSignal:
    @staticmethod
    def timeout(ms: float, /) -> AbortSignal: ...

class Request: ...

# Bindings differ per Worker; entry.Default declares its own.
Env = Any

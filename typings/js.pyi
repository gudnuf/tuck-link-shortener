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

# Bindings differ per Worker; entry.Default declares its own.
Env = Any

# WebCrypto PBKDF2 (src/notes.py): Pyodide's hashlib has no pbkdf2_hmac.
class _SubtleCrypto:
    async def importKey(self, format: str, keyData: Any, algorithm: str,
                        extractable: bool, keyUsages: Any, /) -> Any: ...
    async def deriveBits(self, algorithm: Any, baseKey: Any, length: int, /) -> Any: ...

class _Crypto:
    subtle: _SubtleCrypto

crypto: _Crypto

class Object:
    @staticmethod
    def fromEntries(entries: Any, /) -> Any: ...

class Uint8Array:
    @staticmethod
    def new(buffer: Any, /) -> Uint8Array: ...
    def to_py(self) -> memoryview: ...

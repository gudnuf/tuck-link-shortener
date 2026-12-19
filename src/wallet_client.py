"""HTTP client for the private wallet service (contract/wallet.v1.schema.json).

Each call returns a validated OrderResult (2xx) or ErrorResponse (non-2xx), or
None when the answer is unclear: a timeout, a network error, or a body that
breaks the contract. The order state machine treats None as `uncertain`,
never as paid. Tokens and the bearer secret are never logged.
"""

from __future__ import annotations

import json
from typing import Any

from js import AbortSignal
from workers import fetch

from orders import WALLET_TIMEOUT_S
from wallet_contract.wallet_validate import validate


class WalletClient:
    def __init__(self, base_url: str, secret: str, bot_secret: str = "") -> None:
        self.base_url = base_url.rstrip("/")
        self.secret = secret
        # Paid-mode setting carried with the client: the bot's bearer secret.
        self.bot_secret = bot_secret

    async def settle(self, request: dict[str, Any]) -> dict[str, Any] | None:
        return await self._call("POST", "/v1/settle", json.dumps(request))

    async def order(self, order_id: str) -> dict[str, Any] | None:
        return await self._call("GET", f"/v1/orders/{order_id}")

    async def change(self, order_id: str) -> dict[str, Any] | None:
        path = f"/v1/orders/{order_id}/change"
        return await self._call("GET", path, shape="ChangeClaim")

    async def _call(self, method: str, path: str, body: str | None = None,
                    shape: str = "OrderResult") -> dict[str, Any] | None:
        headers = {"authorization": f"Bearer {self.secret}"}
        signal = AbortSignal.timeout(WALLET_TIMEOUT_S * 1000)
        options: dict[str, Any] = {"method": method, "headers": headers,
                                   "signal": signal}
        if body is not None:
            headers["content-type"] = "application/json"
            options["body"] = body
        try:
            response = await fetch(self.base_url + path, **options)
            payload = json.loads(await response.text())
            return validate(shape if response.ok else "ErrorResponse", payload)
        except Exception:
            # Unreachable, aborted, not JSON or off-contract: all mean "no
            # clear answer", which must never read as paid or as refused.
            return None

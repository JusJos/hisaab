"""A passkey in software, for tests: what the phone's secure chip does when the browser asks it to make or use a
passkey. It speaks the browser's side of WebAuthn (the JSON a page sends to the server), built by hand from the
spec so the tests check the server against the format, not against the library the server uses.

https://www.w3.org/TR/webauthn-3/#sctn-attestation (authenticator data, "none" attestation, COSE keys)
"""
from __future__ import annotations

import base64
import hashlib
import json
import os

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

ORIGIN = "http://localhost:8000"
UP, UV, BE, BS, AT = 0x01, 0x04, 0x08, 0x10, 0x40  # authenticator data flags


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class Passkey:
    """One passkey: a P-256 key pair, a credential id and a signature counter."""

    def __init__(self, counts: bool = True, synced: bool = False):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.id = os.urandom(16)
        self.counter = 0
        self.counts = counts  # a synced passkey (iCloud Keychain) always reports 0
        self.synced = synced
        self.user_handle = b""
        self.rp_id = ""

    def _cose(self) -> bytes:
        nums = self.key.public_key().public_numbers()
        return cbor2.dumps({1: 2, 3: -7, -1: 1, -2: nums.x.to_bytes(32, "big"), -3: nums.y.to_bytes(32, "big")})

    def _flags(self, uv: bool) -> int:
        return UP | (UV if uv else 0) | (BE | BS if self.synced else 0)

    def create(self, options: dict, origin: str = ORIGIN, uv: bool = True, rp_id: str | None = None) -> dict:
        """navigator.credentials.create(options), as the JSON the app sends to the server."""
        self.rp_id = rp_id or options["rp"]["id"]
        self.user_handle = unb64(options["user"]["id"])
        client_data = json.dumps({"type": "webauthn.create", "challenge": options["challenge"], "origin": origin,
                                  "crossOrigin": False}).encode()
        attested = bytes(16) + len(self.id).to_bytes(2, "big") + self.id + self._cose()  # zero AAGUID: "none"
        auth_data = (hashlib.sha256(self.rp_id.encode()).digest() + bytes([self._flags(uv) | AT])
                     + self.counter.to_bytes(4, "big") + attested)
        attestation = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "authenticatorAttachment": "platform",
                "response": {"clientDataJSON": b64(client_data), "attestationObject": b64(attestation),
                             "transports": ["internal", "hybrid"]},
                "clientExtensionResults": {}}

    def get(self, options: dict, origin: str = ORIGIN, uv: bool = True, counter: int | None = None) -> dict:
        """navigator.credentials.get(options): signs the challenge."""
        if counter is not None:
            self.counter = counter
        elif self.counts:
            self.counter += 1
        client_data = json.dumps({"type": "webauthn.get", "challenge": options["challenge"], "origin": origin,
                                  "crossOrigin": False}).encode()
        auth_data = (hashlib.sha256(self.rp_id.encode()).digest() + bytes([self._flags(uv)])
                     + self.counter.to_bytes(4, "big"))
        signature = self.key.sign(auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "authenticatorAttachment": "platform",
                "response": {"clientDataJSON": b64(client_data), "authenticatorData": b64(auth_data),
                             "signature": b64(signature), "userHandle": b64(self.user_handle)},
                "clientExtensionResults": {}}

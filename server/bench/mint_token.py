#!/usr/bin/env python3
"""Mint a Clerk-shaped RS256 bearer token for a seeded bench user.

    python3 bench/mint_token.py bench-key.pem u0001

Signs with the openssl CLI so the benchmark needs no Python packages. The claims match
what the API validates: issuer, audience, expiry, session, app origin and the Sapphire ID.
"""

import base64
import json
import subprocess
import sys
import time

ISSUER = "https://clerk.sapphire.neonxsl.dev"
ORIGIN = "https://app.sapphire.neonxsl.dev"
AUDIENCE = "sapphire-api"


def encode(value):
    return base64.urlsafe_b64encode(json.dumps(value, separators=(",", ":")).encode()).rstrip(b"=").decode()


def main():
    key_path, user = sys.argv[1], sys.argv[2]
    now = int(time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    claims = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "azp": ORIGIN,
        "sub": user,
        "sapphire_id": user,
        "sid": "sess_bench",
        "iat": now,
        "nbf": now - 10,
        "exp": now + 7 * 24 * 3600,
        "name": f"Student {user[1:]}",
        "email": f"{user}@example.test",
        "email_verified": True,
        "friend": True,
    }
    signing_input = f"{encode(header)}.{encode(claims)}"
    signature = subprocess.run(["openssl", "dgst", "-sha256", "-sign", key_path],
                               input=signing_input.encode(), stdout=subprocess.PIPE, check=True).stdout
    print(f"{signing_input}.{base64.urlsafe_b64encode(signature).rstrip(b'=').decode()}")


if __name__ == "__main__":
    main()

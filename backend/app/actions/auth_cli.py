"""Helpers for configuring approver authentication.

  python -m app.actions.auth_cli hash-password            # prompts (hidden), prints a password_hash
  python -m app.actions.auth_cli new-token alice          # prints an API token (give it to alice) and its token_hash
  python -m app.actions.auth_cli new-secret               # prints a random ACTIONS_AUTH_SECRET
"""

from __future__ import annotations

import argparse
import getpass
import json
import secrets
import sys

from app.actions.auth import hash_api_token, hash_password


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.actions.auth_cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("hash-password", help="hash a password for ACTIONS_APPROVERS")
    tok = sub.add_parser("new-token", help="generate an API token and its hash")
    tok.add_argument("username")
    sub.add_parser("new-secret", help="generate ACTIONS_AUTH_SECRET")
    args = parser.parse_args(argv)

    if args.cmd == "hash-password":
        password = getpass.getpass("Password: ")
        if password != getpass.getpass("Repeat password: "):
            print("passwords do not match", file=sys.stderr)
            return 1
        print(hash_password(password))
    elif args.cmd == "new-token":
        token = secrets.token_urlsafe(32)
        print("API token (shown once, give it to the approver; send as 'Authorization: Bearer <token>'):")
        print(token)
        print("Entry for ACTIONS_APPROVERS:")
        print(json.dumps({"username": args.username, "token_hash": hash_api_token(token)}))
    elif args.cmd == "new-secret":
        print(secrets.token_urlsafe(48))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/bin/bash
# Read-only owner wallet check (gateway lane). Usage: owner-wallet.sh — prints spent / held / left for the owner's ledger wallet.
cd /tmp && setpriv --reuid=muse-gateway --regid=muse-gateway --init-groups /opt/muse/runtime/node-v22.22.0-linux-x64/bin/node --no-warnings /opt/muse/platform/wallet-check/owner-wallet.mjs

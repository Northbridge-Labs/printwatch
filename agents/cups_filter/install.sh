#!/bin/bash
# Install the PrintWatch CUPS filter and agent.
# Usage: sudo ./install.sh
set -e

FILTER_NAME="pwfilter"
SOURCE_DIR="$(dirname "$0")"
AGENT_DIR="/usr/local/lib/printwatch"

if [ "$(id -u)" -ne 0 ]; then
    echo "Run with sudo." >&2
    exit 1
fi

if ! command -v cups-config >/dev/null 2>&1; then
    echo "cups-config is required to locate the CUPS filter directory." >&2
    exit 1
fi
SERVER_BIN="$(cups-config --serverbin)"
FILTER_DST="${SERVER_BIN}/filter/${FILTER_NAME}"

echo "Installing ${FILTER_NAME} to ${FILTER_DST}"
install -d -m 0755 "${AGENT_DIR}"
install -m 0755 "${SOURCE_DIR}/pw_filter.py" "${FILTER_DST}"
install -m 0755 "${SOURCE_DIR}/agent.py" "${AGENT_DIR}/agent.py"
install -m 0644 "${SOURCE_DIR}/agent_store.py" "${SOURCE_DIR}/policy.py" "${AGENT_DIR}/"

echo "Configure and start the agent before enabling a test queue; see README.md."
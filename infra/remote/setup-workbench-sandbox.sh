#!/bin/bash
set -euo pipefail

# The Cloud test runs the room lead on the Ubuntu runner, outside the relay image.
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends bubblewrap socat apparmor ripgrep
# Use the desktop setup for Ubuntu's restricted user namespaces.
node --input-type=module -e "import { LINUX_SETUP_SCRIPT } from './apps/desktop/src/linux-sandbox-setup.ts'; process.stdout.write(LINUX_SETUP_SCRIPT)" |
  sudo /bin/sh -s -- /usr/bin/bwrap

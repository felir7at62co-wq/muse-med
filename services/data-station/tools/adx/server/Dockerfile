ARG BASE_IMAGE=public.ecr.aws/docker/library/node:24-bookworm-slim
FROM ${BASE_IMAGE}
ARG APT_MIRROR_HOST=deb.debian.org

RUN case "$APT_MIRROR_HOST" in *[!a-zA-Z0-9.-]*|'') exit 1;; esac \
    && sed -i "s/deb.debian.org/$APT_MIRROR_HOST/g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::ForceIPv4=true -o Acquire::http::Timeout=20 -o Acquire::Retries=0 update \
    && apt-get -o Acquire::ForceIPv4=true -o Acquire::http::Timeout=20 -o Acquire::Retries=0 install -y --no-install-recommends \
    ca-certificates chromium iproute2 iptables openvpn python3 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin adx
WORKDIR /opt/adx
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund @playwright/test@1.65.0
COPY browser.mjs ./browser.mjs
COPY server/firewall.py server/vpn.py server/resolve.mjs ./server/
CMD ["sleep", "3600"]

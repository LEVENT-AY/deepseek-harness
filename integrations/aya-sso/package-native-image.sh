#!/usr/bin/env bash
# Build from same-source upstream tarballs; no old core overlay, no credentials.
set -euo pipefail
[[ "${SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ ]]
context=/tmp/aya-native-image
mkdir -p "$context/integrations" "$context/aya-power-world"
cp packages/ssh/ssh/src/aya-stream-bridge.mjs "$context/aya-power-world/stream-bridge.mjs"
cp integrations/aya-sso/public-agent-projection.mjs "$context/aya-power-world/"
cp integrations/aya-sso/private-agent-host.mts "$context/aya-power-world/private-agent-host.mjs"
cp integrations/aya-sso/public-{admission,assertion,execution,session-policy,workspace-policy,project-policy,project-remote,project-resource,project-provision,project-coordinator}.mjs "$context/integrations/"
cp integrations/aya-sso/public-profile.patch.yml "$context/integrations/"
python3 - <<'PY'
import json, pathlib, tarfile
root=pathlib.Path('/tmp/aya-native-image')
deps={}
for file in sorted((root/'packs').rglob('*.tgz')):
    with tarfile.open(file) as tar:
        m=json.load(tar.extractfile('package/package.json'))
    if m.get('os') and 'linux' not in m['os']: continue
    if m.get('cpu') and 'x64' not in m['cpu']: continue
    if m['name'] in deps: raise RuntimeError('duplicate package: '+m['name'])
    deps[m['name']]='file:/opt/aya-runtime/'+str(file.relative_to(root))
assert '@deepseek-ai/dsh' in deps
assert '@deepseek-ai/dsh-api-session-controller' in deps
assert '@deepseek-ai/dsh-ssh' in deps
deps.setdefault('@deepseek-ai/node-addon-system','0.1.2')
(root/'package.json').write_text(json.dumps({'name':'aya-native-runtime','version':'1.0.0','private':True,'dependencies':deps}))
print('Packed dependencies:',len(deps))
PY
cat > "$context/aya-entrypoint.sh" <<'SH'
#!/bin/sh
set -eu
cli=/opt/aya-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js
if [ "$#" -eq 1 ] && [ "$1" = "--version" ]; then exec node "$cli" "$@"; fi
ip="$(node -e 'const a=Object.values(require("node:os").networkInterfaces()).flat().filter(x=>!x.internal&&x.family==="IPv4");if(a.length!==1)process.exit(1);process.stdout.write(a[0].address)')"
exec node "$cli" "$@" --host "$ip"
SH
chmod 0755 "$context/aya-entrypoint.sh"
cat > "$context/Dockerfile" <<'DOCKER'
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS install
WORKDIR /opt/aya-runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY packs ./packs
COPY package.json ./
RUN npm install --no-audit --no-fund --loglevel=warn && node node_modules/@deepseek-ai/dsh/lib/bin.js --version && npm cache clean --force
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /opt/aya-runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git python3 python3-docx python3-openpyxl python3-reportlab poppler-utils python3-pil python3-arabic-reshaper python3-bidi python3-six fonts-hosny-amiri && rm -rf /var/lib/apt/lists/* && mkdir -p /data/dsh /data/workspaces && chown -R node:node /data
COPY --from=install /opt/aya-runtime/node_modules ./node_modules
COPY --from=install /opt/aya-runtime/package*.json ./
COPY integrations /opt/aya-sso
COPY aya-power-world /opt/aya-runtime/aya-power-world
RUN test -f /opt/aya-runtime/node_modules/@deepseek-ai/dsh-ssh/lib/helper.js && sha256sum /opt/aya-runtime/node_modules/@deepseek-ai/dsh-ssh/lib/helper.js > /opt/aya-runtime/aya-power-world/helper.sha256
ENV DSH_HOME=/data/dsh DSH_TELEMETRY_DISABLED=1 AYA_HARNESS_PUBLIC_WORKSPACE_ROOT=/data/workspaces
USER node
WORKDIR /data/workspaces
EXPOSE 3080
COPY aya-entrypoint.sh /usr/local/bin/aya-entrypoint
ENTRYPOINT ["/usr/local/bin/aya-entrypoint"]
CMD ["--profile","web","--patch","/opt/aya-sso/public-profile.patch.yml","--no-open","--port","3080"]
DOCKER
docker build --label "org.opencontainers.image.source=https://github.com/LEVENT-AY/deepseek-harness" --label "org.opencontainers.image.revision=$SOURCE_SHA" --label "aya.ci.qa-run=$QA_RUN" --tag "aya-native-harness:$SOURCE_SHA" "$context"
docker run --rm --network none "aya-native-harness:$SOURCE_SHA" --version

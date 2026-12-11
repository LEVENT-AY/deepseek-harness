ARG PUBLIC_BASE=aya-native-release/harness:20261211
FROM ${PUBLIC_BASE}
COPY public-admission.mjs public-project-remote.mjs /opt/aya-sso/

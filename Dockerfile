# syntax=docker/dockerfile:1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e

# Defaults to the real upstream registry so a bare `docker build` (this project's
# own CI workflow, .github/workflows/docker.yml, and any standalone clone) resolves
# node:24.22 from Docker Hub unchanged. Curatorium's own build always overrides this
# via skaffold.yaml.template's buildArgs, pointing every base image at its resolved
# local registry mirror instead.
ARG REGISTRY_HOST=docker.io
FROM ${REGISTRY_HOST}/node:24.22@sha256:2f6533894e81c654764273b03a065aa3265fa50db292ba8348b6c4bb77233e98 AS setup
WORKDIR /app
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/ .yarn/
COPY packages/ packages/
RUN find packages/ -type f \! \( -name "package.json" -o -name "yarn.lock" \) -delete && \
find . -type d -empty -delete

FROM ${REGISTRY_HOST}/node:24.22@sha256:2f6533894e81c654764273b03a065aa3265fa50db292ba8348b6c4bb77233e98 AS build
WORKDIR /app
COPY --from=setup /app .
RUN yarn install --immutable
COPY . .
# Build the JBrowse plugin first so the runtime image can serve its UMD
# bundle alongside the NestJS API. The rolldown config gates UMD output on
# JB_UMD=true (default is ESM + CJS only); we opt in here so the runtime
# stage can COPY the UMD bundle. Output:
# packages/jbrowse-plugin-apollo/dist/jbrowse-plugin-apollo.umd.production.min.js.
WORKDIR /app/packages/jbrowse-plugin-apollo
RUN JB_UMD=true yarn build
WORKDIR /app/packages/apollo-collaboration-server
RUN yarn build

FROM ${REGISTRY_HOST}/node:24.22@sha256:2f6533894e81c654764273b03a065aa3265fa50db292ba8348b6c4bb77233e98
LABEL org.opencontainers.image.base.name="docker.io/library/node:24.22"
LABEL org.opencontainers.image.base.digest="sha256:2f6533894e81c654764273b03a065aa3265fa50db292ba8348b6c4bb77233e98"
LABEL org.opencontainers.image.source=https://github.com/alpapan/Apollo3
LABEL org.opencontainers.image.description="Curatorium-extended Apollo collaboration server (bundles the JBrowse Apollo plugin UMD and serves it from /plugin)"
WORKDIR /app
# The deployment declares the id this runs as, so nothing here may be laid out around a
# particular one: the application tree belongs to group 0 and the group has the owner's
# access. Each step sets both on the files it writes, because a later chgrp or chmod over
# the tree would store every file a second time. Durable state belongs on the claim, which
# the kubelet chowns to fsGroup.
COPY --from=setup --chown=0:0 --chmod=g=u /app .
COPY --from=build --chown=0:0 --chmod=g=u /app/packages/apollo-collaboration-server/dist /app/packages/apollo-collaboration-server/dist
COPY --from=build --chown=0:0 --chmod=g=u /app/packages/apollo-common/dist /app/packages/apollo-common/dist
COPY --from=build --chown=0:0 --chmod=g=u /app/packages/apollo-mst/dist /app/packages/apollo-mst/dist
COPY --from=build --chown=0:0 --chmod=g=u /app/packages/apollo-schemas/dist /app/packages/apollo-schemas/dist
COPY --from=build --chown=0:0 --chmod=g=u /app/packages/apollo-shared/dist /app/packages/apollo-shared/dist
# Curatorium extension: bundle the built plugin UMD so main.ts can serve
# it via express.static at /plugin/*. Same version pinning as the server
# image - both are produced from the same monorepo commit.
COPY --from=build --chown=0:0 --chmod=g=u /app/packages/jbrowse-plugin-apollo/dist/jbrowse-plugin-apollo.umd.production.min.js /app/plugin/jbrowse-plugin-apollo.umd.production.min.js
# Apollo install convention (per packages/website/docs/03-multi-user/02-installation/
# 02-examples/01-docker-compose.md, the sequence_ontology.json download): the Sequence
# Ontology JSON is fetched at image build time and served alongside the plugin UMD.
# Apollo's plugin job factory (OntologyStore.prepareDatabase -> loadOboGraphJson) reads from
# FEATURE_TYPE_ONTOLOGY_LOCATION (configured in the k8s deployment) which points
# at this file via /apollo/plugin/sequence_ontology.json after Traefik strips
# /apollo. Pin to the same SHA the plugin's hardcoded fallback uses
# (the Sequence Ontology `uri` in jbrowse-plugin-apollo/src/session/session.ts) so
# install matches fallback.
ADD --chmod=664 https://github.com/The-Sequence-Ontology/SO-Ontologies/raw/01c33c6d9b6c8dca12e7d3e37b49ee113093c2fa/Ontology_Files/so.json /app/plugin/sequence_ontology.json
# The production install fills the package cache the server loads from (.yarn/cache) and a
# second one in root's home folder, which the clean command removes. The find gives the
# group the owner's access on the files this step wrote, told from the copied ones by
# their change time, and on every directory: COPY creates its destination directories with
# mode 0755, and a directory stores no file content.
RUN touch .focus-start && \
    yarn workspaces focus --production @apollo-annotation/collaboration-server && \
    yarn cache clean --mirror && \
    find /app \( -type d -o -type f -cnewer .focus-start \) -exec chmod g=u {} + && \
    rm .focus-start

# The base image's passwd names uid 1000 and nothing else, so an arbitrary declared uid
# has no entry to derive HOME from and it degrades to /. Yarn resolves its cache and
# global folder from HOME, and this container's root filesystem is not read-only, so the
# failure lands at run time rather than at admission. Stating it points HOME at the
# application tree. Only an id in group 0 gets the owner's access there; the deployed pod's
# id is not in group 0 and reads the tree through the permissions for everybody.
ENV HOME=/app

# A numeric non-root default for running this image outside Kubernetes. The pod's own
# securityContext overrides it, and nothing in the image depends on this number.
USER 1000

EXPOSE 3999
CMD ["yarn", "start:prod"]

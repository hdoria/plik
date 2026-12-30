# The runner (docs/agent-computers.md), in three images made from one file. Node runs its TypeScript as it is: it has
# no packages and no build. Build from the repository's root:
#   docker build --file docker/runner/Dockerfile --target link --tag popos-runner-link .
#   docker build --file docker/runner/Dockerfile --target code --tag popos-runner-code .
#   docker build --file docker/runner/Dockerfile --target desk --tag popos-runner-desk .
# Named by digest, so that a build takes what was proven (test/runner-docker.test.ts).
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS base

# Laid out as in the repository, since the files name one another by where they are.
FROM base AS runner
WORKDIR /program
COPY src/runner/*.ts runner/
COPY src/runner/desk runner/desk/
COPY src/shared/cut.ts src/shared/net.ts src/shared/public-address.ts shared/
# Outside the repository nothing else says these are modules.
RUN echo '{"type":"module"}' > package.json && chmod -R a+rX .

# Talks to the server and to the boxes, and never runs an agent's code. The ways out (out.ts) are made from it too, as
# another user and without its key.
FROM base AS link
# The files of agents' desktops are kept in the last one, by the link alone (src/runner/store.ts).
RUN groupadd -g 10001 link && useradd -u 10001 -g link -M link \
 && install -d -o link -g link -m 0700 /kept
COPY --from=runner /program /opt
WORKDIR /opt/runner
USER link
CMD ["node", "link.ts", "check"]

# Where an agent's code runs. Its program is root so that the code can be another user, who can't reach it.
FROM base AS code
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates curl file fonts-liberation git \
    libreoffice-calc-nogui libreoffice-impress-nogui libreoffice-writer-nogui poppler-utils \
    python3 python3-docx python3-matplotlib python3-openpyxl python3-pandas python3-pip python3-pypdf \
    python3-requests python3-xlrd \
    sqlite3 unzip zip \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10002 code && useradd -u 10002 -g code -d /work -M code \
 && install -d /work /link
COPY --from=runner /program /opt
WORKDIR /opt/runner
CMD ["node", "box.ts"]

# An agent's desktop (docs/adr/0021). Its user can run the programs of one list and nothing else (src/runner/desk):
# close.ts takes every other from it, and the check of the box looks again.
FROM base AS desk
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    adwaita-icon-theme at-spi2-core dbus-daemon desktop-file-utils fonts-dejavu-core fonts-liberation librsvg2-common shared-mime-info \
    libreoffice-calc libreoffice-gtk3 libreoffice-impress libreoffice-writer \
    icewm mousepad pcmanfm qpdfview ristretto \
    libjpeg-turbo-progs x11-xkb-utils x11-xserver-utils xdotool xsel xvfb \
 && rm -rf /var/lib/apt/lists/* /usr/share/applications/* \
 && groupadd -g 10004 screen && useradd -u 10004 -g screen -d / -M screen \
 && groupadd -g 10005 desk && useradd -u 10005 -g desk -d /work -M desk \
 && groupadd -g 10006 check \
 && install -d /work /link /screen /opt/desk
COPY docker/runner/desk/applications /usr/share/applications/
COPY docker/runner/desk/icewm /opt/desk/icewm/
COPY docker/runner/desk/bus.conf /opt/desk/
COPY docker/runner/desk/popos.xcd /usr/lib/libreoffice/share/registry/
COPY --from=runner /program /opt
WORKDIR /opt/runner
# The office writes its last documents and what it recovers in the home folder, whatever it is told of others, and that
# one stays from one use to the next (STATE in src/runner/desk/programs.ts).
RUN sed -i 's|^UserInstallation=.*|UserInstallation=file:///work/.state/office|' /usr/lib/libreoffice/program/bootstraprc \
 && grep -q '^UserInstallation=file:///work/.state/office$' /usr/lib/libreoffice/program/bootstraprc
# The names of the files are only said in its list (src/runner/desk/tree.ts), not under the pictures.
RUN sed -i 's/^view_mode=.*/view_mode=list/' /etc/xdg/pcmanfm/default/pcmanfm.conf \
 && grep -q '^view_mode=list$' /etc/xdg/pcmanfm/default/pcmanfm.conf
# A shortcut in the folder is a text like any other: with no type of its own, the file manager doesn't start what it
# names. The programs above are found by their folder.
RUN node desk/shortcuts.ts && update-mime-database /usr/share/mime && update-desktop-database /usr/share/applications \
 && node desk/keyboard.ts && node desk/close.ts
CMD ["node", "desk/desk.ts"]

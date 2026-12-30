# Use the extracted Linux runtime archive as context, or preview/image.sh
# for a local build. The source checkout alone is not a runtime archive.
FROM alpine:3.24@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6 AS trust
FROM debian:trixie-slim@sha256:62bd423aeee912639ca8ee681c2b762cb3e25137e0a92b20be455898a9f034ad
# The Debian slim image omits the system CA store used by SMTP.
COPY --from=trust /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# Pre-create the document directory so COPY's file mask cannot hide it.
RUN mkdir -p /srv/astering/files /usr/share/doc/astering \
    && chown 10001:10001 /srv/astering/files && chmod 0700 /srv/astering/files
COPY --chmod=0555 astering /usr/local/bin/astering
COPY --chmod=0444 LICENSE /usr/share/doc/astering/LICENSE
COPY site/ /srv/astering/site/
ENV ASTERING_SERVICE_INTERFACE=0.0.0.0:3456 ASTERING_WEB_ROOT=/srv/astering/site ASTERING_FILES_BASEPATH=/srv/astering/files
WORKDIR /srv/astering
USER 10001:10001
EXPOSE 3456
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=4s --retries=4 --start-period=5s CMD ["bash","-euc","exec 3<>/dev/tcp/127.0.0.1/3456; printf 'GET /ready HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' >&3; read -r proto code info <&3; test \"$code\" = 200"]
ENTRYPOINT ["/usr/local/bin/astering"]
CMD ["serve"]

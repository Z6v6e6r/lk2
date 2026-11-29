"""Serve canonical Ubuntu APT requests from HTTPS mirrors inside a CI fixture."""

import http.server
import pathlib
import shutil
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request


class HttpsRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        if urllib.parse.urlsplit(new_url).scheme != "https":
            raise urllib.error.HTTPError(new_url, code, "Expected HTTPS", headers, fp)
        return super().redirect_request(request, fp, code, message, headers, new_url)


def main(port_file: str, mirror_file: str, ca_file: str) -> None:
    mirrors = [line.split()[0] for line in pathlib.Path(mirror_file).read_text().splitlines()]
    transport = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=ca_file)),
        HttpsRedirect(),
    )

    class AptMirror(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            request = urllib.parse.urlsplit(self.path)
            archive = request.netloc
            item = request.path.removeprefix("/ubuntu/")
            if (
                request.scheme != "http"
                or archive not in {"archive.ubuntu.com", "security.ubuntu.com"}
                or request.query
                or request.fragment
                or not request.path.startswith(("/ubuntu/dists/", "/ubuntu/pool/"))
                or ".." in urllib.parse.unquote(item).split("/")
            ):
                self.send_error(400)
                return

            not_found = True
            for mirror in [*mirrors, f"https://{archive}/ubuntu/"]:
                try:
                    response = transport.open(mirror + item, timeout=8)
                except urllib.error.HTTPError as error:
                    not_found = not_found and error.code in (404, 410)
                    error.close()
                    continue
                except (OSError, urllib.error.URLError):
                    not_found = False
                    continue
                with response:
                    self.send_response(response.status)
                    for header in ("Content-Length", "Content-Type", "Last-Modified"):
                        if header in response.headers:
                            self.send_header(header, response.headers[header])
                    self.end_headers()
                    shutil.copyfileobj(response, self.wfile)
                return
            self.send_error(404 if not_found else 502)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), AptMirror) as server:
        pathlib.Path(port_file).write_text(str(server.server_port))
        server.serve_forever()


if __name__ == "__main__":
    main(*sys.argv[1:])

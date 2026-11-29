#!/usr/bin/env python3
"""SSRF-safe public http(s) fetch, plus share-link resolution.

Used by file.sh, img.sh and vid.sh. Never prints the source URL (it may
contain tokens). No credentials or cookies are sent. DNS is resolved and
private / loopback / link-local / metadata / CGNAT / IPv6 ULA addresses
are blocked, again at every redirect (max 5).
"""
from __future__ import annotations

import argparse
import html as htmlmod
import http.client
import ipaddress
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs, quote, unquote, urlencode, urljoin, urlparse, urlunparse

DEFAULT_UA = "cum-slayer-file/1"
MAX_REDIRECTS = 5
DEFAULT_TIMEOUT = 60
MAX_MEDIA_BYTES = 200 * 1024 * 1024
MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_IMAGE_BYTES = 20 * 1024 * 1024
HTML_SNIFF_MAX = 2 * 1024 * 1024

VIDEO_HOSTS = frozenset({
    "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be",
    "youtube-nocookie.com", "www.youtube-nocookie.com",
    "tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com",
    "x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com",
    "vimeo.com", "www.vimeo.com", "player.vimeo.com",
    "dailymotion.com", "www.dailymotion.com",
    "instagram.com", "www.instagram.com",
    "reddit.com", "www.reddit.com", "old.reddit.com", "v.redd.it",
    "twitch.tv", "www.twitch.tv", "clips.twitch.tv",
    "streamable.com", "www.streamable.com",
    "facebook.com", "www.facebook.com", "fb.watch",
    "rumble.com", "www.rumble.com",
})

DRIVE_FILE_RE = re.compile(r"/file/d/([A-Za-z0-9_-]+)")
DRIVE_OPEN_RE = re.compile(r"(?:^\?|&)id=([A-Za-z0-9_-]+)")
DOCS_RE = re.compile(r"docs\.google\.com/(document|spreadsheets|presentation)/d/([A-Za-z0-9_-]+)")
WETRANSFER_RE = re.compile(r"/downloads/([a-zA-Z0-9]+)/([a-zA-Z0-9]+)")


class FetchError(Exception):
    def __init__(self, message: str, code: int = 1):
        super().__init__(message)
        self.code = int(code)
        self.message = message


def _host_of(url: str) -> str:
    try:
        return (urlparse(url).hostname or "").lower().rstrip(".")
    except Exception:
        return ""


# Some sandboxes (including this box) intercept public DNS and answer with
# 198.18.0.0/15 (RFC 2544). Block that range as a URL literal, but allow it
# when it is the resolved address of a public hostname so fetches still work.
INTERCEPT_NETWORKS = (ipaddress.ip_network("198.18.0.0/15"),)


def _in_intercept(addr: ipaddress._BaseAddress) -> bool:
    return any(addr in net for net in INTERCEPT_NETWORKS)


def is_blocked_ip(ip: str, *, allow_intercept: bool = False) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return True
    if addr.version == 6 and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if allow_intercept and _in_intercept(addr):
        return False
    if not addr.is_global:
        return True
    # Belt and braces for ranges some Python versions treat inconsistently.
    blocked = (
        "0.0.0.0/8", "10.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16",
        "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10",
        "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15",
        "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4",
        "240.0.0.0/4", "255.255.255.255/32",
        "::1/128", "::/128", "fc00::/7", "fe80::/10", "ff00::/8",
        "2001:db8::/32", "::ffff:0:0/96",
    )
    for cidr in blocked:
        if addr in ipaddress.ip_network(cidr):
            return True
    return False


def _numeric_ipv4(host: str) -> Optional[str]:
    """Catch decimal / octal / hex IPv4 literals that some resolvers accept."""
    h = host.strip().lower()
    if h.startswith("0x") and re.fullmatch(r"0x[0-9a-f]+", h):
        try:
            return str(ipaddress.IPv4Address(int(h, 16)))
        except Exception:
            return None
    if re.fullmatch(r"\d+", h):
        try:
            return str(ipaddress.IPv4Address(int(h, 10)))
        except Exception:
            return None
    return None


@dataclass
class CheckedUrl:
    scheme: str
    host: str
    port: int
    path: str
    query: str
    url: str


def check_url(url: str) -> CheckedUrl:
    if not isinstance(url, str) or not url.strip():
        raise FetchError("invalid URL")
    raw = url.strip()
    try:
        u = urlparse(raw)
    except Exception as err:
        raise FetchError("invalid URL") from err
    if u.scheme not in {"http", "https"}:
        raise FetchError("only http or https URLs are allowed")
    if u.username or u.password:
        raise FetchError("URLs with credentials are not allowed")
    host = (u.hostname or "").lower().rstrip(".")
    if not host:
        raise FetchError("invalid URL")
    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
        raise FetchError("private or local addresses are not allowed")
    if host in {"metadata.google.internal", "metadata", "instance-data"}:
        raise FetchError("private or local addresses are not allowed")
    default_port = 443 if u.scheme == "https" else 80
    port = u.port if u.port is not None else default_port
    if port not in {80, 443}:
        raise FetchError("only ports 80 and 443 are allowed")
    if u.scheme == "http" and port != 80:
        raise FetchError("only ports 80 and 443 are allowed")
    if u.scheme == "https" and port != 443:
        raise FetchError("only ports 80 and 443 are allowed")
    # IP literals (including IPv6 in brackets, already in hostname).
    literal = _numeric_ipv4(host)
    if literal:
        if is_blocked_ip(literal):
            raise FetchError("private or local addresses are not allowed")
    else:
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass  # hostname: IPs are checked after DNS resolution
        else:
            if is_blocked_ip(host):
                raise FetchError("private or local addresses are not allowed")
    path = u.path or "/"
    return CheckedUrl(u.scheme, host, port, path, u.query or "", raw)


def resolve_public(host: str, timeout: float = 8.0) -> list[str]:
    literal = _numeric_ipv4(host)
    if literal:
        if is_blocked_ip(literal):
            raise FetchError("private or local addresses are not allowed")
        return [literal]
    try:
        ipaddress.ip_address(host)
        if is_blocked_ip(host):
            raise FetchError("private or local addresses are not allowed")
        return [host]
    except ValueError:
        pass
    except FetchError:
        raise
    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except socket.gaierror as err:
        raise FetchError("download failed", 6) from err
    ips: list[str] = []
    seen = set()
    for info in infos:
        ip = info[4][0]
        if ip in seen:
            continue
        seen.add(ip)
        if is_blocked_ip(ip, allow_intercept=True):
            raise FetchError("private or local addresses are not allowed")
        ips.append(ip)
    if not ips:
        raise FetchError("download failed", 6)
    return ips


def rewrite_share_url(url: str) -> str:
    """Pure URL rewrites that turn a share page into a direct download."""
    try:
        u = urlparse(url.strip())
    except Exception:
        return url
    host = (u.hostname or "").lower().rstrip(".")
    path = u.path or ""
    qs = parse_qs(u.query, keep_blank_values=True)

    if host in {"dropbox.com", "www.dropbox.com", "dl.dropboxusercontent.com"}:
        qs["dl"] = ["1"]
        qs.pop("raw", None)
        return urlunparse((u.scheme or "https", u.netloc, path, u.params, urlencode(qs, doseq=True), ""))

    if host in {"drive.google.com", "docs.google.com"}:
        m = DOCS_RE.search(host + path)
        if m:
            kind, fid = m.group(1), m.group(2)
            fmt = {"document": "txt", "spreadsheets": "csv", "presentation": "txt"}[kind]
            return f"https://docs.google.com/{kind}/d/{fid}/export?format={fmt}"
        fid = None
        m = DRIVE_FILE_RE.search(path)
        if m:
            fid = m.group(1)
        elif "id" in qs:
            fid = qs["id"][0]
        elif path.startswith("/uc") or path.startswith("/open"):
            fid = (qs.get("id") or [None])[0]
        if fid:
            return f"https://drive.google.com/uc?export=download&id={fid}"

    if host in {"onedrive.live.com", "1drv.ms"} and "download" not in qs:
        qs["download"] = ["1"]
        return urlunparse((u.scheme or "https", u.netloc, path, u.params, urlencode(qs, doseq=True), ""))

    return url


def is_video_host(host: str) -> bool:
    h = (host or "").lower().rstrip(".")
    if h in VIDEO_HOSTS:
        return True
    return any(h.endswith("." + root) for root in VIDEO_HOSTS if "." in root)


def find_ytdlp() -> Optional[str]:
    env = os.environ.get("YT_DLP")
    if env and os.path.isfile(env) and os.access(env, os.X_OK):
        return env
    which = shutil.which("yt-dlp")
    if which:
        return which
    candidates = [
        Path("/workspace/venv-yt/bin/yt-dlp"),
        Path.home() / ".local/bin/yt-dlp",
        Path("/usr/local/bin/yt-dlp"),
    ]
    for p in candidates:
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return None


@dataclass
class FetchResult:
    path: Path
    content_type: str = ""
    filename: str = ""
    kind: str = "file"  # file | html | image | video | empty
    status: int = 200
    bytes_written: int = 0
    notes: list[str] = field(default_factory=list)


def _filename_from_headers(url: str, headers: http.client.HTTPMessage) -> str:
    cd = headers.get("Content-Disposition") or headers.get("content-disposition") or ""
    m = re.search(r"filename\*=UTF-8''([^;]+)", cd, re.I)
    if m:
        return unquote(m.group(1)).split("/")[-1] or "fichier"
    m = re.search(r'filename="([^"]+)"', cd, re.I) or re.search(r"filename=([^;]+)", cd, re.I)
    if m:
        return unquote(m.group(1).strip().strip('"')).split("/")[-1] or "fichier"
    try:
        name = unquote(urlparse(url).path or "").rsplit("/", 1)[-1]
        return name or "fichier"
    except Exception:
        return "fichier"


def _content_type(headers: http.client.HTTPMessage) -> str:
    raw = headers.get("Content-Type") or headers.get("content-type") or ""
    return raw.split(";", 1)[0].strip().lower()


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host: str, ip: str, port: int, timeout: float, context: ssl.SSLContext):
        super().__init__(host, port=port, timeout=timeout, context=context)
        self._pinned_ip = ip

    def connect(self) -> None:
        sock = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        try:
            sock.settimeout(self.timeout)
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except Exception:
            try:
                sock.close()
            except OSError:
                pass
            raise


class _PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self, host: str, ip: str, port: int, timeout: float):
        super().__init__(host, port=port, timeout=timeout)
        self._pinned_ip = ip

    def connect(self) -> None:
        self.sock = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        self.sock.settimeout(self.timeout)


def _open_pinned(checked: CheckedUrl, timeout: float):
    ips = resolve_public(checked.host, timeout=min(8.0, max(2.0, timeout)))
    last_err: Optional[Exception] = None
    for ip in ips:
        try:
            if checked.scheme == "https":
                ctx = ssl.create_default_context()
                conn = _PinnedHTTPSConnection(checked.host, ip, checked.port, timeout, ctx)
            else:
                conn = _PinnedHTTPConnection(checked.host, ip, checked.port, timeout)
            conn.connect()
            return conn
        except FetchError:
            raise
        except Exception as err:
            last_err = err
            continue
    if last_err:
        name = type(last_err).__name__
        if "timed out" in str(last_err).lower() or name in {"TimeoutError", "socket.timeout"}:
            raise FetchError("download timed out", 6) from last_err
        raise FetchError("download failed", 6) from last_err
    raise FetchError("download failed", 6)


def _request_path(checked: CheckedUrl) -> str:
    path = checked.path or "/"
    if checked.query:
        return f"{path}?{checked.query}"
    return path


def http_exchange(url: str, timeout: float, max_redirects: int = MAX_REDIRECTS, method: str = "GET"):
    """Follow redirects with a fresh SSRF check at every hop. Returns (conn, resp, final_url)."""
    current = url
    for _ in range(max_redirects + 1):
        checked = check_url(current)
        try:
            conn = _open_pinned(checked, timeout)
        except FetchError:
            raise
        except OSError as err:
            if "timed out" in str(err).lower():
                raise FetchError("download timed out", 6) from err
            raise FetchError("download failed", 6) from err
        headers = {
            "User-Agent": DEFAULT_UA,
            "Accept": "*/*",
            "Host": checked.host if checked.port in {80, 443} else f"{checked.host}:{checked.port}",
            "Connection": "close",
        }
        try:
            conn.request(method, _request_path(checked), headers=headers)
            resp = conn.getresponse()
        except FetchError:
            try:
                conn.close()
            except Exception:
                pass
            raise
        except Exception as err:
            try:
                conn.close()
            except Exception:
                pass
            name = type(err).__name__
            if "timed out" in str(err).lower() or name in {"TimeoutError", "socket.timeout"}:
                raise FetchError("download timed out", 6) from err
            raise FetchError("download failed", 6) from err
        if resp.status in {301, 302, 303, 307, 308}:
            location = resp.getheader("Location") or resp.getheader("location") or ""
            try:
                resp.read()
            except Exception:
                pass
            try:
                conn.close()
            except Exception:
                pass
            if not location:
                raise FetchError("download failed", 6)
            current = urljoin(current, location)
            continue
        return conn, resp, current
    raise FetchError("too many redirects")


def stream_to_path(resp, dest: Path, max_bytes: int) -> int:
    tmp = dest.with_suffix(dest.suffix + ".part")
    written = 0
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        with open(tmp, "wb") as f:
            while True:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise FetchError(f"file too large (max {max_bytes} bytes)")
                f.write(chunk)
        if written == 0:
            raise FetchError("empty download")
        tmp.replace(dest)
        try:
            dest.chmod(0o600)
        except OSError:
            pass
        return written
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _looks_html(content_type: str, head: bytes) -> bool:
    if content_type.startswith("text/html") or content_type in {"application/xhtml+xml"}:
        return True
    start = head.lstrip()[:256].lower()
    return start.startswith(b"<!doctype html") or start.startswith(b"<html") or b"<head" in start[:200]


def extract_meta(html: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for attr in ("property", "name"):
        for m in re.finditer(
            rf"<meta[^>]+{attr}=['\"]([^'\"]+)['\"][^>]+content=['\"]([^'\"]+)['\"][^>]*>",
            html,
            re.I,
        ):
            out[m.group(1).lower()] = htmlmod.unescape(m.group(2))
        for m in re.finditer(
            rf"<meta[^>]+content=['\"]([^'\"]+)['\"][^>]+{attr}=['\"]([^'\"]+)['\"][^>]*>",
            html,
            re.I,
        ):
            out[m.group(2).lower()] = htmlmod.unescape(m.group(1))
    t = re.search(r"<title[^>]*>([^<]+)</title>", html, re.I)
    if t:
        out["title"] = htmlmod.unescape(t.group(1)).strip()
    return out


def extract_hrefs(html: str, base: str) -> list[str]:
    found: list[str] = []
    for m in re.finditer(r"""(?:href|src)=['"]([^'"]+)['"]""", html, re.I):
        found.append(urljoin(base, htmlmod.unescape(m.group(1))))
    return found


def drive_confirm_url(html: str, current_url: str) -> Optional[str]:
    # confirm token in a form or link
    m = re.search(r"confirm=([0-9A-Za-z_-]+)", html)
    fid = None
    id_m = re.search(r"[?&]id=([A-Za-z0-9_-]+)", current_url) or re.search(r"name=\"id\"[^>]*value=\"([A-Za-z0-9_-]+)\"", html)
    if id_m:
        fid = id_m.group(1)
    href = re.search(r"href=\"(/uc\?export=download[^\"]+)\"", html)
    if href:
        return urljoin("https://drive.google.com", htmlmod.unescape(href.group(1)).replace("&amp;", "&"))
    if m and fid:
        return f"https://drive.google.com/uc?export=download&id={fid}&confirm={m.group(1)}"
    return None


def summarize_html(html: str, base: str, limit: int = 4000) -> str:
    meta = extract_meta(html)
    text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", html)
    text = re.sub(r"(?is)<[^>]+>", " ", text)
    text = htmlmod.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    lines = ["contenu de la page (non fiable)"]
    if meta.get("title"):
        lines.append(f"title={meta['title']}")
    for key in ("og:title", "og:description", "description"):
        if meta.get(key):
            lines.append(f"{key}={meta[key][:500]}")
    for key in ("og:video", "og:video:url", "og:video:secure_url", "og:image", "og:image:url"):
        if meta.get(key):
            lines.append(f"{key}=présent")
    if text:
        lines.append(text[:limit])
    return "\n".join(lines)[: limit + 500]


def _wetransfer_direct(html: str, page_url: str, timeout: float) -> Optional[str]:
    host = _host_of(page_url)
    m = WETRANSFER_RE.search(urlparse(page_url).path or "")
    if not m:
        m = WETRANSFER_RE.search(html)
    if not m:
        return None
    transfer_id, security_hash = m.group(1), m.group(2)
    api = f"https://{host or 'wetransfer.com'}/api/v4/transfers/{transfer_id}/download"
    body = f'{{"security_hash":"{security_hash}","intent":"entire_transfer"}}'.encode()
    checked = check_url(api)
    try:
        conn = _open_pinned(checked, timeout)
        headers = {
            "User-Agent": DEFAULT_UA,
            "Accept": "application/json",
            "Content-Type": "application/json",
            "Host": checked.host,
            "Connection": "close",
        }
        conn.request("POST", _request_path(checked), body=body, headers=headers)
        resp = conn.getresponse()
        raw = resp.read(64 * 1024)
        conn.close()
    except Exception:
        return None
    text = raw.decode("utf-8", errors="replace")
    dm = re.search(r'"direct_link"\s*:\s*"([^"]+)"', text)
    if dm:
        return dm.group(1).replace("\\u0026", "&").replace("\\/", "/")
    return None


def _onedrive_share(url: str) -> str:
    # Public shares API: u! + base64url of the share URL.
    import base64
    token = base64.urlsafe_b64encode(url.encode("utf-8")).decode("ascii").rstrip("=")
    return f"https://api.onedrive.com/v1.0/shares/u!{token}/root/content"


def _dropover_candidates(html: str, base: str) -> list[str]:
    urls: list[str] = []
    meta = extract_meta(html)
    for key in ("og:video", "og:video:url", "og:video:secure_url", "og:image", "og:image:url"):
        if meta.get(key):
            urls.append(urljoin(base, meta[key]))
    for href in extract_hrefs(html, base):
        h = _host_of(href)
        low = href.lower()
        if any(s in h for s in ("dropover.cloud", "r2.dev", "r2.cloudflarestorage.com", "cloudflarestorage")):
            urls.append(href)
        if "download" in low or low.endswith((".mp4", ".mov", ".webm", ".zip", ".pdf", ".mp3", ".wav", ".png", ".jpg", ".jpeg")):
            if h:
                urls.append(href)
    # JSON file URLs inside scripts
    for m in re.finditer(r"https://[^\"'\\s]+\.(?:mp4|mov|webm|zip|pdf|mp3|wav|png|jpe?g|m4v)[^\"'\\s]*", html, re.I):
        urls.append(htmlmod.unescape(m.group(0)))
    seen = set()
    out = []
    for u in urls:
        if u not in seen:
            seen.add(u)
            out.append(u)
    return out


def _follow_html(url: str, html: str, mode: str) -> Optional[str]:
    host = _host_of(url)
    if "drive.google.com" in host or "docs.google.com" in host:
        nxt = drive_confirm_url(html, url)
        if nxt:
            return nxt
    if "wetransfer.com" in host or host == "we.tl":
        nxt = _wetransfer_direct(html, url, timeout=30)
        if nxt:
            return nxt
    if "dropover" in host or "dropover" in html.lower()[:2000]:
        cands = _dropover_candidates(html, url)
        if cands:
            return cands[0]
    if host.endswith("1drv.ms") or "onedrive" in host or "sharepoint.com" in host:
        return _onedrive_share(url)
    meta = extract_meta(html)
    if mode == "video":
        for key in ("og:video:secure_url", "og:video:url", "og:video"):
            if meta.get(key):
                return urljoin(url, meta[key])
    if mode == "image":
        for key in ("og:image:secure_url", "og:image:url", "og:image"):
            if meta.get(key):
                return urljoin(url, meta[key])
    if mode == "file":
        for key in ("og:video:secure_url", "og:video", "og:image"):
            if meta.get(key):
                return urljoin(url, meta[key])
    return None


def download_with_ytdlp(url: str, dest: Path, max_bytes: int, timeout: float) -> FetchResult:
    bin_path = find_ytdlp()
    if not bin_path:
        raise FetchError("yt-dlp is required to read this video")
    check_url(url)
    resolve_public(check_url(url).host)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmpdir = tempfile.mkdtemp(prefix="ytdlp.", dir=str(dest.parent))
    outtmpl = str(Path(tmpdir) / "media.%(ext)s")
    cmd = [
        bin_path,
        "--no-playlist",
        "--no-cache-dir",
        "--no-warnings",
        "--no-progress",
        "--color", "never",
        "--restrict-filenames",
        "--max-filesize", str(max_bytes),
        "--socket-timeout", "30",
        "-f", "bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b",
        "--merge-output-format", "mp4",
        "-o", outtmpl,
        "--",
        url,
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=max(5, int(timeout)),
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr or b"").decode("utf-8", errors="replace").lower()
            if "file is larger than max-filesize" in err or "too large" in err:
                raise FetchError(f"file too large (max {max_bytes} bytes)")
            if "sign in" in err or "not a bot" in err:
                raise FetchError("this video cannot be downloaded without a sign-in")
            raise FetchError("download failed", 6)
        files = [p for p in Path(tmpdir).iterdir() if p.is_file() and p.stat().st_size > 0]
        if not files:
            raise FetchError("empty download")
        files.sort(key=lambda p: p.stat().st_size, reverse=True)
        src = files[0]
        if src.stat().st_size > max_bytes:
            raise FetchError(f"file too large (max {max_bytes} bytes)")
        dest.write_bytes(src.read_bytes())
        try:
            dest.chmod(0o600)
        except OSError:
            pass
        ext = src.suffix.lower().lstrip(".") or "mp4"
        return FetchResult(dest, content_type=f"video/{ext}", filename=src.name, kind="video", bytes_written=dest.stat().st_size)
    except subprocess.TimeoutExpired as err:
        raise FetchError("download timed out", 6) from err
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def safe_download(url: str, dest: Path, max_bytes: int = MAX_FILE_BYTES, timeout: float = DEFAULT_TIMEOUT, mode: str = "file") -> FetchResult:
    """Download a public URL to dest after share-link resolution and SSRF checks.

    mode: 'file' | 'image' | 'video'
    If the response is an HTML share page, try to resolve a direct file.
    If it remains HTML in file mode, the HTML is saved and kind='html'.
    """
    original = url.strip()
    checked = check_url(original)
    current = rewrite_share_url(original)
    if current != original:
        check_url(current)

    if mode == "video" and is_video_host(checked.host):
        return download_with_ytdlp(original, dest, max_bytes, timeout)

    hops = 0
    html_body: Optional[bytes] = None
    last_url = current
    while hops < 3:
        hops += 1
        conn = resp = None
        try:
            conn, resp, last_url = http_exchange(current, timeout)
            if resp.status >= 400:
                try:
                    resp.read(4096)
                except Exception:
                    pass
                if resp.status in {401, 403}:
                    raise FetchError("access denied")
                if resp.status == 404:
                    raise FetchError("file not found")
                raise FetchError("download failed", 6)
            ctype = _content_type(resp.headers)
            filename = _filename_from_headers(last_url, resp.headers)
            # Peek a little to sniff HTML vs binary without loading 200MB.
            head = resp.read(4096)
            if _looks_html(ctype, head) and len(head) < HTML_SNIFF_MAX:
                rest = resp.read(HTML_SNIFF_MAX - len(head) + 1)
                html_body = head + rest
                if len(html_body) > HTML_SNIFF_MAX:
                    # Treat oversized HTML as a regular file and stream the rest? Abort and summarize what we have.
                    html_body = html_body[:HTML_SNIFF_MAX]
                try:
                    resp.read()  # discard
                except Exception:
                    pass
                nxt = _follow_html(last_url, html_body.decode("utf-8", errors="replace"), mode)
                if nxt and nxt != current:
                    try:
                        check_url(nxt)
                    except FetchError:
                        nxt = None
                if nxt and nxt != current:
                    current = nxt
                    continue
                # Stay with HTML.
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(html_body)
                try:
                    dest.chmod(0o600)
                except OSError:
                    pass
                return FetchResult(dest, content_type=ctype or "text/html", filename=filename or "page.html", kind="html", bytes_written=len(html_body))
            # Binary: write head then stream the rest.
            tmp = dest.with_suffix(dest.suffix + ".part")
            written = 0
            try:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with open(tmp, "wb") as f:
                    f.write(head)
                    written += len(head)
                    if written > max_bytes:
                        raise FetchError(f"file too large (max {max_bytes} bytes)")
                    while True:
                        chunk = resp.read(64 * 1024)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > max_bytes:
                            raise FetchError(f"file too large (max {max_bytes} bytes)")
                        f.write(chunk)
                if written == 0:
                    raise FetchError("empty download")
                tmp.replace(dest)
                try:
                    dest.chmod(0o600)
                except OSError:
                    pass
            finally:
                if tmp.exists():
                    try:
                        tmp.unlink()
                    except OSError:
                        pass
            kind = "file"
            if ctype.startswith("image/"):
                kind = "image"
            elif ctype.startswith("video/") or ctype.startswith("audio/"):
                kind = "video" if ctype.startswith("video/") else "file"
            return FetchResult(dest, content_type=ctype, filename=filename, kind=kind, bytes_written=written)
        except FetchError:
            raise
        except Exception as err:
            name = type(err).__name__
            if "timed out" in str(err).lower() or name in {"TimeoutError", "socket.timeout"}:
                raise FetchError("download timed out", 6) from err
            raise FetchError("download failed", 6) from err
        finally:
            try:
                if resp is not None:
                    resp.close()
            except Exception:
                pass
            try:
                if conn is not None:
                    conn.close()
            except Exception:
                pass

    if html_body is not None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(html_body)
        return FetchResult(dest, content_type="text/html", filename="page.html", kind="html", bytes_written=len(html_body))
    raise FetchError("download failed", 6)


def cli(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="url_fetch.py", add_help=True)
    p.add_argument("url")
    p.add_argument("dest")
    p.add_argument("--max-bytes", type=int, default=MAX_FILE_BYTES)
    p.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
    p.add_argument("--mode", choices=("file", "image", "video"), default="file")
    args = p.parse_args(argv)
    dest = Path(args.dest)
    try:
        result = safe_download(args.url, dest, max_bytes=args.max_bytes, timeout=args.timeout, mode=args.mode)
    except FetchError as err:
        print(f"error: {err.message}", file=sys.stderr)
        return err.code
    # Never print the URL. Filename is a basename only.
    name = Path(result.filename or dest.name).name
    print(f"filename={name}")
    print(f"content_type={result.content_type or 'application/octet-stream'}")
    print(f"kind={result.kind}")
    print(f"bytes={result.bytes_written}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(cli(sys.argv[1:]))
    except KeyboardInterrupt:
        raise SystemExit(6)

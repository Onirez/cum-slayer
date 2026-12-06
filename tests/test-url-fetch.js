'use strict';
// SSRF guards, share-link rewrites, and a few live public-URL checks.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const scripts = fs.existsSync(path.join(root, 'url_fetch.py'))
  ? root
  : path.join(root, 'scripts');
const fileSh = fs.existsSync(path.join(scripts, 'file.sh'))
  ? path.join(scripts, 'file.sh')
  : path.join(root, 'scripts', 'file.sh');
const imgSh = fs.existsSync(path.join(scripts, 'img.sh'))
  ? path.join(scripts, 'img.sh')
  : path.join(root, 'scripts', 'img.sh');
const vidSh = fs.existsSync(path.join(scripts, 'vid.sh'))
  ? path.join(scripts, 'vid.sh')
  : path.join(root, 'scripts', 'vid.sh');

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) {
    passed += 1;
    console.log(`PASS ${msg}`);
  } else {
    failed += 1;
    console.log(`FAIL ${msg}`);
  }
}

const py = (code) => spawnSync('python3', ['-c', code], {
  encoding: 'utf8',
  env: { ...process.env, PYTHONPATH: scripts },
  timeout: 15_000,
});

function pyCheck(code, msg) {
  const r = py(code);
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  ok(r.status === 0, `${msg}${r.status === 0 ? '' : ` (${out.slice(0, 200)})`}`);
}

pyCheck(`
from url_fetch import is_blocked_ip
assert is_blocked_ip('127.0.0.1')
assert is_blocked_ip('10.0.0.1')
assert is_blocked_ip('172.16.0.1')
assert is_blocked_ip('192.168.1.1')
assert is_blocked_ip('169.254.169.254')
assert is_blocked_ip('100.64.1.1')
assert is_blocked_ip('::1')
assert is_blocked_ip('fc00::1')
assert is_blocked_ip('fe80::1')
assert is_blocked_ip('ff02::1')
assert is_blocked_ip('::ffff:127.0.0.1')
assert not is_blocked_ip('8.8.8.8')
assert not is_blocked_ip('1.1.1.1')
`, 'blocks private, loopback, metadata, CGNAT and IPv6 ULA/link-local/multicast');

pyCheck(`
from url_fetch import check_url, FetchError
for url in [
    'http://127.0.0.1/x', 'http://localhost/x', 'http://[::1]/x',
    'http://169.254.169.254/latest', 'http://192.168.0.5/',
    'http://2130706433/', 'http://0x7f000001/',
    'ftp://example.com/a', 'https://user:pass@example.com/a',
    'https://example.com:8443/a', 'file:///etc/passwd',
]:
    try:
        check_url(url)
    except FetchError:
        continue
    raise SystemExit('should have rejected ' + url)
check_url('https://example.com/a.pdf')
check_url('http://example.com/a.pdf')
`, 'check_url rejects unsafe URLs and allows public http(s)');

pyCheck(`
from url_fetch import rewrite_share_url
d = rewrite_share_url('https://www.dropbox.com/s/abc/file.pdf?dl=0')
assert 'dl=1' in d and 'dl=0' not in d
g = rewrite_share_url('https://drive.google.com/file/d/FILEID123/view?usp=sharing')
assert g == 'https://drive.google.com/uc?export=download&id=FILEID123'
doc = rewrite_share_url('https://docs.google.com/document/d/DOCID/edit')
assert doc.endswith('/export?format=txt')
`, 'rewrites Dropbox dl=1 and Google Drive/Docs export URLs');

pyCheck(`
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
import url_fetch

def response(status, headers, body):
    result = Mock(status=status, headers=headers)
    result.getheader.side_effect = headers.get
    result.read.side_effect = BytesIO(body).read
    return result

html_body = b'<html>' + b'x' * 9000
with TemporaryDirectory() as work:
    for max_bytes, preview_bytes in [(1024, 1024), (32768, 8192)]:
        redirect = response(302, {'Location': '/page'}, b'ignored')
        page = response(200, {'Content-Type': 'text/html'}, html_body)
        redirect_conn = Mock()
        redirect_conn.getresponse.return_value = redirect
        page_conn = Mock()
        page_conn.getresponse.return_value = page
        dest = Path(work) / 'preview'
        open_pinned = patch.object(url_fetch, '_open_pinned', side_effect=[redirect_conn, page_conn])
        with patch.object(url_fetch, 'HTML_SNIFF_MAX', 8192), open_pinned:
            result = url_fetch.safe_download('https://example.test/', dest, max_bytes=max_bytes)
        redirect.read.assert_not_called()
        redirect.close.assert_called_once_with()
        page.close.assert_called_once_with()
        assert sum(call.args[0] for call in page.read.call_args_list) == preview_bytes
        assert result.bytes_written == preview_bytes
        assert dest.read_bytes() == html_body[:preview_bytes]

    dest = Path(work) / 'oversized'
    url = 'https://example.test/binary'
    binary = response(200, {'Content-Type': 'application/octet-stream'}, bytes(2048))
    with patch.object(url_fetch, 'http_exchange', return_value=(Mock(), binary, url)):
        try:
            url_fetch.safe_download(url, dest, max_bytes=1024)
        except url_fetch.FetchError as error:
            assert 'file too large' in str(error)
        else:
            raise AssertionError('oversized download was accepted')
    assert sum(call.args[0] for call in binary.read.call_args_list) == 1025
    assert not dest.exists() and not dest.with_suffix('.part').exists()
`, 'closes redirect bodies and bounds HTML and binary reads');

function runTool(script, args, extraEnv = {}, timeout = 20_000) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urlfetch-'));
  const r = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    timeout,
    env: {
      ...process.env,
      FILE_CACHE_DIR: path.join(tmp, 'file'),
      IMG_CACHE_DIR: path.join(tmp, 'img'),
      VID_CACHE_DIR: path.join(tmp, 'vid'),
      ...extraEnv,
    },
  });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  return r;
}

const ssrf = [
  ['http://127.0.0.1/secret', 'loopback'],
  ['http://localhost/secret', 'localhost'],
  ['http://169.254.169.254/latest/meta-data/', 'metadata'],
];
for (const [url, label] of ssrf) {
  for (const [name, script] of [['file.sh', fileSh], ['img.sh', imgSh], ['vid.sh', vidSh]]) {
    const r = runTool(script, [url]);
    ok(
      r.status !== 0
        && /error:/.test(r.stderr)
        && !r.stdout.includes(url)
        && !r.stderr.includes(url),
      `${name} rejects ${label} and does not print the url`,
    );
  }
}

if (process.argv.includes('--live')) {
  // Live public examples. Failures are reported but do not skip silently.
  const liveTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urlfetch-live-'));
  function live(script, args, timeout, env = {}) {
    return spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      timeout,
      env: {
        ...process.env,
        FILE_CACHE_DIR: path.join(liveTmp, 'file'),
        IMG_CACHE_DIR: path.join(liveTmp, 'img'),
        VID_CACHE_DIR: path.join(liveTmp, 'vid'),
        YT_DLP: process.env.YT_DLP || '/workspace/venv-yt/bin/yt-dlp',
        ...env,
      },
    });
  }

  const pdf = live(fileSh, ['https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf'], 90_000);
  ok(
    pdf.status === 0
      && /filename=/.test(pdf.stdout)
      && (/pdf/i.test(pdf.stdout) || /Dummy PDF/i.test(pdf.stdout) || /%PDF/.test(pdf.stdout) || /kind=pdf/.test(pdf.stdout)),
    `file.sh reads a direct public PDF${pdf.status === 0 ? '' : ` (${(pdf.stderr || pdf.stdout || '').trim().slice(0, 200)})`}`,
  );
  ok(!pdf.stdout.includes('w3.org') && !pdf.stderr.includes('w3.org'), 'direct PDF extract does not print the source url');

  const drive = live(fileSh, ['https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'], 90_000);
  ok(
    drive.status === 0 && /filename=/.test(drive.stdout) && drive.stdout.length > 40,
    `file.sh reads a public Google Drive file${drive.status === 0 ? '' : ` (${(drive.stderr || drive.stdout || '').trim().slice(0, 220)})`}`,
  );

  const dropbox = live(fileSh, ['https://www.dropbox.com/s/u0bdw1igb49q2bu/Getting%20Started.pdf?dl=0'], 90_000);
  ok(
    dropbox.status === 0 && /filename=/.test(dropbox.stdout),
    `file.sh reads a public Dropbox file${dropbox.status === 0 ? '' : ` (${(dropbox.stderr || dropbox.stdout || '').trim().slice(0, 220)})`}`,
  );

  const mp4 = live(vidSh, ['https://media.w3.org/2010/05/sintel/trailer.mp4'], 150_000, { VID_TOTAL_TIMEOUT: '120', VID_DOWNLOAD_TIMEOUT: '60' });
  ok(
    mp4.status === 0 && /duration_s=/.test(mp4.stdout) && /frames=/.test(mp4.stdout),
    `vid.sh reads a public mp4${mp4.status === 0 ? '' : ` (${(mp4.stderr || mp4.stdout || '').trim().slice(0, 220)})`}`,
  );

  const yt = live(vidSh, ['https://www.youtube.com/watch?v=jNQXAC9IVRw'], 150_000, { VID_TOTAL_TIMEOUT: '120', VID_DOWNLOAD_TIMEOUT: '60' });
  const ytOk = yt.status === 0 && /duration_s=/.test(yt.stdout);
  const ytBlocked = /sign-in/.test(yt.stderr || '');
  ok(
    ytOk || ytBlocked,
    ytOk
      ? 'vid.sh reads a short public YouTube video'
      : `vid.sh reports YouTube sign-in honestly (${(yt.stderr || yt.stdout || '').trim().slice(0, 180)})`,
  );

  try { fs.rmSync(liveTmp, { recursive: true, force: true }); } catch { /* ignore */ }
} else {
  console.log('SKIP public URL probes (npm run test:urls:live)');
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

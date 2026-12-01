#!/usr/bin/env python3
"""
Build the data for the MUSIA annotation site.

1. Downloads each team's submission zip from Google Drive (IDs in config/runs.json).
2. Pulls out only the ENGLISH story images (eng_story_XXXX_N.*), whatever folder
   name the team used (english/, English/, Eng_result/, ...).
3. Resizes + recompresses them to JPEG so the site stays light.
4. Attaches story text (from config/stories/*.txt, or from any eng_story_XXXX.txt
   found inside the zips).
5. Writes docs/data/manifest.json + docs/data/img/<run_code>/<story>_<n>.jpg

Usage:
    pip install gdown pillow
    python scripts/prepare_data.py                      # download + build
    python scripts/prepare_data.py --zips-dir my_zips   # use zips you already downloaded
    python scripts/prepare_data.py --story-list config/story_list.txt   # only these stories
"""
import argparse
import io
import os
import json
import re
import shutil
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent

# eng_story_0108_3.jpg / Eng-Story-108-3.png / eng_story0108_03.jpeg ...
IMG_RE = re.compile(r"eng(?:lish)?[_\- ]?story[_\- ]?(\d+)[_\- ](\d+)\.(?:jpe?g|png|webp|bmp)$", re.I)
# fallback: <english-ish folder>/.../0108_3.png  or  story_0108/3.png
ENG_DIR_RE = re.compile(r"(^|/)(eng|english|en)([_\- ]?(result|results|images|stories|story))?(/|$)", re.I)
LOOSE_IMG_RE = re.compile(r"(?:story[_\- ]?)?(\d+)[_\-/ ](?:img[_\- ]?|image[_\- ]?)?(\d+)\.(?:jpe?g|png|webp|bmp)$", re.I)
TXT_RE = re.compile(r"eng(?:lish)?[_\- ]?story[_\- ]?(\d+)\.txt$", re.I)


def story_id(num: str) -> str:
    return f"eng_story_{int(num):04d}"


def download(run, cache: Path) -> Path:
    dest = cache / f"{run['code']}.zip"
    if dest.exists() and zipfile.is_zipfile(dest):
        print(f"  cached: {dest.name}")
        return dest
    try:
        import gdown
    except ImportError:
        sys.exit("gdown is not installed: pip install gdown")
    print(f"  downloading {run['name']} ({run['drive_id']}) ...")
    out = gdown.download(id=run["drive_id"], output=str(dest), quiet=False)
    if not out or not zipfile.is_zipfile(dest):
        sys.exit(
            f"Could not download {run['name']}. Make sure the file is shared as "
            f"'Anyone with the link can view', or download it manually into --zips-dir as {run['code']}.zip"
        )
    return dest


def find_local_zip(run, zips_dir: Path):
    for cand in (zips_dir / f"{run['code']}.zip", zips_dir / run.get("file", "")):
        if cand.is_file():
            return cand
    return None


def classify(member: str):
    """Return (kind, story_id, idx) for an English image / story text, else None."""
    name = member.replace("\\", "/")
    if "__MACOSX" in name or name.endswith("/"):
        return None
    base = name.rsplit("/", 1)[-1]
    if base.startswith("."):
        return None
    m = IMG_RE.search(base)
    if m:
        return ("img", story_id(m.group(1)), int(m.group(2)))
    m = TXT_RE.search(base)
    if m:
        return ("txt", story_id(m.group(1)), 0)
    # Fallback: generic names inside an English folder
    if ENG_DIR_RE.search(name.rsplit("/", 1)[0] if "/" in name else ""):
        tail = "/".join(name.split("/")[-2:])
        m = LOOSE_IMG_RE.search(tail)
        if m:
            return ("img", story_id(m.group(1)), int(m.group(2)))
    return None


def _winzip_aes_read(fp, info, pwd: bytes) -> bytes:
    """Decrypt one WinZip-AES (method 99) member using only hashlib + cryptography."""
    import hashlib, hmac, struct, zlib
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    # AES extra field 0x9901: version(2) vendor(2) strength(1) method(2)
    ex, strength, method = info.extra, None, None
    i = 0
    while i + 4 <= len(ex):
        hid, ln = struct.unpack("<HH", ex[i:i + 4])
        if hid == 0x9901:
            strength = ex[i + 8]
            method = struct.unpack("<H", ex[i + 9:i + 11])[0]
        i += 4 + ln
    if strength is None:
        raise RuntimeError("not a WinZip AES entry")
    klen, slen = {1: (16, 8), 2: (24, 12), 3: (32, 16)}[strength]
    fp.seek(info.header_offset)
    hdr = fp.read(30)
    nlen, elen = struct.unpack("<HH", hdr[26:30])
    fp.seek(info.header_offset + 30 + nlen + elen)
    blob = fp.read(info.compress_size)
    salt, verifier, data, mac = blob[:slen], blob[slen:slen + 2], blob[slen + 2:-10], blob[-10:]
    dk = hashlib.pbkdf2_hmac("sha1", pwd, salt, 1000, 2 * klen + 2)
    k_enc, k_mac, pv = dk[:klen], dk[klen:2 * klen], dk[2 * klen:]
    if pv != verifier:
        raise RuntimeError("wrong password for story zip")
    if hmac.new(k_mac, data, hashlib.sha1).digest()[:10] != mac:
        raise RuntimeError(f"integrity check failed for {info.filename}")
    ecb = Cipher(algorithms.AES(k_enc), modes.ECB()).encryptor()
    nblocks = (len(data) + 15) // 16
    stream = ecb.update(b"".join((n + 1).to_bytes(16, "little") for n in range(nblocks)))
    plain = bytes(a ^ b for a, b in zip(data, stream))
    if method == 8:
        return zlib.decompress(plain, -15)
    if method == 0:
        return plain
    raise RuntimeError(f"unsupported compression {method} in {info.filename}")


def iter_zip_texts(path: Path, pwd):
    """Yield (name, bytes) for .txt members; handles plain, ZipCrypto and WinZip-AES zips."""
    with zipfile.ZipFile(path) as zf, open(path, "rb") as fp:
        for info in zf.infolist():
            if not info.filename.lower().endswith(".txt"):
                continue
            if info.compress_type == 99:
                if not pwd:
                    sys.exit("Story zip is password-protected: pass --stories-zip-password or set STORIES_ZIP_PASSWORD")
                yield info.filename, _winzip_aes_read(fp, info, pwd)
            else:
                yield info.filename, zf.read(info, pwd=pwd)


def save_image(data: bytes, dest: Path, max_side: int, quality: int):
    im = Image.open(io.BytesIO(data))
    im = ImageOps.exif_transpose(im)
    if im.mode not in ("RGB", "L"):
        bg = Image.new("RGB", im.size, (255, 255, 255))
        im = im.convert("RGBA")
        bg.paste(im, mask=im.split()[-1])
        im = bg
    im.thumbnail((max_side, max_side), Image.LANCZOS)
    dest.parent.mkdir(parents=True, exist_ok=True)
    im.convert("RGB").save(dest, "JPEG", quality=quality, optimize=True, progressive=True)


def unwrap(text: str) -> str:
    """Join hard-wrapped lines (stories were copied from PDFs) but keep paragraph breaks."""
    out = []
    for line in text.replace("\r\n", "\n").split("\n"):
        line = line.strip()
        if not line:
            if out and out[-1] != "":
                out.append("")
            continue
        if out and out[-1] and not re.search(r'[.!?:"\u201d\u2019)]$', out[-1]) and not line[:1].isupper():
            out[-1] += " " + line
        elif out and out[-1] and not re.search(r'[.!?:"\u201d\u2019)]$', out[-1]):
            out[-1] += " " + line
        else:
            out.append(line)
    return "\n".join(out).strip()


def read_text(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            return raw.decode(enc).strip()
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace").strip()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", default=ROOT / "config/runs.json", type=Path)
    ap.add_argument("--stories-dir", default=ROOT / "config/stories", type=Path,
                    help="Folder of eng_story_XXXX.txt files (story text shown to annotators)")
    ap.add_argument("--stories-zip",
                    help="Optional zip with eng_story_XXXX.txt files: a local path OR a Google Drive file ID")
    ap.add_argument("--stories-zip-password", default=os.environ.get("STORIES_ZIP_PASSWORD"),
                    help="Password of --stories-zip (or env STORIES_ZIP_PASSWORD)")
    ap.add_argument("--story-list", type=Path,
                    help="Optional text file, one story id per line (e.g. eng_story_0006 or 6) - only these are annotated")
    ap.add_argument("--zips-dir", type=Path, help="Use zips already on disk instead of downloading")
    ap.add_argument("--cache", default=ROOT / ".cache/zips", type=Path)
    ap.add_argument("--out", default=ROOT / "docs/data", type=Path)
    ap.add_argument("--max-side", default=768, type=int, help="Longest image side in px (default 768)")
    ap.add_argument("--quality", default=80, type=int, help="JPEG quality (default 80)")
    args = ap.parse_args()

    runs = json.loads(args.runs.read_text())["runs"]
    wanted = None
    if args.story_list:
        wanted = set()
        for line in args.story_list.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#"):
                m = re.search(r"(\d+)", line)
                if m:
                    wanted.add(story_id(m.group(1)))
        print(f"Restricting to {len(wanted)} stories from {args.story_list}")

    img_out = args.out / "img"
    if img_out.exists():
        shutil.rmtree(img_out)
    args.cache.mkdir(parents=True, exist_ok=True)

    stories = {}       # sid -> {"text": str|None, "runs": {code: [paths]}}
    zip_texts = {}     # sid -> text found inside a zip
    report = []

    for run in runs:
        print(f"\n[{run['code']}] {run['name']}")
        zp = find_local_zip(run, args.zips_dir) if args.zips_dir else None
        if zp is None:
            zp = download(run, args.cache)
        found = {}
        with zipfile.ZipFile(zp) as zf:
            for info in zf.infolist():
                c = classify(info.filename)
                if not c:
                    continue
                kind, sid, idx = c
                if wanted is not None and sid not in wanted:
                    continue
                if kind == "txt":
                    zip_texts.setdefault(sid, read_text(zf.read(info)))
                    continue
                if (sid, idx) in found:  # duplicate (e.g. png + jpg of same frame)
                    continue
                rel = f"img/{run['code']}/{sid.split('_')[-1]}_{idx}.jpg"
                try:
                    save_image(zf.read(info), args.out / rel, args.max_side, args.quality)
                except Exception as e:  # corrupt image - skip but report
                    print(f"  ! skipped {info.filename}: {e}")
                    continue
                found[(sid, idx)] = rel
        per_story = {}
        for (sid, idx), rel in sorted(found.items()):
            per_story.setdefault(sid, []).append(rel)
        for sid, rels in per_story.items():
            stories.setdefault(sid, {"text": None, "runs": {}})["runs"][run["code"]] = rels
        report.append((run["code"], run["name"], len(per_story), len(found)))
        print(f"  {len(per_story)} English stories, {len(found)} images")
        if not found:
            print("  ! No English images matched. Check the zip's folder/file naming and adjust IMG_RE.")

    # Optional zip of story texts (e.g. the English test-set zip)
    if args.stories_zip:
        sz = Path(args.stories_zip)
        if not sz.is_file():
            sz = download({"code": "stories", "name": "story texts", "drive_id": args.stories_zip}, args.cache)
        pwd = args.stories_zip_password.encode() if args.stories_zip_password else None
        n_txt = 0
        for name, raw in iter_zip_texts(sz, pwd):
            c = classify(name)
            if c and c[0] == "txt":
                zip_texts[c[1]] = unwrap(read_text(raw))  # test-set text overrides team zips
                n_txt += 1
        print(f"\nStory texts read from {sz.name}: {n_txt}")

    # Story text: config/stories/ wins over text found in zips
    for sid, st in stories.items():
        num = sid.split("_")[-1]
        for cand in (args.stories_dir / f"{sid}.txt", args.stories_dir / f"{num}.txt",
                     args.stories_dir / f"{int(num)}.txt"):
            if cand.is_file():
                st["text"] = unwrap(read_text(cand.read_bytes()))
                break
        if st["text"] is None:
            st["text"] = zip_texts.get(sid)

    manifest = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "criteria": ["visual_quality", "relevance", "consistency"],
        "runs": [r["code"] for r in runs],
        "stories": [{"id": sid, "text": stories[sid]["text"], "runs": stories[sid]["runs"]}
                    for sid in sorted(stories)],
    }
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1))

    missing_text = [s["id"] for s in manifest["stories"] if not s["text"]]
    print("\n==== Summary ====")
    for code, name, ns, ni in report:
        print(f"{code}  {name:<22} {ns:>4} stories  {ni:>5} images")
    print(f"Total stories: {len(manifest['stories'])}")
    if missing_text:
        print(f"! {len(missing_text)} stories have no text yet - add eng_story_XXXX.txt files to {args.stories_dir}")
        print("  e.g. " + ", ".join(missing_text[:8]) + (" ..." if len(missing_text) > 8 else ""))
    print(f"Wrote {args.out / 'manifest.json'}")


if __name__ == "__main__":
    main()

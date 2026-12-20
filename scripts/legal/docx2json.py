"""Convert VirtFlirt legal .docx files into compact JSON blocks for the web app.

Usage: python3 -I scripts/legal/docx2json.py <Website_Policies dir> apps/web/content/legal
After regeneration, re-check apps/web/content/legal/legal-information.json: the
"API and Telegram Bot Integration Terms" list item has no hyperlink in the source
and is linked to /legal/api-and-bot-terms by hand.
Blocks: {"t":"h2","x":str} | {"t":"p"|"li","r":[[text, bold(0/1), href|None], ...]}
        | {"t":"table","rows":[[cell,...],...]}
"""
import json
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

SLUGS = {
    "01": "legal-information",
    "02": "terms-of-service",
    "03": "privacy",
    "04": "cookies",
    "05": "billing-refunds",
    "06": "acceptable-use",
    "07": "community-guidelines",
    "08": "age-and-child-safety",
    "09": "content-removal",
    "10": "complaints-and-appeals",
    "11": "copyright",
    "12": "ai-transparency",
    "13": "synthetic-content-statement",
    "14": "withdrawal-form",
    "15": "api-and-bot-terms",
}


def norm_href(h):
    h = h.strip()
    m = re.match(r"^https?://(www\.)?virtflirt\.ai(/.*)?$", h)
    if m:
        path = (m.group(2) or "/").rstrip("/") or "/"
        return path
    return h


def runs_of(p, rels):
    out = []

    def add(text, bold, href):
        if not text:
            return
        if out and out[-1][1] == bold and out[-1][2] == href:
            out[-1][0] += text
        else:
            out.append([text, bold, href])

    def walk(node, href):
        for ch in node:
            if ch.tag == W + "hyperlink":
                rid = ch.get(R + "id")
                walk(ch, norm_href(rels.get(rid, "")) if rid else href)
            elif ch.tag == W + "r":
                rpr = ch.find(W + "rPr")
                bold = 0
                if rpr is not None:
                    b = rpr.find(W + "b")
                    if b is not None and b.get(W + "val") not in ("0", "false"):
                        bold = 1
                txt = ""
                for t in ch:
                    if t.tag == W + "t":
                        txt += t.text or ""
                    elif t.tag == W + "tab":
                        txt += " "
                    elif t.tag in (W + "br", W + "cr"):
                        txt += "\n"
                add(txt, bold, href)
            elif ch.tag in (W + "smartTag", W + "ins", W + "sdt", W + "sdtContent"):
                walk(ch, href)

    walk(p, None)
    # trim
    if out:
        out[0][0] = out[0][0].lstrip()
        out[-1][0] = out[-1][0].rstrip()
    return [r for r in out if r[0]]


def text_of(node):
    return "".join(t.text or "" for t in node.iter(W + "t")).strip()


def convert(path):
    z = zipfile.ZipFile(path)
    rels = {}
    rx = ET.fromstring(z.read("word/_rels/document.xml.rels"))
    for rel in rx:
        rels[rel.get("Id")] = rel.get("Target")
    body = ET.fromstring(z.read("word/document.xml")).find(W + "body")
    title = None
    blocks = []
    for el in body:
        if el.tag == W + "tbl":
            rows = []
            for tr in el.iter(W + "tr"):
                rows.append([" ".join(text_of(p) for p in tc.iter(W + "p")).strip() for tc in tr.findall(W + "tc")])
            blocks.append({"t": "table", "rows": rows})
            continue
        if el.tag != W + "p":
            continue
        ppr = el.find(W + "pPr")
        style = None
        is_li = False
        if ppr is not None:
            ps = ppr.find(W + "pStyle")
            style = ps.get(W + "val") if ps is not None else None
            is_li = ppr.find(W + "numPr") is not None
        runs = runs_of(el, rels)
        plain = "".join(r[0] for r in runs).strip()
        if not plain:
            continue
        if style == "Heading1":
            title = plain
            continue
        if style and style.startswith("Heading"):
            blocks.append({"t": "h2", "x": plain})
            continue
        if is_li:
            blocks.append({"t": "li", "r": runs})
        else:
            blocks.append({"t": "p", "r": runs})
    version = None
    if blocks and blocks[0]["t"] == "p":
        first = "".join(r[0] for r in blocks[0]["r"])
        m = re.match(r"^Version:\s*(.+)$", first)
        if m:
            version = m.group(1).strip()
            blocks = blocks[1:]
    return title, version, blocks


def main():
    src, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    for name in sorted(os.listdir(src)):
        if not name.endswith(".docx"):
            continue
        num = name[:2]
        slug = SLUGS[num]
        title, version, blocks = convert(os.path.join(src, name))
        doc = {"slug": slug, "title": title, "version": version, "blocks": blocks}
        with open(os.path.join(out, slug + ".json"), "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        print(slug, title, version, len(blocks))


if __name__ == "__main__":
    main()

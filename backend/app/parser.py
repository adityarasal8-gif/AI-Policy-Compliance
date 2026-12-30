from __future__ import annotations

import re
from email import policy
from email.parser import BytesParser
from html import unescape
from io import BytesIO



def _strip_html_tags(value: str) -> str:
    no_tags = re.sub(r"<[^>]+>", " ", value)
    clean = re.sub(r"\s+", " ", unescape(no_tags)).strip()
    return clean


def _extract_email_text(data: bytes) -> str:
    message = BytesParser(policy=policy.default).parsebytes(data)
    parts: list[str] = []

    if message.is_multipart():
        for part in message.walk():
            content_type = part.get_content_type()
            if part.is_attachment() or content_type not in {"text/plain", "text/html"}:
                continue
            try:
                payload = part.get_content()
            except LookupError:
                continue
            if not isinstance(payload, str):
                continue
            parts.append(_strip_html_tags(payload) if content_type == "text/html" else payload.strip())
    else:
        payload = message.get_content()
        if isinstance(payload, str):
            content_type = message.get_content_type()
            parts.append(_strip_html_tags(payload) if content_type == "text/html" else payload.strip())

    subject = str(message.get("subject", "")).strip()
    sender = str(message.get("from", "")).strip()
    recipient = str(message.get("to", "")).strip()
    header_block = "\n".join(line for line in [f"Subject: {subject}" if subject else "", f"From: {sender}" if sender else "", f"To: {recipient}" if recipient else ""] if line)
    body = "\n\n".join(part for part in parts if part).strip()
    return "\n\n".join(part for part in [header_block, body] if part).strip()


def pdf_page_text(raw: str) -> str:
    # Word processors often hard-wrap every line and split words at column edges.
    raw = re.sub(r"(?<=[a-z])-[ \t]*\n[ \t]*(?=[a-z])", "", raw.replace("\f", "\n"))
    raw = re.sub(r"[ \t]+", " ", raw)
    # A lowercase first sentence after a salutation starts a new paragraph.
    raw = re.sub(r"(?im)^((?:hi|hey|hello|dear|good (?:morning|afternoon|evening))\b[^,\n]{0,64},) *\n(?=\S)",
                 r"\1\n\n", raw)
    return re.sub(r"(?<=[^\n.!?:])[ ]*\n *(?=[a-z0-9(])", " ", raw).strip()


def extract_text_from_bytes(data: bytes, filename: str | None = None) -> str:
    name = (filename or "").lower()

    if name.endswith((".txt", ".md")):
        return data.decode("utf-8", errors="strict")

    if name.endswith((".html", ".htm")):
        return _strip_html_tags(data.decode("utf-8", errors="strict"))

    if name.endswith(".eml"):
        return _extract_email_text(data)

    if name.endswith(".pdf"):
        from pypdf import PdfReader

        reader = PdfReader(BytesIO(data))
        if reader.is_encrypted or len(reader.pages) > 150:
            raise ValueError("Use an unencrypted PDF of at most 150 pages.")
        pages = [pdf_page_text(page.extract_text() or "") for page in reader.pages]
        return "\f".join(pages)

    if name.endswith(".docx"):
        from zipfile import ZipFile
        from docx import Document

        with ZipFile(BytesIO(data)) as archive:
            if len(archive.infolist()) > 1000 or sum(f.file_size for f in archive.infolist()) > 20_000_000:
                raise ValueError("DOCX exceeds extraction limits.")
        document = Document(BytesIO(data))
        parts = [p.text for p in document.paragraphs]
        parts.extend(" ".join(cell.text for cell in row.cells) for table in document.tables for row in table.rows)
        return "\n".join(parts).strip()

    raise ValueError("Unsupported file type.")

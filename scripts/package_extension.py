"""Bundle only the compiled Manifest V3 extension into the website release."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1] / "dist"
with ZipFile(root / "web" / "complylens-extension.zip", "w", ZIP_DEFLATED) as archive:
    for filename in ("manifest.json", "background.js", "content.js", "popup.html", "popup.js", "popup.css", "favicon.svg"):
        archive.write(root / "extension" / filename, filename)

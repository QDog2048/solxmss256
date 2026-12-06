#!/usr/bin/env python3
"""Removes the typesetting tool's name and version from the PDF: a small fingerprint
that could link it to other documents. Same-length replacement (the xref table stays valid),
in the Info dictionary and in the XMP, both stored in plain text."""
import re, sys

path = sys.argv[1]
data = open(path, "rb").read()
pat = re.compile(rb"Typst [0-9][0-9.]*")
hits = pat.findall(data)
if len(hits) != 2:
    sys.exit(f"expected 2 mentions of the tool, found {len(hits)}: check the PDF by hand")
data = pat.sub(lambda m: b"SafeVaultQ".ljust(len(m.group(0)), b" ")[: len(m.group(0))], data)
open(path, "wb").write(data)
print("metadata: tool removed")

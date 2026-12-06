#!/bin/sh
# Compiles the technical paper and publishes it to the site (served at /papers/...).
set -e
cd "$(dirname "$0")"
typst compile main.typ ../app/public/papers/safevaultq-technical-paper-v1.pdf
python3 strip-metadata.py ../app/public/papers/safevaultq-technical-paper-v1.pdf

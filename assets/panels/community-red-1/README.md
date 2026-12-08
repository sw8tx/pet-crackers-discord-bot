# Pet Crackers — Red and white banner source

Each 1200 × 400 WebP asset is a separate, deterministic illustration for the correspondingly named Discord component. The generator is stored compressed as `scripts/redwhite_generate.py.gz` to keep the repository small; decompress with `gzip -dc scripts/redwhite_generate.py.gz > render.py`, then run `python render.py` with Pillow 11.3.0. The output uses only project artwork and text, no Discord token or external service. Avoid replacing earlier immutable asset versions.

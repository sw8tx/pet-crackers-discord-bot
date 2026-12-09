#!/usr/bin/env python3
"""Deterministic Pet Crackers fluffy Discord invite emoji asset + integrity manifest."""
import hashlib
import io
import json
from pathlib import Path
import cairosvg
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets/emotes/pet-crackers-status-1"
OUT.mkdir(parents=True, exist_ok=True)
SVG = r'''<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<defs>
<linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#bfb3ff"/><stop offset=".48" stop-color="#9384f0"/><stop offset="1" stop-color="#5a51c4"/></linearGradient>
<linearGradient id="w" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fffdfa"/><stop offset="1" stop-color="#e7e4ff"/></linearGradient>
<linearGradient id="r" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ffe2f8"/><stop offset="1" stop-color="#d28edb"/></linearGradient>
</defs>
<path d="M52 73 Q31 83 26 117 L22 163 Q19 187 35 201 Q48 214 72 211 L90 206 Q126 229 166 208 L188 214 Q214 219 228 198 Q238 183 229 151 L224 116 Q216 78 193 74 L178 66 Q164 48 151 55 L131 63 Q111 61 91 56 Q69 49 58 67Z" fill="#382244" stroke="#382244" stroke-width="12" stroke-linejoin="round"/>
<path d="M49 73 Q34 87 30 120 L27 162 Q25 188 42 198 Q52 204 73 201 L91 195 Q126 218 164 198 L187 205 Q213 211 222 190 Q230 176 221 146 L215 116 Q210 82 191 80 L176 72 Q161 53 150 62 L132 70 Q112 67 92 62 Q71 55 60 75Z" fill="url(#w)" stroke="#fff5ed" stroke-width="5" stroke-linejoin="round"/>
<path d="M50 85 Q35 98 37 129 L34 164 Q32 181 46 191 Q57 199 73 192 L93 183 Q126 206 163 186 L189 198 Q212 201 215 183 L208 132 Q208 103 187 93 L175 81 Q163 66 151 75 L133 82 Q103 73 83 73 Q64 69 50 85Z" fill="url(#p)" stroke="#432b73" stroke-width="8" stroke-linejoin="round"/>
<path d="M46 102 Q58 76 90 84 Q116 94 130 90" stroke="#eee7ff" stroke-width="12" fill="none" opacity=".8" stroke-linecap="round"/>
<path d="M72 111 Q126 98 182 111 Q196 132 190 156 Q184 168 160 167 L141 156 Q126 168 107 156 L92 167 Q66 171 62 157 Q60 130 72 111Z" fill="url(#w)" stroke="#422b70" stroke-width="8" stroke-linejoin="round"/>
<ellipse cx="99" cy="138" rx="8" ry="12" fill="#453b8c"/><ellipse cx="153" cy="138" rx="8" ry="12" fill="#453b8c"/>
<ellipse cx="96" cy="134" rx="3" ry="4" fill="white"/><ellipse cx="150" cy="134" rx="3" ry="4" fill="white"/>
<path d="M118 151 Q126 158 134 151" stroke="#ab6fbf" stroke-width="4" stroke-linecap="round" fill="none"/>
<circle cx="177" cy="58" r="29" fill="#382244"/><circle cx="177" cy="58" r="25" fill="#fff4ef"/>
<circle cx="177" cy="58" r="21" fill="url(#r)" stroke="#a5579e" stroke-width="3"/>
<ellipse cx="177" cy="66" rx="10" ry="8" fill="#ae56ba"/>
<ellipse cx="164" cy="51" rx="4.7" ry="6.4" fill="#ae56ba"/>
<ellipse cx="175" cy="47" rx="4.7" ry="6.4" fill="#ae56ba"/>
<ellipse cx="187" cy="51" rx="4.7" ry="6.4" fill="#ae56ba"/>
</svg>'''
rendered = cairosvg.svg2png(bytestring=SVG.encode(),output_width=512,output_height=512)
icon = Image.open(io.BytesIO(rendered)).convert('RGBA').resize((128,128),Image.Resampling.LANCZOS)
filename = OUT / "pc_discord_invite.webp"
icon.save(filename, format='WEBP', lossless=True, method=6)
raw = filename.read_bytes()
assert raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
assert int.from_bytes(raw[4:8], "little") + 8 == len(raw)
assert len(raw) <= 256 * 1024
manifest = {"schema":1,"version":"pet-crackers-status-1","emojis":[{
    "name":"pc_discord_invite","file":"pc_discord_invite.webp",
    "sha256":hashlib.sha256(raw).hexdigest(),"bytes":len(raw)
}]}
(ROOT / "bot/emoji-presence-manifest.json").write_text(json.dumps(manifest,indent=2)+"\n")
print("Rendered verified custom Discord invite emoji:",len(raw),"bytes")

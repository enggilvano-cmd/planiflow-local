"""Gera 'PlaniFlow Algarismos': os dígitos 0-9 da DM Sans com largura única.

Fonte de origem: o mesmo arquivo variável que o app já usa (fontsource), para
que o desenho dos números seja idêntico ao do resto do texto.
Uso: python -I tnum.py <dm-sans-latin-wght-normal.woff2> <pasta_saida>
"""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

SRC, OUT = sys.argv[1], Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
FAMILY = 'PlaniFlow Algarismos'
DIGITS = [ord(c) for c in '0123456789']

for weight in (400, 500, 600, 700, 800):
    font = TTFont(SRC)

    # Só os dígitos, sem kerning nem substituições (que desfariam a largura única)
    opts = subset.Options()
    opts.layout_features = []
    opts.name_IDs = ['*']
    opts.notdef_outline = True
    opts.flavor = None
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=DIGITS)
    sub.subset(font)
    for t in ('GDEF', 'GPOS', 'GSUB'):
        if t in font:
            del font[t]
    font = instancer.instantiateVariableFont(font, {'wght': weight})

    cmap = font.getBestCmap()
    names = [cmap[u] for u in DIGITS]
    hmtx = font['hmtx']
    glyf = font['glyf']
    widest = max(hmtx[n][0] for n in names)

    for n in names:
        adv, lsb = hmtx[n]
        shift = round((widest - adv) / 2)
        g = glyf[n]
        if g.numberOfContours > 0:
            coords = g.coordinates
            coords.translate((shift, 0))
            g.recalcBounds(glyf)
        hmtx[n] = (widest, lsb + shift)
    font['hhea'].advanceWidthMax = max(font['hhea'].advanceWidthMax, widest)

    # Nome próprio (OFL: versão modificada não usa o nome original como se fosse ele)
    style = {400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold'}[weight]
    name = font['name']
    for rec in list(name.names):
        if rec.nameID in (1, 2, 3, 4, 6, 16, 17, 25):
            name.removeNames(nameID=rec.nameID)
    full = f'{FAMILY} {style}'
    ps = f'PlaniFlowAlgarismos-{style}'
    for nid, val in ((1, FAMILY), (2, 'Regular'), (3, f'{ps};modificado de DM Sans'), (4, full), (6, ps), (16, FAMILY), (17, style)):
        name.setName(val, nid, 3, 1, 0x409)
    font['OS/2'].usWeightClass = weight
    if 'fvar' in font:
        del font['fvar']

    font.flavor = 'woff2'
    path = OUT / f'planiflow-algarismos-{weight}.woff2'
    font.save(str(path))
    widths = sorted({hmtx[n][0] for n in names})
    print(path.name, path.stat().st_size, 'bytes, larguras', widths)

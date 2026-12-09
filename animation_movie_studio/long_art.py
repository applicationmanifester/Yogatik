"""Layered scenery for Yogatik's offline animation renderer."""

import math
import random
import re
from pathlib import Path


THEMES = {
    "forest": "forest woodland tree trees woods jungle pine wildlife rainforest",
    "mountain": "mountain mountains alpine summit peaks valley highlands hills hiking",
    "ocean": "ocean sea waves coast coastal beach island shore water lake river marine",
    "city": "city skyline urban street streets building buildings architecture metropolis town",
    "space": "space galaxy galaxies planet planets cosmic universe stars astronomy orbit nebula",
    "desert": "desert dune dunes sand arid canyon sahara",
}


def themes_for(text):
    words = set(re.findall(r"[\w]+", text.lower()))
    return [key for key, names in THEMES.items() if words.intersection(names.split() + [key])]


def rgb(value):
    return bytes.fromhex(value)


def blend(first, last, fraction):
    return bytes(round(a + (b - a) * fraction) for a, b in zip(first, last))


class Canvas:
    def __init__(self, width, height, channels):
        self.width, self.height, self.channels = width, height, channels
        self.pixels = bytearray(width * height * channels)

    def span(self, y, start, stop, color):
        left, right = max(0, int(start)), min(self.width, int(stop) + 1)
        if 0 <= y < self.height and left < right:
            offset = (y * self.width + left) * self.channels
            length = (right - left) * self.channels
            self.pixels[offset:offset + length] = color * (right - left)

    def circle(self, x, y, radius, color):
        for dy in range(-radius, radius + 1):
            dx = math.isqrt(radius * radius - dy * dy)
            self.span(y + dy, x - dx, x + dx, color)

    def polygon(self, points, color):
        edges = list(zip(points, points[1:] + points[:1]))
        for y in range(max(0, min(p[1] for p in points)), min(self.height, max(p[1] for p in points) + 1)):
            crossings = sorted(x + (y - a) * (u - x) / (b - a)
                               for (x, a), (u, b) in edges if min(a, b) <= y < max(a, b))
            for left, right in zip(crossings[::2], crossings[1::2]):
                self.span(y, left, right, color)

    def save(self, path):
        if self.channels == 3:
            header = f"P6\n{self.width} {self.height}\n255\n"
        else:
            header = (f"P7\nWIDTH {self.width}\nHEIGHT {self.height}\nDEPTH 4\n"
                      "MAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n")
        with Path(path).open("wb") as stream:
            stream.write(header.encode("ascii"))
            stream.write(self.pixels)


PALETTES = [
    ("638da9", "f7cf90", "879895", "637d79", "335956", "203f42"),
    ("6683a7", "ffd3af", "b2a0a8", "927d93", "625d7d", "383d59"),
    ("7eabc0", "f8ebbd", "a4bab1", "729a92", "456f6f", "274d52"),
    ("303958", "efad92", "b38996", "826e88", "515775", "30354e"),
]


def illustrate(directory, theme, seed, width=960):
    """Paint a wide background and a transparent moving foreground."""
    rng = random.Random(seed)
    width = max(240, min(1280, width))
    height = width * 9 // 16
    back, front = Canvas(width, height, 3), Canvas(width, height, 4)
    palette = list(map(rgb, rng.choice(PALETTES)))
    if theme == "space":
        palette[:2] = [rgb("10182e"), rgb("594672")]
    if theme == "desert":
        palette[2:] = list(map(rgb, ("edbd90", "db9477", "b66d5e", "7a4a50")))
    for y in range(height):
        back.span(y, 0, width, blend(palette[0], palette[1], y / height))
    horizon = height * 59 // 100
    sun_x, sun_y = rng.randrange(width // 6, width * 5 // 6), rng.randrange(height // 8, height // 3)
    sun_r = height // rng.randrange(12, 20)
    if theme == "space":
        for _ in range(width // 2):
            x, y = rng.randrange(width), rng.randrange(height)
            back.circle(x, y, rng.choices((0, 1, 2), (7, 3, 1))[0], rgb("cbd5e4"))
        back.circle(sun_x, sun_y, sun_r * 2, palette[1])
        back.circle(sun_x - sun_r // 3, sun_y - sun_r // 3, sun_r * 2 - 1, rgb("8b7eac"))
    else:
        back.circle(sun_x, sun_y, sun_r, rgb("fff0c4"))
    for layer in range(3):
        level = horizon + layer * height // 11
        amplitude = height // (18 if theme == "ocean" else 7)
        phase = rng.random() * math.tau
        edge = [(x, int(level + amplitude * (.65 * math.sin(phase + x * 7 / width)
                                               + .35 * math.sin(phase * 2 + x * 18 / width))))
                for x in range(0, width + 8, 8)]
        back.polygon(edge + [(width, height), (0, height)], palette[layer + 2])
    foreground = palette[-1] + b"\xff"
    if theme == "city":
        for x in range(-12, width, max(6, width // 60)):
            roof = rng.randrange(height // 2, height * 4 // 5)
            block = rng.randrange(max(4, width // 70), max(7, width // 33))
            front.polygon([(x, roof), (x + block, roof), (x + block, height), (x, height)], foreground)
            for y in range(roof + 6, height, 10):
                for wx in range(x + 3, x + block - 2, 7):
                    if rng.randrange(4) == 0:
                        front.span(y, wx, wx + 1, rgb("ffd79d") + b"\xff")
    elif theme in ("forest", "mountain"):
        for _ in range(130 if theme == "forest" else 45):
            x = rng.randrange(width)
            base = rng.randrange(height * 8 // 10, height + 20)
            tree_h = rng.randrange(height // 18, height // 3)
            for part in (0, 1, 2):
                y = base - tree_h + part * tree_h // 4
                half_w = tree_h * (part + 2) // 18
                front.polygon([(x, y), (x + half_w, y + tree_h // 2),
                               (x - half_w, y + tree_h // 2)], foreground)
    elif theme == "ocean":
        for _ in range(width // 2):
            y, x = rng.randrange(horizon + height // 6, height), rng.randrange(width)
            front.span(y, x, x + rng.randrange(3, 18), rgb("e4f4ed") + b"\x88")
    else:
        phase = rng.random() * math.tau
        points = [(x, int(height * (.88 + .04 * math.sin(phase + x * 7 / width))))
                  for x in range(0, width + 8, 8)]
        front.polygon(points + [(width, height), (0, height)], foreground)
    back.save(directory / "background.ppm")
    front.save(directory / "foreground.pam")

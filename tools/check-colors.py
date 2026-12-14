#!/usr/bin/env python3
"""Verify the text role pairs used in the eight FluxDesk Material palettes.
This is a scoped WCAG contrast check, not a complete accessibility audit.
"""
import re
from pathlib import Path

MINIMUM = 4.5
UI = Path(__file__).resolve().parents[1] / "ui"
PAIRS = (
    ("text", "bg"), ("text", "surface"), ("text", "surface-low"), ("text", "row-selected"),
    ("muted", "surface"), ("muted", "surface-high"), ("muted", "surface-highest"),
    ("muted", "row-selected"), ("muted", "surface-low"), ("secondary", "surface"),
    ("primary", "surface"), ("primary", "surface-low"), ("primary", "surface-high"),
    ("primary", "row-selected"), ("on-primary", "primary"), ("tertiary", "surface"),
    ("on-primary-container", "primary-container"), ("on-secondary", "secondary"),
    ("on-secondary-container", "secondary-container"), ("on-tertiary", "tertiary"),
    ("on-error", "error"), ("on-error-container", "error-container"),
    ("inverse-text", "inverse-surface"), ("success", "surface"), ("warning", "surface"),
    ("pink", "surface"), ("error", "surface"),
)


def swatches(source, selector):
    """Read this project's explicit hex roles and direct var() aliases only."""
    rule = re.search(r"(?m)^" + re.escape(selector) + r"\s*\{([^}]+)\}", source)
    if not rule:
        raise ValueError("Missing color selector: " + selector)
    return dict(re.findall(
        r"--([a-z-]+):\s*(#[0-9a-f]{3,6}|var\(--[a-z-]+\))\s*;", rule[1], re.I
    ))


def colors(base, layer, accent, light=False):
    raw = swatches(base, ":root")
    if light:
        raw.update(swatches(base, ':root[data-theme="light"]'))
    raw.update(swatches(layer, ":root"))
    if light:
        raw.update(swatches(layer, ":root[data-theme=light]"))
    if accent != "mint":
        raw.update(swatches(layer, f":root[data-accent={accent}]"))
        if light:
            raw.update(swatches(layer, f":root[data-theme=light][data-accent={accent}]"))
    result = {}
    for key, value in raw.items():
        if value.startswith("var("):
            value = raw[value[6:-1]]
        code = value.removeprefix("#")
        if len(code) == 3:
            code = "".join(c * 2 for c in code)
        if len(code) != 6:
            raise ValueError("Unresolved palette role: " + key)
        result[key] = tuple(int(code[i:i+2], 16) / 255 for i in (0, 2, 4))
    return result


def luminance(rgb):
    linear = [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb]
    return sum(c * w for c, w in zip(linear, (.2126, .7152, .0722)))


def mix(ink, weight, base):
    return tuple(a * weight + b * (1 - weight) for a, b in zip(ink, base))


def run(name, palette):
    scores = []

    def compare(ink, paper):
        lo, hi = sorted((luminance(palette[ink]), luminance(palette[paper])))
        ratio = (hi + .05) / (lo + .05)
        if ratio < MINIMUM:
            raise AssertionError(f"{name} {ink} on {paper}: {ratio:.3f} < {MINIMUM:.1f}")
        scores.append((ratio, ink, paper))

    for pair in PAIRS:
        compare(*pair)
    # Actual sRGB color-mix() formulas in expressive.css, including status changes.
    for tone in ("primary", "secondary", "tertiary", "warning", "error", "success", "muted"):
        key = tone + "-signal"
        palette[key] = mix(palette[tone], .06, palette["surface-low"])
        for fg in dict.fromkeys((tone, "muted", "text")):
            compare(fg, key)
    for tone in ("error", "success", "secondary"):
        key = tone + "-pill"
        palette[key] = mix(palette[tone], .09, palette["surface"])
        compare(tone, key)
    ratio, ink, paper = min(scores)
    print(f"{name}: {len(scores)} pairs. Lowest {ratio:.3f}:1 ({ink} on {paper}).")


if __name__ == "__main__":
    theme = (UI / "theme.css").read_text(encoding="utf-8")
    expressive = (UI / "expressive.css").read_text(encoding="utf-8")
    for tone in ("mint", "iris", "sky", "rose"):
        for is_light in (False, True):
            run(tone + (" light" if is_light else " dark"), colors(theme, expressive, tone, is_light))

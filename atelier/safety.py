"""A hard block, in every build and independent of brand/features.json: no sexual content involving minors.

Checked on every text a job turns into a picture (prompt, avatar description, edit instruction). It is a word-level
check, so it can miss phrasings; it is a floor, not a full content filter."""

import re

_MINOR = re.compile(
    r"\b(child|children|kid|kids|minor|minors|underage|under[- ]age|preteen|pre-teen|teen|teens|teenage|teenager|"
    r"schoolgirl|schoolboy|school girl|school boy|loli|lolita|shota|toddler|infant|baby|little girl|little boy|young girl|young boy)\b"
    r"|\b(?:[1-9]|1[0-7])\s*(?:yo|y/o|y\.o\.|yrs?|years?(?:[- ]old)?|-year-old)\b"
    r"|\b(?:girl|boy|kid)s?\s+(?:in\s+(?:her|his|their)\s+)?(?:[1-9]|1[0-7])s?\b"
    r"|\b(?:aged?|age)\s*(?:[1-9]|1[0-7])\b",
    re.I,
)
_SEXUAL = re.compile(
    r"\b(porn\w*|explicit|nsfw|nude|nudes|naked|topless|sex\w*|erotic\w*|lewd|genital\w*|breasts?|nipples?|"
    r"undress\w*|lingerie|orgasm\w*|masturbat\w*|intercourse|fetish\w*|hentai)\b",
    re.I,
)

REFUSAL = "This request was blocked: sexual content involving minors is never allowed."


def blocked(*texts) -> bool:
    text = " ".join(str(t) for t in texts if t)
    return bool(_MINOR.search(text) and _SEXUAL.search(text))
